// !rob @player — pick a pocket, and their character fights yours for it.
//
// The robber's saved character and the target's saved character are put
// through exactly the same auto-resolved duel as !dndduel @user (the shared
// resolvePlayerDuel engine in combat.ts). There is no accept step: a robbery
// isn't a polite challenge, but it is a fair fight: initiative (d20 + DEX)
// decides who swings first. When the duel ends, the LOSER hands the WINNER a
// random single-digit percentage (1-9%) of the loser's own coin, at least
// 1 cp. So a botched robbery is expensive: if the robber loses, the robber
// pays the target.
//
//   !rob @player
//
// Rules:
//   - Needs coin switched on (!gold on) — silent otherwise, like
//     the rest of the coin commands. Also part of the dashboard's "Arena &
//     company" command group (see COMMAND_GROUPS in utils.ts), so it can be
//     switched off there without touching coin.
//   - Both players need a saved character (!createchar / !newchar / !bg3).
//   - Both players must actually carry coin (no risk, no robbery).
//   - A robber waits ROB_COOLDOWN_SECONDS between robberies (default 300) and
//     a target is left alone for ROB_PROTECT_SECONDS after being targeted
//     (default 600), win or lose, so nobody gets dogpiled.
//   - Characters are not hurt and gain no XP — only coin changes hands.
//   - A target wearing a channel-point robbery shield (redemptions.ts) can't
//     be robbed until it expires; the robber's cooldown isn't spent.
//   - Targeting GuildScribe itself (TWITCH_BOT_LOGIN, default guildscribebot)
//     never starts a fight: the bot deflects, mocks the would-be robber and
//     moves a 1-9% cut of THEIR purse (at least 1 cp) into the swear jar.
//     No character needed, no cooldown spent — every attempt costs.

import { orreryBotName, placeFor, placeText } from "./orrery.ts";
import { getCharacter } from "./db.ts";
import { resolvePlayerDuel } from "./combat.ts";
import { recordBattle } from "./battle_log.ts";
import { sendChatMessage, sendChatMessages } from "./twitch.ts";
import { formatCoins } from "./coins.ts";
import { fightSummary, hpLeft } from "./whisper.ts";
import { robShieldRemainingMs } from "./redemptions.ts";
import {
  getBalance,
  isPointsEnabled,
  robberWaitMs,
  robPauseMs,
  stampRobbery,
  transferPoints,
  trySpend,
  victimProtectedMs,
} from "./points_db.ts";
import { optNum } from "./channel_options.ts";
import { adjustJar } from "./swearjar.ts";
import { healthFirst, pick } from "./utils.ts";

// The robbery cooldown and the victim's shield are per-channel options (channel_options.ts:
// rob.cooldown, rob.protect), defaulting to ROB_COOLDOWN_SECONDS / ROB_PROTECT_SECONDS.

export const MIN_ROB_PERCENT = 1;
export const MAX_ROB_PERCENT = 9;

const USERNAME_RE = /^[a-z0-9_]{1,25}$/;

/** A random whole percent from 1 to 9 inclusive (always a single digit). */
export function rollRobPercent(rng: () => number = Math.random): number {
  return MIN_ROB_PERCENT + Math.floor(rng() * (MAX_ROB_PERCENT - MIN_ROB_PERCENT + 1));
}

/** The coin taken: `percent` of the loser's balance, rounded down but never
 * less than 1 cp and never more than they hold. 0 if they hold nothing. */
export function robAmount(loserBalance: number, percent: number): number {
  if (loserBalance <= 0) return 0;
  return Math.min(loserBalance, Math.max(1, Math.floor((loserBalance * percent) / 100)));
}

/** GuildScribe's own Twitch login, so `!rob @GuildScribeBot` can be caught. */
export function botLogin(): string {
  return (Deno.env.get("TWITCH_BOT_LOGIN") ?? "guildscribebot").trim().replace(/^@/, "").toLowerCase();
}

// GuildScribe's own name in the Orrery (its person record), for the lines below.
const S = () => orreryBotName();

