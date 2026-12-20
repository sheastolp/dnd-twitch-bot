// Party duels (!dndduel party A B) and party hunts (!dndduel party hunt …).
// Split out of combat.ts (which re-exports it) to keep files a manageable size.

import { findMonsterByName } from "./data.ts";
import { placeText } from "./orrery.ts";
import { getChannelRoster, recordMonsterOutcome, summonMonster, tierTag } from "./bestiary.ts";
import { recordBattle } from "./battle_log.ts";
import { firstAlive, HEALTH_SEP, initiativeMod, mentionAfterHealth } from "./utils.ts";
import { duelNarration } from "./narration.ts";
import { BattleLog, fighterLine } from "./battle.ts";
import { classicText, firstStanding, heroFighter, heroTurn, monsterFighter, monsterTurn, team } from "./combat_abilities.ts";
import { getCharacter, getParty, getPartyDuel, getPartyMembers, getPartyMonsterDuel, listPartyNames, sqlite } from "./db.ts";
import { takePartyName } from "./party_names.ts";
import { sendChatMessage, sendChatMessages } from "./twitch.ts";
import { awardMonsterXp } from "./characters.ts";
import { awardMonsterLoot, lootSummary, partyLootNote } from "./loot.ts";
import { wowGroupLootNote } from "./wow_loot.ts";
import { fightSummary, hpLeft } from "./whisper.ts";
import { claimHunt } from "./huntcooldown.ts";
import { creditBounty } from "./hoard.ts";
import { withArticle, isChallengeExpired, forfeitIfIdlePartyDuel, forfeitIfIdlePartyHunt, recordDuelNaturals, strikeD20s } from "./combat_shared.ts";

export async function partyDuelText(d: any) {
  const left = d.challenger_members.map((n: string) =>
    `${n} ${d.challenger_hp[n] ?? 0} HP`
  ).join(", ");
  const right = d.defender_members.map((n: string) =>
    `${n} ${d.defender_hp[n] ?? 0} HP`
  ).join(", ");
  const active = d.current_side === "challenger"
    ? d.challenger_members[d.current_index]
    : d.defender_members[d.current_index];
  return `❤️ ${d.challenger_party} [${left}] vs ${d.defender_party} [${right}]${HEALTH_SEP}Party duel turn: ${active ?? "none"}.`;
}

