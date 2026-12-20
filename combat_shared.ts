// Shared combat helpers: challenge/idle timeouts, idle-fight forfeits, the
// PvP duel resolver used by duels and !rob.
// Split out of combat.ts (which re-exports it) to keep files a manageable size.

import { duelNarration } from "./narration.ts";
import { BattleLog, fighterLine, type Strike } from "./battle.ts";
import { heroFighter, heroTurn } from "./combat_abilities.ts";
import { getCharacter, sqlite } from "./db.ts";
import { healthFirst, initiativeMod, rollInitiative } from "./utils.ts";
import { sendChatMessage } from "./twitch.ts";
import { recordDiceRollEvent } from "./social_db.ts";

// A name that already has one ("The Mosswarden") is left as it is.
export const withArticle = (name: string) => /^the\s/i.test(name) ? name : `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;

// A pending challenge (!dndduel @user / !dndduel party <a> <b>) must be
// accepted within this window or it silently expires — capped at 5 minutes
// regardless of env override so a forgotten challenge never lingers.
export const DUEL_ACCEPT_TIMEOUT_MS = Math.min(
  300_000,
  Math.max(30_000, Number(Deno.env.get("DUEL_ACCEPT_TIMEOUT_MS") ?? "300000")),
);

// Any *active* classic (turn-based) duel — 1v1, party vs party, solo vs
// monster, or party hunt — auto-forfeits to the non-idle side if nobody acts
// for this long. This keeps a duel abandoned mid-stream (or a character
// deleted mid-fight) from blocking that channel's dueling forever until the
// next stream.
export const DUEL_IDLE_TIMEOUT_MS = Math.max(
  60_000,
  Number(Deno.env.get("DUEL_IDLE_TIMEOUT_MS") ?? "600000"),
);

export function isChallengeExpired(createdAt: unknown): boolean {
  return Date.now() - Number(createdAt) > DUEL_ACCEPT_TIMEOUT_MS;
}

export function isDuelIdle(updatedAt: unknown): boolean {
  return Date.now() - Number(updatedAt) > DUEL_IDLE_TIMEOUT_MS;
}

/** Auto-forfeits an idle 1v1 classic duel. Returns true if it forfeited. */
export async function forfeitIfIdleDuel(broadcasterId: string, active: any): Promise<boolean> {
  if (!active || !isDuelIdle(active.updated_at)) return false;
  const idle = active.current_turn;
  const winner = idle === active.challenger ? active.defender : active.challenger;
  await sqlite.execute("DELETE FROM duels WHERE broadcaster_id = ?", [broadcasterId]);
  await sendChatMessage(
    `⌛ The duel between ${active.challenger} and ${active.defender} went idle waiting on ${idle} — ${winner} wins by forfeit! ${duelNarration("victory")}`,
    broadcasterId,
  );
  return true;
}

/** Auto-forfeits an idle solo vs. monster classic duel. */
export async function forfeitIfIdleMonsterDuel(broadcasterId: string, active: any): Promise<boolean> {
  if (!active || !isDuelIdle(active.updated_at)) return false;
  await sqlite.execute("DELETE FROM monster_duels WHERE broadcaster_id = ?", [broadcasterId]);
  await sendChatMessage(
    `⌛ ${active.player}'s duel with ${active.monster_name} went idle too long and was abandoned. The beast melts back into the shadows.`,
    broadcasterId,
  );
  return true;
}

/** Auto-forfeits an idle party vs. party classic duel. */
export async function forfeitIfIdlePartyDuel(broadcasterId: string, active: any): Promise<boolean> {
  if (!active || !isDuelIdle(active.updated_at)) return false;
  const idleMembers = active.current_side === "challenger" ? active.challenger_members : active.defender_members;
  const idleName = idleMembers?.[active.current_index] ??
    (active.current_side === "challenger" ? active.challenger_party : active.defender_party);
  const winnerParty = active.current_side === "challenger" ? active.defender_party : active.challenger_party;
  await sqlite.execute("DELETE FROM party_duels WHERE broadcaster_id = ?", [broadcasterId]);
  await sendChatMessage(
    `⌛ The party duel between ${active.challenger_party} and ${active.defender_party} went idle waiting on ${idleName} — ${winnerParty} wins by forfeit! ${duelNarration("victory")}`,
    broadcasterId,
  );
  return true;
}

/** Auto-forfeits an idle classic party hunt (party vs. shared monster). */
export async function forfeitIfIdlePartyHunt(broadcasterId: string, active: any): Promise<boolean> {
  if (!active || !isDuelIdle(active.updated_at)) return false;
  await sqlite.execute("DELETE FROM party_monster_duels WHERE broadcaster_id = ?", [broadcasterId]);
  await sendChatMessage(
    `⌛ Party ${active.party_name}'s hunt for ${active.monster_name} went idle too long and was abandoned.`,
    broadcasterId,
  );
  return true;
}