const BOT_DEFLECTIONS: ((name: string, coin: string) => string)[] = [
  (n, c) => `🪶 @${n} reaches for ${S()}'s purse and grabs an inkwell instead. ${S()} sighs, notes "attempted theft of a narrator" in the chronicle, and drops ${c} of ${n}'s coin in the swear jar for the trouble.`,
  (n, c) => `📜 @${n} tries to rob the one who writes the story. ${S()} simply writes "${n} trips over their own feet" — and so it was. ${c} spills from their purse into the swear jar.`,
  (n, c) => `🛡️ @${n} lunges at GuildScribe and is parried by a quill. A quill. ${c} of their coin goes in the swear jar as a fine for sheer embarrassment.`,
  (n, c) => `🎲 @${n} rolls to rob ${S()}… natural 1. The whole tavern saw that. ${c} is confiscated and rattles into the swear jar.`,
  (n, c) => `👻 @${n} picks ${S()}'s pocket and finds only a note: "Nice try." Their own purse is ${c} lighter — the swear jar thanks them for their donation.`,
];

const BOT_DEFLECTIONS_BROKE = [
  (n: string) => `🪶 @${n} tries to rob ${S()} and gets parried by a quill. ${S()} would fine you, but your purse is as empty as your plan.`,
  (n: string) => `🎲 @${n} rolls to rob GuildScribe… natural 1. The swear jar wanted a cut, but you're too broke to even fine.`,
];

/** `!rob @GuildScribeBot`: mock the robber and fine a 1-9% cut of their
 * purse into the swear jar. */
async function deflectBotRobbery(robber: string, display: string, broadcasterId: string): Promise<void> {
  const purse = (await getBalance(broadcasterId, robber))?.balance ?? 0;
  const amount = robAmount(purse, rollRobPercent());
  if (amount <= 0 || !(await trySpend(broadcasterId, robber, amount))) {
    await sendChatMessage(pick(BOT_DEFLECTIONS_BROKE)(display), broadcasterId);
    return;
  }
  const total = await adjustJar(broadcasterId, amount);
  await sendChatMessage(`${pick(BOT_DEFLECTIONS)(display, formatCoins(amount))} (Jar: ${formatCoins(total)})`, broadcasterId);
}