export async function handlePartyDuelCommand(
  chatMessage: string,
  username: string,
  display: string,
  broadcasterId: string,
) {
  if (!/^!dndduel\s+party(?:\s|$)/i.test(chatMessage)) return false;
  const parts = chatMessage.trim().split(/\s+/);
  const sub = (parts[2] ?? "").toLowerCase();
  let active = await getPartyDuel(broadcasterId);
  if (await forfeitIfIdlePartyDuel(broadcasterId, active)) active = null;
  const me = username.toLowerCase();

  // ── Party vs monster (hunt): party fights one scaled monster together ──
  // !dndduel party hunt <party> [monster]          → auto
  // !dndduel party hunt classic <party> [monster]  → turn-based
  // !dndduel party hunt attack|status|end
  // A monster name (multi-word ok, e.g. "adult red dragon") targets that
  // bestiary entry instead of a random level-scaled pick.
  if (sub === "hunt") {
    const huntAction = (parts[3] ?? "").toLowerCase();
    let partyHunt = await getPartyMonsterDuel(broadcasterId);
    if (await forfeitIfIdlePartyHunt(broadcasterId, partyHunt)) partyHunt = null;

    if (huntAction === "status" || huntAction === "show") {
      if (!partyHunt) {
        await sendChatMessage(
          `@${display} no active party hunt. Start with !dndduel party hunt <party-name>.`,
          broadcasterId,
        );
        return true;
      }
      const roster = partyHunt.members
        .map((n: string) => `${n} ${partyHunt.member_hp[n] ?? 0}HP`)
        .join(", ");
      const turn = partyHunt.members[partyHunt.current_index] ?? "?";
      await sendChatMessage(
        `❤️ ${partyHunt.monster_name} ${partyHunt.monster_hp}/${partyHunt.monster_hp_max} HP, party [${roster}]${HEALTH_SEP}@${display} Party hunt ${partyHunt.party_name} vs ${partyHunt.monster_name} (CR ${partyHunt.monster_cr}) AC ${partyHunt.monster_ac}. Turn: ${turn}.`,
        broadcasterId,
      );
      return true;
    }

    if (huntAction === "end" || huntAction === "cancel") {
      if (!partyHunt) {
        await sendChatMessage(
          `@${display} no active party hunt.`,
          broadcasterId,
        );
        return true;
      }
      if (!partyHunt.members.map((m: string) => m.toLowerCase()).includes(me)) {
        await sendChatMessage(
          `@${display} only a hunting party member can end this hunt.`,
          broadcasterId,
        );
        return true;
      }
      await sqlite.execute(
        "DELETE FROM party_monster_duels WHERE broadcaster_id = ?",
        [broadcasterId],
      );
      await sendChatMessage(
        `@${display} party hunt ended. The party retreats.`,
        broadcasterId,
      );
      return true;
    }

    if (huntAction === "attack") {
      if (!partyHunt) {
        await sendChatMessage(
          `@${display} no active party hunt. Start with !dndduel party hunt classic <party-name>.`,
          broadcasterId,
        );
        return true;
      }
      const attackerName = partyHunt.members[partyHunt.current_index];
      if (!attackerName || attackerName.toLowerCase() !== me) {
        await sendChatMessage(
          `@${display} it is ${attackerName ?? "someone else"}'s turn.`,
          broadcasterId,
        );
        return true;
      }
      if ((partyHunt.member_hp[attackerName] ?? 0) <= 0) {
        await sendChatMessage(
          `@${display} you are down and cannot attack.`,
          broadcasterId,
        );
        return true;
      }
      const attacker = await getCharacter(attackerName, broadcasterId);
      if (!attacker) {
        await sendChatMessage(
          `@${display} your character no longer exists.`,
          broadcasterId,
        );
        return true;
      }
      // Classic turns keep no state between commands, so only always-on
      // abilities apply (combat_abilities.ts).
      const hunter = heroFighter(attackerName, attacker, Number(partyHunt.member_hp[attackerName] ?? attacker.hpMax), 10, { stateless: true });
      const foe = monsterFighter(
        {
          name: String(partyHunt.monster_name), ac: Number(partyHunt.monster_ac), attack: Number(partyHunt.monster_attack),
          die: Number(partyHunt.monster_damage_die), bonus: Number(partyHunt.monster_damage_bonus),
        },
        Number(partyHunt.monster_hp),
        Number(partyHunt.monster_hp_max),
      );
      const strikes = heroTurn(hunter, () => (foe.hp > 0 ? foe : undefined), new BattleLog(), 2);
      partyHunt.monster_hp = foe.hp;
      const best = strikes.find((x) => x.crit) ?? strikes.find((x) => x.hit);
      const playerResult = `${classicText(strikes)} ${duelNarration(best?.crit ? "critical" : best ? "hit" : "miss")}`;

      if (partyHunt.monster_hp <= 0) {
        await sqlite.execute(
          "DELETE FROM party_monster_duels WHERE broadcaster_id = ?",
          [broadcasterId],
        );
        const learnNote = await recordMonsterOutcome(broadcasterId, String(partyHunt.monster_name), true, attacker.level);
        await recordBattle(broadcasterId, { kind: "partyhunt", side: String(partyHunt.party_name), foe: String(partyHunt.monster_name), outcome: "win" });
        const xpNotes: string[] = [];
        for (const n of partyHunt.members) {
          if ((partyHunt.member_hp[n] ?? 0) > 0) {
            const xp = await awardMonsterXp(
              n,
              String(partyHunt.monster_cr),
              broadcasterId,
            );
            if (xp) xpNotes.push(`${n}+${xp.gained}`);
          }
        }
        const survivors = partyHunt.members.filter((n: string) => (partyHunt.member_hp[n] ?? 0) > 0);
        const lootNote = partyLootNote(
          await awardMonsterLoot(survivors, String(partyHunt.monster_cr), broadcasterId),
        ) + await wowGroupLootNote(broadcasterId, survivors, String(partyHunt.monster_name), String(partyHunt.monster_cr));
        let bountyNote = "";
        for (const n of partyHunt.members) {
          if ((partyHunt.member_hp[n] ?? 0) > 0) bountyNote ||= await creditBounty(broadcasterId, n, String(partyHunt.monster_name));
        }
        const partyLeft = partyHunt.members.map((n: string) => `${n} ${Math.max(0, partyHunt.member_hp[n] ?? 0)}HP`).join(", ");
        await sendChatMessages(
          `❤️ party [${partyLeft}], ${partyHunt.monster_name} 0/${partyHunt.monster_hp_max} HP${HEALTH_SEP}@${display} ${playerResult} ${partyHunt.monster_name} falls! ${
            duelNarration("victory")
          } XP: ${xpNotes.join(", ") || "none"}.${lootNote}${bountyNote}${learnNote}`,
          broadcasterId,
        );
        return true;
      }

      // Monster strikes a random living party member after each player attack
      const living = partyHunt.members.filter((n: string) =>
        (partyHunt.member_hp[n] ?? 0) > 0
      );
      const targetName = living[Math.floor(Math.random() * living.length)] ??
        attackerName;
      const targetChar = await getCharacter(targetName, broadcasterId);
      const victim = targetChar
        ? heroFighter(targetName, targetChar, Number(partyHunt.member_hp[targetName] ?? 0), 10, { stateless: true })
        : { name: targetName, hp: Number(partyHunt.member_hp[targetName] ?? 0), max: 0, ac: 12, acWhy: "" };
      const monsterResult = classicText([monsterTurn(foe, victim, new BattleLog(), 2)]);
      partyHunt.member_hp[targetName] = victim.hp;

      const stillAlive = partyHunt.members.some((n: string) =>
        (partyHunt.member_hp[n] ?? 0) > 0
      );
      if (!stillAlive) {
        await sqlite.execute(
          "DELETE FROM party_monster_duels WHERE broadcaster_id = ?",
          [broadcasterId],
        );
        const learnNote = await recordMonsterOutcome(broadcasterId, String(partyHunt.monster_name), false, attacker.level);
        await recordBattle(broadcasterId, { kind: "partyhunt", side: String(partyHunt.party_name), foe: String(partyHunt.monster_name), outcome: "loss" });
        await sendChatMessages(
          `❤️ party wiped, ${partyHunt.monster_name} ${Math.max(0, partyHunt.monster_hp)}/${partyHunt.monster_hp_max} HP${HEALTH_SEP}@${display} ${playerResult} ${monsterResult} ${
            duelNarration("defeat")
          } The party is wiped.${learnNote}`,
          broadcasterId,
        );
        return true;
      }

      // Advance to next living member
      let idx = partyHunt.current_index;
      for (let i = 0; i < partyHunt.members.length; i++) {
        idx = (idx + 1) % partyHunt.members.length;
        if ((partyHunt.member_hp[partyHunt.members[idx]] ?? 0) > 0) break;
      }
      partyHunt.current_index = idx;
      await sqlite.execute(
        "UPDATE party_monster_duels SET member_hp = ?, monster_hp = ?, current_index = ?, updated_at = ? WHERE broadcaster_id = ?",
        [
          JSON.stringify(partyHunt.member_hp),
          partyHunt.monster_hp,
          partyHunt.current_index,
          Date.now(),
          broadcasterId,
        ],
      );
      const roster = partyHunt.members.map((n: string) =>
        `${n} ${partyHunt.member_hp[n]}HP`
      ).join(", ");
      await sendChatMessages(
        `❤️ ${partyHunt.monster_name} ${Math.max(0, partyHunt.monster_hp)}/${partyHunt.monster_hp_max} HP, party [${roster}]${HEALTH_SEP}@${display} ${playerResult} ${monsterResult} Next: ${
          partyHunt.members[partyHunt.current_index]
        }.`,
        broadcasterId,
      );
      return true;
    }

    // Start hunt: !dndduel party hunt [classic] <party-name> [monster]
    // The party name may be several words; the longest run that names a
    // party wins and whatever follows is the monster.
    const classic = huntAction === "classic" || huntAction === "turn" ||
      huntAction === "manual";
    const { name: partyName, rest: monsterWords } = takePartyName(
      parts.slice(classic ? 4 : 3),
      await listPartyNames(broadcasterId),
      "first",
    );
    const monsterNameArg = monsterWords.join(" ").trim();
    if (!partyName) {
      await sendChatMessage(
        `@${display} Party hunt: !dndduel party hunt <party> [monster] (auto) | !dndduel party hunt classic <party> [monster] | !dndduel party hunt attack | status | end`,
        broadcasterId,
      );
      return true;
    }
    // Resolve the target up front so a typo is reported before anything else
    // (and before a party-membership message), without starting a hunt.
    const namedBase = monsterNameArg ? findMonsterByName(monsterNameArg, await getChannelRoster(broadcasterId)) : undefined;
    if (monsterNameArg && !namedBase) {
      await sendChatMessage(
        `@${display} no bestiary match for "${monsterNameArg}". Try !monster <name> to check the spelling (or teach it to the bestiary), !bestiary for the list, or leave it off for a random foe.`,
        broadcasterId,
      );
      return true;
    }
    if (partyHunt) {
      await sendChatMessage(
        `@${display} a party hunt is already active. Use !dndduel party hunt status or end.`,
        broadcasterId,
      );
      return true;
    }
    const party = await getParty(broadcasterId, partyName);
    const members = await getPartyMembers(broadcasterId, partyName);
    if (!party || !members.length) {
      await sendChatMessage(
        `@${display} party ${partyName} was not found or has no members.`,
        broadcasterId,
      );
      return true;
    }
    if (
      String(party.owner).toLowerCase() !== me &&
      !members.map((m) => m.toLowerCase()).includes(me)
    ) {
      await sendChatMessage(
        `@${display} only a party member can start a hunt for that party.`,
        broadcasterId,
      );
      return true;
    }

    const chars: Record<string, any> = {};
    const memberHp: Record<string, number> = {};
    for (const n of members) {
      const c = await getCharacter(n, broadcasterId);
      if (c) {
        chars[n] = c;
        memberHp[n] = c.hpMax;
      }
    }
    const livingMembers = members.filter((n) => chars[n]);
    if (livingMembers.length < 1) {
      await sendChatMessage(`@${display} at least one party member needs a saved character.`, broadcasterId);
      return true;
    }
    const levelSum = livingMembers.reduce((t, n) => t + Number(chars[n].level ?? 1), 0);
    const avgLevel = Math.max(1, Math.round(levelSum / livingMembers.length));
    // Scale monster gently for group size (still player-favored). A named
    // target is scaled to the party's average level the same way a random
    // pick is; the group-size tweak below applies to both.
    // From the channel's live bestiary, level-scaled then adapted (bestiary.ts).
    const summoned = await summonMonster(broadcasterId, avgLevel, namedBase ? namedBase.name : null, {
      azeroth: livingMembers.some((n) => chars[n].wow),
    });
    if (!summoned) return true; // unreachable: namedBase was just resolved
    const monster = summoned;
    const sizeScale = 0.5 + livingMembers.length * 0.22; // 1p~0.72, 2p~0.94, 3p~1.16
    monster.hp = Math.max(10, Math.round(monster.hp * sizeScale));
    monster.attack = Math.max(
      2,
      monster.attack + Math.floor((livingMembers.length - 1) / 3),
    );

    // One cooldown for all hunting, per hero: every member of the company
    // must be clear, and all of them are stamped together.
    if (!(await claimHunt(broadcasterId, livingMembers, display, { self: username }))) return true;

    if (!classic) {
      // Auto-resolve: each living member takes their turn, then the monster
      // hits a random member. Class abilities: combat_abilities.ts.
      const battle = new BattleLog();
      for (const n of livingMembers) battle.describe(fighterLine(n, chars[n], memberHp[n], 10));
      battle.describe(
        `${monster.name}: CR ${monster.cr}, ${monster.hp} HP (scaled ×${sizeScale.toFixed(2)} for a party of ${livingMembers.length}), AC ${monster.ac} (stat block), ` +
          `attack d20 + ${monster.attack}, damage 1d${monster.die} + ${monster.bonus}; strikes one random standing member after each round of party attacks.`,
      );
      const heroes = team(...livingMembers.map((n) => heroFighter(n, chars[n], memberHp[n], 10)));
      const foe = monsterFighter(monster, monster.hp, monster.hp);
      const maxRounds = 100;
      for (let round = 1; round <= maxRounds && foe.hp > 0 && heroes.some((h) => h.hp > 0); round++) {
        battle.nextRound();
        for (const h of heroes) {
          if (foe.hp <= 0) break;
          heroTurn(h, () => (foe.hp > 0 ? foe : undefined), battle, round);
        }
        if (foe.hp <= 0) break;
        const living = heroes.filter((h) => h.hp > 0);
        if (!living.length) break;
        monsterTurn(foe, living[Math.floor(Math.random() * living.length)], battle, round);
      }
      const monsterHp = foe.hp;
      const hp: Record<string, number> = Object.fromEntries(heroes.map((h) => [h.name, h.hp]));
      const partyWon = monsterHp <= 0 && livingMembers.some((n) => hp[n] > 0);
      const learnNote = await recordMonsterOutcome(broadcasterId, monster.name, partyWon, avgLevel);
      await recordBattle(broadcasterId, { kind: "partyhunt", side: String(partyName), foe: monster.name, outcome: partyWon ? "win" : "loss" });
      const xpNotes: string[] = [];
      let lootNote = "";
      let loot = "";
      let bountyNote = "";
      if (partyWon) {
        for (const n of livingMembers) {
          if (hp[n] > 0) {
            const xp = await awardMonsterXp(n, monster.cr, broadcasterId);
            if (xp) {
              xpNotes.push(
                `${n}+${xp.gained}${xp.leveledTo ? `→Lv${xp.leveledTo}` : ""}`,
              );
            }
          }
        }
        const paid = await awardMonsterLoot(livingMembers.filter((n) => hp[n] > 0), monster.cr, broadcasterId);
        lootNote = partyLootNote(paid) +
          await wowGroupLootNote(broadcasterId, livingMembers.filter((n) => hp[n] > 0), monster.name, monster.cr, monster.crValue);
        loot = lootSummary(paid);
        for (const n of livingMembers) if (hp[n] > 0) bountyNote ||= await creditBounty(broadcasterId, n, monster.name);
      }
      const roster = livingMembers.map((n) => `${n}:${hp[n]}`).join(", ");
      const shownLog = battle.render(700);
      const msg = `❤️ HP left: party [${roster}], ${monster.name} ${Math.max(0, monsterHp)}/${monster.hp}${HEALTH_SEP}` +
        `@${display} party ${partyName} hunts ${withArticle(monster.name)} (CR ${monster.cr}${tierTag(monster.tier)}, AC ${monster.ac}, HP ${monster.hp})! ${
          placeText(monster.place) || duelNarration("challenge")
        } Auto-resolved in ${battle.roundCount} round${
          battle.roundCount === 1 ? "" : "s"
        }: ${shownLog} — ${
          partyWon
            ? `Victory! ${duelNarration("victory")} XP: ${xpNotes.join(", ")}.${lootNote}${bountyNote}`
            : `Defeat. ${duelNarration("defeat")}`
        }${learnNote}`;
      await sendChatMessages(
        msg,
        broadcasterId,
        {
          detail: msg.replace(shownLog, battle.renderDetailed()),
          names: livingMembers,
          summary: fightSummary({
            fighter: `party ${partyName}`,
            enemy: monster.name,
            outcome: partyWon ? "Victory!" : `Defeat — ${monster.name} wins.`,
            hp: hpLeft([
              ...livingMembers.map((n): [string, number, number] => [n, hp[n], Number(chars[n].hpMax ?? memberHp[n] ?? 0)]),
              [monster.name, monsterHp, monster.hp],
            ]),
            loot,
          }),
        },
      );
      return true;
    }

    // Classic party hunt
    await sqlite.execute(
      "INSERT OR REPLACE INTO party_monster_duels (broadcaster_id,party_name,members,member_hp,current_index,monster_name,monster_cr,monster_ac,monster_hp,monster_hp_max,monster_attack,monster_damage_die,monster_damage_bonus,active,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)",
      [
        broadcasterId,
        partyName,
        JSON.stringify(livingMembers),
        JSON.stringify(
          Object.fromEntries(livingMembers.map((n) => [n, memberHp[n]])),
        ),
        0,
        monster.name,
        monster.cr,
        monster.ac,
        monster.hp,
        monster.hp,
        monster.attack,
        monster.die,
        monster.bonus,
        Date.now(),
      ],
    );
    await sendChatMessage(
      `@${display} classic party hunt! ${partyName} vs ${monster.name} (CR ${monster.cr}${tierTag(monster.tier)}) AC ${monster.ac}, HP ${monster.hp}. ${
        livingMembers[0]
      } goes first. ${
        placeText(monster.place) || duelNarration("challenge")
      } Use !dndduel party hunt attack.`,
      broadcasterId,
    );
    return true;
  }

  if (sub === "accept" || sub === "decline") {
    const res = await sqlite.execute(
      "SELECT * FROM party_duel_challenges WHERE broadcaster_id = ? AND defender_owner = ? ORDER BY created_at DESC LIMIT 1",
      [broadcasterId, username],
    );
    if (!res.rows.length) {
      await sendChatMessage(
        `@${display} no party duel challenge is waiting for you.`,
        broadcasterId,
      );
      return true;
    }
    const challenge = res.rows[0];
    await sqlite.execute(
      "DELETE FROM party_duel_challenges WHERE broadcaster_id = ? AND defender_owner = ?",
      [
        broadcasterId,
        username,
      ],
    );
    if (isChallengeExpired(challenge.created_at)) {
      await sendChatMessage(
        `@${display} that party duel challenge from ${challenge.challenger_party} expired after 5 minutes — ask for a new one with !dndduel party <yours> <theirs>.`,
        broadcasterId,
      );
      return true;
    }
    const mode = String(challenge.mode || "auto").toLowerCase() === "classic"
      ? "classic"
      : "auto";
    if (sub === "decline") {
      await sendChatMessage(
        `@${display} party duel declined. ${duelNarration("decline")}`,
        broadcasterId,
      );
      return true;
    }
    const attackers = await getPartyMembers(
      broadcasterId,
      challenge.challenger_party,
    );
    const defenders = await getPartyMembers(
      broadcasterId,
      challenge.defender_party,
    );
    const aChars: Record<string, any> = {};
    const dChars: Record<string, any> = {};
    const aHp: Record<string, number> = {};
    const dHp: Record<string, number> = {};
    for (const n of attackers) {
      const c = await getCharacter(n, broadcasterId);
      if (c) {
        aChars[n] = c;
        aHp[n] = c.hpMax;
      }
    }
    for (const n of defenders) {
      const c = await getCharacter(n, broadcasterId);
      if (c) {
        dChars[n] = c;
        dHp[n] = c.hpMax;
      }
    }
    if (
      !attackers.length ||
      !defenders.length ||
      Object.keys(aHp).length !== attackers.length ||
      Object.keys(dHp).length !== defenders.length
    ) {
      await sendChatMessage(
        `@${display} both parties need at least one member with a saved character.`,
        broadcasterId,
      );
      return true;
    }

    if (mode === "classic") {
      await sqlite.execute(
        "INSERT OR REPLACE INTO party_duels (broadcaster_id,challenger_party,defender_party,current_side,current_index,challenger_members,defender_members,challenger_hp,defender_hp,active,updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)",
        [
          broadcasterId,
          challenge.challenger_party,
          challenge.defender_party,
          "challenger",
          0,
          JSON.stringify(attackers),
          JSON.stringify(defenders),
          JSON.stringify(aHp),
          JSON.stringify(dHp),
          Date.now(),
        ],
      );
      await sendChatMessage(
        `@${display} classic party duel accepted! ${challenge.challenger_party} goes first. ${
          duelNarration("accept")
        } Use !dndduel party attack [@target].`,
        broadcasterId,
      );
      return true;
    }

    // Auto-resolve party duel. One round = each side's front-line fighter
    // (first member still standing) takes their turn. Each side rolls
    // initiative once, d20 + its quickest member's DEX modifier; the higher
    // total goes first every round (ties: the challenger).
    const battle = new BattleLog();
    for (const n of attackers) battle.describe(`[${challenge.challenger_party}] ${fighterLine(n, aChars[n], aHp[n], 10)}`);
    for (const n of defenders) battle.describe(`[${challenge.defender_party}] ${fighterLine(n, dChars[n], dHp[n], 10)}`);
    const sideInit = (members: string[], chars: Record<string, any>) =>
      1 + Math.floor(Math.random() * 20) + Math.max(...members.map((n) => initiativeMod(chars[n])));
    const aInit = sideInit(attackers, aChars), dInit = sideInit(defenders, dChars);
    const order = aInit >= dInit ? ["challenger", "defender"] as const : ["defender", "challenger"] as const;
    battle.describe(
      `Initiative (d20 + quickest DEX): ${challenge.challenger_party} ${aInit}, ${challenge.defender_party} ${dInit} — ${
        order[0] === "challenger" ? challenge.challenger_party : challenge.defender_party
      } swings first each round.`,
    );
    const sides = {
      challenger: team(...attackers.map((n) => heroFighter(n, aChars[n], aHp[n], 10))),
      defender: team(...defenders.map((n) => heroFighter(n, dChars[n], dHp[n], 10))),
    };
    let rounds = 0;
    const maxRounds = 40;
    while (
      sides.challenger.some((f) => f.hp > 0) &&
      sides.defender.some((f) => f.hp > 0) &&
      rounds < maxRounds
    ) {
      rounds++;
      battle.nextRound();
      for (const side of order) {
        const mine = sides[side];
        const theirs = sides[side === "challenger" ? "defender" : "challenger"];
        const front = mine.find((f) => f.hp > 0);
        if (!front || !theirs.some((f) => f.hp > 0)) break;
        heroTurn(front, firstStanding(theirs), battle, rounds);
      }
    }
    for (const f of sides.challenger) aHp[f.name] = f.hp;
    for (const f of sides.defender) dHp[f.name] = f.hp;
    await recordDuelNaturals(
      broadcasterId,
      strikeD20s(battle.strikes),
      Object.fromEntries([...attackers, ...defenders].map((n) => [n, n === me ? display : n])),
    );
    const challengerAlive = attackers.some((n) => aHp[n] > 0);
    const winnerParty = challengerAlive
      ? challenge.challenger_party
      : challenge.defender_party;
    await recordBattle(broadcasterId, {
      kind: "partyduel",
      side: String(winnerParty),
      foe: String(challengerAlive ? challenge.defender_party : challenge.challenger_party),
      outcome: "win",
    });
    const left = attackers.map((n) => `${n}:${aHp[n]}`).join(",");
    const right = defenders.map((n) => `${n}:${dHp[n]}`).join(",");
    await sqlite.execute("DELETE FROM party_duels WHERE broadcaster_id = ?", [
      broadcasterId,
    ]);
    const shownLog = battle.render(700);
    const msg = `❤️ HP left: [${left}] vs [${right}]${HEALTH_SEP}` +
      `@${display} party duel accepted! ${
        duelNarration("accept")
      } ${challenge.challenger_party} vs ${challenge.defender_party} auto-resolved in ${rounds} round${
        rounds === 1 ? "" : "s"
      }. ${shownLog} — ${winnerParty} wins! ${
        duelNarration("victory")
      }`;
    await sendChatMessages(
      msg,
      broadcasterId,
      {
        detail: msg.replace(shownLog, battle.renderDetailed()),
        names: [...attackers, ...defenders],
        summary: fightSummary({
          fighter: `party ${challenge.challenger_party}`,
          enemy: `party ${challenge.defender_party}`,
          outcome: `${winnerParty} wins!`,
          hp: hpLeft([
            ...attackers.map((n): [string, number, number] => [n, aHp[n], Number(aChars[n]?.hpMax ?? 0)]),
            ...defenders.map((n): [string, number, number] => [n, dHp[n], Number(dChars[n]?.hpMax ?? 0)]),
          ]),
        }),
      },
    );
    return true;
  }

  if (sub === "status" || sub === "show") {
    active = active ?? null;
    await sendChatMessage(
      active
        ? mentionAfterHealth(await partyDuelText(active), display)
        : `@${display} no active party duel.`,
      broadcasterId,
    );
    return true;
  }

  if (sub === "end") {
    if (!active) {
      await sendChatMessage(`@${display} no active party duel.`, broadcasterId);
    } else {
      const all = [...active.challenger_members, ...active.defender_members];
      const member = all.includes(username);
      const ownerA =
        (await getParty(broadcasterId, active.challenger_party))?.owner ===
          username;
      const ownerB =
        (await getParty(broadcasterId, active.defender_party))?.owner ===
          username;
      if (!member && !ownerA && !ownerB) {
        await sendChatMessage(
          `@${display} only a party member or leader can end this duel.`,
          broadcasterId,
        );
      } else {
        await sqlite.execute(
          "DELETE FROM party_duels WHERE broadcaster_id = ?",
          [broadcasterId],
        );
        await sendChatMessage(`@${display} party duel ended.`, broadcasterId);
      }
    }
    return true;
  }

  if (sub === "attack") {
    if (!active) {
      await sendChatMessage(`@${display} no active party duel.`, broadcasterId);
      return true;
    }
    const members = active.current_side === "challenger"
      ? active.challenger_members
      : active.defender_members;
    const ownHp = active.current_side === "challenger"
      ? active.challenger_hp
      : active.defender_hp;
    const enemyMembers = active.current_side === "challenger"
      ? active.defender_members
      : active.challenger_members;
    const enemyHp = active.current_side === "challenger"
      ? active.defender_hp
      : active.challenger_hp;
    const attackerName = members[active.current_index];
    if (attackerName !== username) {
      await sendChatMessage(
        `@${display} it is ${attackerName}'s turn.`,
        broadcasterId,
      );
      return true;
    }
    const attacker = await getCharacter(attackerName, broadcasterId);
    const targetQuery = parts[3]?.replace(/^@/, "").toLowerCase();
    const targetName =
      targetQuery && enemyMembers.includes(targetQuery) &&
        enemyHp[targetQuery] > 0
        ? targetQuery
        : enemyMembers.find((n: string) => enemyHp[n] > 0);
    const target = targetName
      ? await getCharacter(targetName, broadcasterId)
      : null;
    if (!attacker || !target || !targetName) {
      await sendChatMessage(
        `@${display} no living target remains.`,
        broadcasterId,
      );
      return true;
    }
    const me = heroFighter(attackerName, attacker, Number(ownHp[attackerName] ?? attacker.hpMax), 10, { stateless: true });
    const foe = heroFighter(targetName, target, Number(enemyHp[targetName]), 10, { stateless: true });
    const strikes = heroTurn(me, () => (foe.hp > 0 ? foe : undefined), new BattleLog(), 2);
    enemyHp[targetName] = foe.hp;
    await recordDuelNaturals(broadcasterId, strikeD20s(strikes), { [attackerName]: display, [targetName]: targetName });
    const best = strikes.find((x) => x.crit) ?? strikes.find((x) => x.hit);
    const result = `${classicText(strikes)} ${duelNarration(best?.crit ? "critical" : best ? "hit" : "miss")}`;
    const defeated = enemyMembers.every((n: string) => Number(enemyHp[n]) <= 0);
    if (defeated) {
      const winner = active.current_side === "challenger"
        ? active.challenger_party
        : active.defender_party;
      await recordBattle(broadcasterId, {
        kind: "partyduel",
        side: String(winner),
        foe: String(active.current_side === "challenger" ? active.defender_party : active.challenger_party),
        outcome: "win",
      });
      await sqlite.execute("DELETE FROM party_duels WHERE broadcaster_id = ?", [
        broadcasterId,
      ]);
      const health = (await partyDuelText(active)).split(HEALTH_SEP)[0];
      await sendChatMessage(
        `${health}${HEALTH_SEP}@${display} ${result} ${winner} wins the party duel! ${
          duelNarration("victory")
        }`,
        broadcasterId,
      );
    } else {
      const nextSide = active.current_side === "challenger"
        ? "defender"
        : "challenger";
      const nextMembers = nextSide === "challenger"
        ? active.challenger_members
        : active.defender_members;
      const nextHp = nextSide === "challenger"
        ? active.challenger_hp
        : active.defender_hp;
      active.current_side = nextSide;
      active.current_index = firstAlive(nextMembers, nextHp);
      await sqlite.execute(
        "UPDATE party_duels SET current_side = ?, current_index = ?, challenger_hp = ?, defender_hp = ?, updated_at = ? WHERE broadcaster_id = ?",
        [
          active.current_side,
          active.current_index,
          JSON.stringify(active.challenger_hp),
          JSON.stringify(active.defender_hp),
          Date.now(),
          broadcasterId,
        ],
      );
      await sendChatMessages(
        mentionAfterHealth((await partyDuelText(active)).replace(HEALTH_SEP, `${HEALTH_SEP}${result} `), display),
        broadcasterId,
      );
    }
    return true;
  }

  // Challenge: !dndduel party <yours> <theirs> (auto)
  //            !dndduel party classic <yours> <theirs> (turn-based)
  // Either name may be several words: the longest run of words naming a
  // party is the challenger, the rest is the defender.
  let partyMode: "auto" | "classic" = "auto";
  const p2 = (parts[2] ?? "").toLowerCase();
  if (p2 === "classic" || p2 === "turn" || p2 === "manual") partyMode = "classic";
  const modeWord = partyMode === "classic" || p2 === "auto" || p2 === "quick";
  const known = await listPartyNames(broadcasterId);
  const first = takePartyName(parts.slice(modeWord ? 3 : 2), known, "first");
  const challengerParty = first.name;
  const defenderParty = takePartyName(first.rest, known).name;
  if (!challengerParty || !defenderParty) {
    await sendChatMessage(
      `@${display} Party duels: !dndduel party <yours> <theirs> (auto) | !dndduel party classic <yours> <theirs> (turn-based) | !dndduel party accept | !dndduel party decline`,
      broadcasterId,
    );
    return true;
  }
  if (active) {
    await sendChatMessage(
      `@${display} a classic party duel is already active in this channel.`,
      broadcasterId,
    );
    return true;
  }
  const ownParty = await getParty(broadcasterId, challengerParty);
  const targetParty = await getParty(broadcasterId, defenderParty);
  const ownMembers = ownParty
    ? await getPartyMembers(broadcasterId, challengerParty)
    : [];
  if (
    !ownParty || !targetParty ||
    String(ownParty.owner).toLowerCase() !== username.toLowerCase() ||
    !ownMembers.length
  ) {
    await sendChatMessage(
      `@${display} you must lead a non-empty party, and both parties must exist.`,
      broadcasterId,
    );
    return true;
  }
  if (String(targetParty.owner).toLowerCase() === username.toLowerCase()) {
    await sendChatMessage(
      `@${display} you cannot challenge your own party.`,
      broadcasterId,
    );
    return true;
  }
  await sqlite.execute(
    "INSERT OR REPLACE INTO party_duel_challenges (broadcaster_id,challenger_party,defender_party,challenger_owner,defender_owner,created_at,mode) VALUES (?,?,?,?,?,?,?)",
    [
      broadcasterId,
      challengerParty,
      defenderParty,
      username,
      targetParty.owner,
      Date.now(),
      partyMode,
    ],
  );
  await sendChatMessage(
    `@${display} party ${challengerParty} challenged party ${defenderParty} to a ${
      partyMode === "classic" ? "classic turn-based" : "quick auto"
    } duel! ${
      duelNarration("challenge")
    } @${targetParty.owner}, use !dndduel party accept or !dndduel party decline within 5 minutes.`,
    broadcasterId,
  );
  return true;
}