/** The natural d20s rolled in `strikes`, credited to whoever rolled them:
 * the attacker, or the target for a save against a breath weapon/fireball.
 * Magic Missile never rolls, so it is skipped. */
export function strikeD20s(strikes: Strike[]): { name: string; roll: number }[] {
  return strikes.filter((s) => !s.auto).map((s) => ({ name: s.save ? s.target : s.actor, roll: s.roll }));
}

/** Logs a duel's natural 1s and 20s on !rollcall (see recordDiceRollEvent).
 * `players` maps each duelist's name (as the fighters are named) to the
 * display name to log; any other roller is skipped. */
export async function recordDuelNaturals(
  broadcasterId: string,
  rolls: { name: string; roll: number }[],
  players: Record<string, string>,
) {
  for (const { name, roll } of rolls) {
    if (roll !== 1 && roll !== 20) continue;
    const displayName = players[name];
    if (displayName === undefined) continue;
    await recordDiceRollEvent(broadcasterId, name, displayName, roll === 20 ? "nat20" : "nat1");
  }
}

/** A classic duel's state, health first: "❤️ Bob 12/20 HP, Ann 9/18 HP · <result> Duel turn: Ann." */
export async function duelSummary(d: any, result = "") {
  const a = await getCharacter(d.challenger, d.broadcaster_id);
  const b = await getCharacter(d.defender, d.broadcaster_id);
  return healthFirst(
    `❤️ ${d.challenger} ${d.challenger_hp}/${a?.hpMax ?? "?"} HP, ${d.defender} ${d.defender_hp}/${b?.hpMax ?? "?"} HP`,
    `${result ? `${result} ` : ""}Duel turn: ${d.current_turn}.`,
  );
}

/** Auto-resolve a 1v1 duel. Returns chat-ready summary lines. Exported so
 * !rob (rob.ts) fights with exactly the same engine as !dndduel. */
export function resolvePlayerDuel(
  aName: string,
  bName: string,
  aChar: any,
  bChar: any,
): {
  winner: string;
  log: string;
  fullLog: string;
  rounds: number;
  hp: Record<string, number>;
  /** Every natural d20 rolled (initiative, attacks, saves), for !rollcall. */
  d20s: { name: string; roll: number }[];
  /** "❤️ HP left: Bob 12/20, Ann 0/18": what the reply opens with. */
  hpLine: string;
} {
  const a = heroFighter(aName, aChar, aChar.hpMax, 10);
  const b = heroFighter(bName, bChar, bChar.hpMax, 10);
  const maxRounds = 20;
  const battle = new BattleLog();
  battle.describe(fighterLine(aName, aChar, aChar.hpMax, 10));
  battle.describe(fighterLine(bName, bChar, bChar.hpMax, 10));
  // Initiative (d20 + DEX) decides who swings first each round; ties go to
  // the higher DEX modifier, then to the challenger.
  const aInit = rollInitiative(aChar), bInit = rollInitiative(bChar);
  const aFirst = aInit.total !== bInit.total
    ? aInit.total > bInit.total
    : initiativeMod(aChar) >= initiativeMod(bChar);
  const [first, second] = aFirst ? [a, b] : [b, a];
  battle.describe(
    `Initiative (d20 + DEX): ${aName} ${aInit.total}, ${bName} ${bInit.total} — ${first.name} swings first each round; ${second.name} answers if still standing.`,
  );
  let rounds = 0;
  while (a.hp > 0 && b.hp > 0 && rounds < maxRounds) {
    rounds++;
    battle.nextRound();
    heroTurn(first, () => (second.hp > 0 ? second : undefined), battle, rounds);
    if (second.hp > 0) heroTurn(second, () => (first.hp > 0 ? first : undefined), battle, rounds);
  }
  // Both still standing at the cap: the one with more of their HP left wins.
  const winner = b.hp <= 0 || (a.hp > 0 && a.hp / a.max >= b.hp / b.max) ? aName : bName;
  const hp: Record<string, number> = { [aName]: a.hp, [bName]: b.hp };
  const shown = battle.render();
  const log = [
    `${aName} (${aChar.hpMax} HP) vs ${bName} (${bChar.hpMax} HP) — auto-resolved in ${rounds} round${
      rounds === 1 ? "" : "s"
    }.`,
    shown,
    `— ${winner} wins! ${duelNarration("victory")}`,
  ].join(" ");
  // Callers open their message with it (remaining health goes first).
  const hpLine = `❤️ HP left: ${aName} ${Math.max(0, hp[aName])}/${aChar.hpMax}, ${bName} ${Math.max(0, hp[bName])}/${bChar.hpMax}`;
  // fullLog: every round, uncut, for the reply's detail page (replypages.ts).
  const d20s = [{ name: aName, roll: aInit.roll }, { name: bName, roll: bInit.roll }, ...strikeD20s(battle.strikes)];
  return { winner, log, fullLog: log.replace(shown, battle.renderDetailed()), rounds, hp, d20s, hpLine };
}