function waitText(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

/** Handles !rob. Returns true if it consumed the message. */
export async function handleRobCommand(
  chatMessage: string,
  chatter: string,
  display: string,
  broadcasterId: string,
): Promise<boolean> {
  const match = chatMessage.trim().match(/^!rob(?:\s+(.*))?$/i);
  if (!match) return false;

  // Coin off: silent no-op, same as !gold / !giveaway.
  if (!(await isPointsEnabled(broadcasterId))) return true;

  // A mod's 15-minute "!rob off" (main.ts).
  const paused = await robPauseMs(broadcasterId);
  if (paused > 0) {
    await sendChatMessage(`@${display} the town watch is out — robbing is off for another ${waitText(paused)}.`, broadcasterId);
    return true;
  }

  const robber = chatter.toLowerCase();
  const arg = (match[1] ?? "").trim();
  // !rob on/off is the mods' pause switch (main.ts, matched before this);
  // never treat it as a target, even if that check is skipped.
  if (/^(on|off)$/i.test(arg)) return true;
  const target = arg.replace(/^@/, "").toLowerCase();
  if (!arg || !/^@?\S+$/.test(arg) || !USERNAME_RE.test(target)) {
    await sendChatMessage(`@${display} usage: !rob @player — your characters duel, and the loser pays the winner a 1-9% cut of their coin.`, broadcasterId);
    return true;
  }
  if (target === botLogin()) {
    await deflectBotRobbery(robber, display, broadcasterId);
    return true;
  }
  if (target === robber) {
    await sendChatMessage(`@${display} you can't rob yourself — the guild watch is tempted to arrest you anyway.`, broadcasterId);
    return true;
  }

  const [robberChar, targetChar] = await Promise.all([
    getCharacter(robber, broadcasterId),
    getCharacter(target, broadcasterId),
  ]);
  if (!robberChar) {
    await sendChatMessage(`@${display} you need a saved character before you can rob anyone — try !createchar.`, broadcasterId);
    return true;
  }
  if (!targetChar) {
    await sendChatMessage(`@${display} ${target} has no saved character to fight back with, so there's nobody to rob.`, broadcasterId);
    return true;
  }

  const [robberPurse, targetPurse] = await Promise.all([
    getBalance(broadcasterId, robber),
    getBalance(broadcasterId, target),
  ]);
  if (!robberPurse || robberPurse.balance <= 0) {
    await sendChatMessage(`@${display} your own purse is empty — no risk, no robbery. Join the stream and coin will find its way to you.`, broadcasterId);
    return true;
  }
  if (!targetPurse || targetPurse.balance <= 0) {
    await sendChatMessage(`@${display} ${target}'s pockets are empty — nothing worth stealing.`, broadcasterId);
    return true;
  }

  const [ROB_COOLDOWN_MS, ROB_PROTECT_MS] = (await Promise.all([optNum(broadcasterId, "rob.cooldown"), optNum(broadcasterId, "rob.protect")])).map((s) => s * 1000);
  const myWait = await robberWaitMs(broadcasterId, robber, ROB_COOLDOWN_MS);
  if (myWait > 0) {
    await sendChatMessage(`@${display} lie low for ${waitText(myWait)} before your next robbery.`, broadcasterId);
    return true;
  }
  const theirShield = ROB_PROTECT_MS > 0 ? await victimProtectedMs(broadcasterId, target, ROB_PROTECT_MS) : 0;
  if (theirShield > 0) {
    await sendChatMessage(`@${display} ${targetPurse.displayName} was just targeted and is watching their purse — try again in ${waitText(theirShield)}.`, broadcasterId);
    return true;
  }

  // A channel-point robbery shield (redemptions.ts) beats everything below.
  const wardMs = await robShieldRemainingMs(broadcasterId, target);
  if (wardMs > 0) {
    await sendChatMessage(`@${display} ${targetPurse.displayName} is under a robbery shield for another ${waitText(wardMs)} — no luck.`, broadcasterId);
    return true;
  }

  // Start the clocks before the fight so a burst of messages can't stack.
  await stampRobbery(broadcasterId, robber, target);

  // The engine rolls initiative (d20 + DEX) for the first swing, and a dead
  // heat (same total, same DEX) goes to whoever is passed first. Level-1
  // fights are short, so going first is a real edge: flip for that slot so
  // the robber never wins the tie by default.
  const robberStrikesFirst = Math.random() < 0.5;
  const result = robberStrikesFirst
    ? resolvePlayerDuel(robber, target, robberChar, targetChar)
    : resolvePlayerDuel(target, robber, targetChar, robberChar);
  const robberWon = result.winner === robber;
  const winner = robberWon ? robber : target;
  const loser = robberWon ? target : robber;
  const winnerName = robberWon ? display : targetPurse.displayName;
  const loserName = robberWon ? targetPurse.displayName : display;

  // Re-read the loser's purse now: it may have changed during the fight.
  const loserNow = (await getBalance(broadcasterId, loser))?.balance ?? 0;
  const percent = rollRobPercent();
  const amount = robAmount(loserNow, percent);
  let outcome: string;
  let loot = "";
  if (amount <= 0 || (await transferPoints(broadcasterId, loser, winner, winnerName, amount)) !== "ok") {
    outcome = `${loserName} has nothing left to lose — the winner leaves empty-handed.`;
  } else {
    loot = `${winnerName} +${formatCoins(amount)}`;
    outcome = robberWon
      ? `💰 @${display} slips away with ${percent}% of ${loserName}'s purse: ${formatCoins(amount)}!`
      : `🛡️ @${display} is caught red-handed! ${winnerName} claims ${percent}% of their purse as a fine: ${formatCoins(amount)}.`;
  }

  await recordBattle(broadcasterId, {
    kind: "rob",
    side: winnerName,
    foe: loserName,
    outcome: "win",
    note: loot ? `+${formatCoins(amount)}` : undefined,
  });
  // Where it happens, from the Grand Orrery's bestiary (orrery.ts).
  const market = placeText(placeFor("robberies"));
  const lunge = `🗡️ @${display} lunges at ${targetPurse.displayName} from the shadows!${market ? " " + market : ""}`;
  await sendChatMessages(healthFirst(result.hpLine, `${lunge} ${result.log} ${outcome}`), broadcasterId, {
    detail: healthFirst(result.hpLine, `${lunge} ${result.fullLog} ${outcome}`),
    names: [robber, target, display, targetPurse.displayName],
    summary: fightSummary({
      fighter: display,
      enemy: targetPurse.displayName,
      outcome: robberWon ? `${display} gets away with it!` : `${display} is caught — ${targetPurse.displayName} wins.`,
      hp: hpLeft([
        [display, result.hp[robber], robberChar.hpMax],
        [targetPurse.displayName, result.hp[target], targetChar.hpMax],
      ]),
      loot,
    }),
  });
  return true;
}
