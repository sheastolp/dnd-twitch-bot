// GuildScribe — !adventure: a short text adventure your saved hero plays on
// its own, alone or with a party. A quest is CHAPTERS scenes
// (adventure_data.ts), the last one a finale against the quest's villain.
// Every chapter (the channel's adventure.chapter option, 3 minutes by
// default) resolves with a real ability check (d20 + ability modifier +
// proficiency vs a DC that keeps pace with the hero's level) and posts one
// short update in chat.
//
//   !adventure              the menu: where you stand and every option
//   !adventure start        set out on a quest
//   !adventure status       progress, hearts, rewards so far, what's next
//   !adventure 1 | 2        pick how the next scene is tackled — and change it
//                           as often as you like until that chapter resolves
//                           (optional: otherwise the hero plays to its best stat)
//   !adventure invite @x    bring a friend along (!adventure join / leave)
//   !adventure hunt on|off  fight a monster on the road every chapter (on by default)
//   !adventure autohunt …   the same as !autohunt
//   !adventure stop         head home early, keeping what was earned
//   !adventure set …        mods: chapter length, rest, how many at once
//
// Mostly automatic: each update announces the next scene and its two
// approaches; a viewer who says nothing lets the hero decide. A failed check
// costs a heart (a natural 1 costs two), and so does losing a fight on the
// road; out of hearts, the party limps home. Each passed check and each
// monster beaten pays level-appropriate XP and loot, the same awards a
// monster kill gives (awardMonsterXp / awardMonsterLoot — so nothing is
// earned while the stream is offline, and coin only with gold on), and
// beating the finale pays a bigger share.
//
// A party (up to PARTY_MAX heroes) shares the leader's adventure: each check
// is made by the member best suited to it, every member earns the XP, coin
// is split, and each member adds a heart.
//
// Like autohunt, a chapter is *resolved* whenever something looks at the
// adventure — the adventure cron (adventure_cron.ts, every minute) or a
// party member's own !adventure command — and each chapter is claimed
// atomically (claimAdventureChapter), so it can never resolve twice. The cron
// skips offline channels, so an adventure pauses while the stream is down.

import { getCharacter, isCommandGroupEnabled } from "./db.ts";
import { withoutGear } from "./gear_boost.ts";
import { adjustBalance, canEarnGold, getBalance, isPointsEnabled, trySpend } from "./points_db.ts";
import { recordBattle } from "./battle_log.ts";
import { awardMonsterXp } from "./characters.ts";
import { awardMonsterLoot } from "./loot.ts";
import { formatCoins } from "./coins.ts";
import { sendChatMessages } from "./twitch.ts";
import { recordMonsterOutcome, summonMonster } from "./bestiary.ts";
import { simulateMonsterFight } from "./battle.ts";
import { creditBounty } from "./hoard.ts";
import { stampHunt } from "./huntcooldown.ts";
import { handleAutohuntCommand } from "./autohunt.ts";
import { forgetOptionCache, formatValue, optionDef, optNum, parseOptionInput, setOptionValue } from "./channel_options.ts";
import { attackAbility, healthFirst, HEALTH_SEP, modifier } from "./utils.ts";
import type { Ability, Character } from "./types.ts";
import { type Approach, CHAPTERS, type CheckAbility, FINALES, type Quest, QUESTS, type Scene, SCENES } from "./adventure_data.ts";
import {
  bestKit,
  bonusText,
  type Carried,
  chapterDrop,
  findItem,
  type Item,
  itemText,
  kitBonus,
  kitHearts,
  PACK_SIZE,
  packOverflow,
  PRICE,
  sellPrice,
  shopStock,
  RARITY_ICON,
  SLOT_ICON,
  SLOTS,
} from "./adventure_items.ts";
import {
  addAdventureProgress,
  addPartyMember,
  adjustAdventureHearts,
  createInvite,
  disbandParty,
  getMembership,
  getParty,
  removePartyMember,
  setAdventureHunt,
  takeInvite,
  addToPack,
  type AdventureRecord,
  getAdventureRecord,
  recordAdventureResult,
  getPack,
  removeFromPack,
  setEquipped,
  clearPicks,
  getPicks,
  setPick,
  type AdventureSession,
  claimAdventureChapter,
  countRunningAdventures,
  createAdventure,
  finishAdventure,
  getAdventure,
  setAdventurePick,
} from "./adventure_db.ts";

const MIN = 60_000;

export { CHAPTERS };
export const START_GRIT = 3;
/** Heroes in one party, the leader included. */
export const PARTY_MAX = 4;
/** How long an invitation stays open. */
export const INVITE_MS = 5 * MIN;

/** The channel's adventure timings (dashboard or !adventure set). */
export async function adventureTimings(broadcasterId: string) {
  const [chapter, rest, max] = await Promise.all([
    optNum(broadcasterId, "adventure.chapter"),
    optNum(broadcasterId, "adventure.rest"),
    optNum(broadcasterId, "adventure.max"),
  ]);
  return { chapterMs: chapter * 1000, restMs: rest * 1000, max };
}

export interface Plan {
  quest: number;
  /** CHAPTERS - 1 distinct indices into SCENES. */
  scenes: number[];
  finale: number;
}

type Rng = () => number;
const randInt = (n: number, rng: Rng) => Math.floor(rng() * n);

/** A random quest: which story, which scenes (no repeats) and which finale. */
export function makePlan(rng: Rng = Math.random): Plan {
  const pool = [...SCENES.keys()];
  const scenes: number[] = [];
  while (scenes.length < CHAPTERS - 1) scenes.push(pool.splice(randInt(pool.length, rng), 1)[0]);
  return { quest: randInt(QUESTS.length, rng), scenes, finale: randInt(FINALES.length, rng) };
}

export function parsePlan(raw: string): Plan {
  const p = JSON.parse(raw);
  return { quest: Number(p.quest) % QUESTS.length, scenes: (p.scenes as number[]).map((i) => Number(i) % SCENES.length), finale: Number(p.finale) % FINALES.length };
}

/** The scene for chapter `index` (0-based); the last is the finale. */
export function sceneAt(plan: Plan, index: number): Scene {
  return index >= CHAPTERS - 1 ? FINALES[plan.finale] : SCENES[plan.scenes[index]];
}

/** Fills a text's {hero}/{place}/{foe}/{prize}. */
export function fill(text: string, quest: Quest, hero: string): string {
  return text.replace(/\{(hero|place|foe|prize)\}/g, (_, k) => (k === "hero" ? hero : quest[k as "place" | "foe" | "prize"]));
}

type Hero = Pick<Character, "scores" | "proficiency" | "cls" | "level">;

/** The ability a check really uses for this hero ("ATK" → their attack stat). */
export const realAbility = (c: Hero, a: CheckAbility): Ability => (a === "ATK" ? attackAbility(c) : a);

/** d20 bonus for a check: ability modifier + proficiency + equipped adventure gear. */
export const checkBonus = (c: Hero, a: CheckAbility, kit: Item[] = []) =>
  modifier(Number(c.scores?.[realAbility(c, a)] ?? 10)) + Number(c.proficiency ?? 2) + kitBonus(kit, a, realAbility(c, a));

/** The approach (0 or 1) the hero takes when the viewer doesn't pick: the
 * one with the better bonus (gear included), the first on a tie. */
export const autoPick = (c: Hero, scene: Scene, kit: Item[] = []) =>
  checkBonus(c, scene.options[1].ability, kit) > checkBonus(c, scene.options[0].ability, kit) ? 1 : 0;

/** Check DC: 12 for a scene, 14 for the finale, +1 per 4 levels (the same
 * rate proficiency grows), so the odds stay about the same as heroes level. */
export const checkDc = (level: number, finale: boolean) => (finale ? 14 : 12) + Math.floor((Math.max(1, level) - 1) / 4);

export interface ChapterRoll {
  option: number;
  ability: Ability;
  roll: number;
  bonus: number;
  total: number;
  dc: number;
  success: boolean;
  /** Natural 20 (always succeeds, pays extra) / natural 1 (always fails, costs two hearts). */
  crit: boolean;
  fumble: boolean;
}

/** Rolls one chapter. `pick` is the viewer's 1/2, or 0 to let the hero decide. */
export function rollChapter(c: Hero, scene: Scene, pick: number, finale: boolean, rng: Rng = Math.random, kit: Item[] = [], dcLevel = c.level): ChapterRoll {
  const option = pick === 1 || pick === 2 ? pick - 1 : autoPick(c, scene, kit);
  const a = scene.options[option].ability;
  const roll = randInt(20, rng) + 1;
  const bonus = checkBonus(c, a, kit);
  const total = roll + bonus;
  const dc = checkDc(dcLevel, finale);
  const crit = roll === 20;
  const fumble = roll === 1;
  return { option, ability: realAbility(c, a), roll, bonus, total, dc, success: crit || (!fumble && total >= dc), crit, fumble };
}

const CR_STEPS = ["1/8", "1/4", "1/2", "1", "2", "3", "4", "5", "6", "7", "8"];
/** The monster CR a passed check is paid like: level-appropriate, two steps
 * up for the finale or a natural 20. */
export function rewardCr(level: number, big: boolean): string {
  const base = Math.min(CR_STEPS.length - 1, Math.floor(Math.max(1, level) / 2) + 1);
  return CR_STEPS[Math.min(CR_STEPS.length - 1, base + (big ? 2 : 0))];
}

export const hearts = (grit: number, max = START_GRIT) => "❤️".repeat(Math.max(0, grit)) + "🖤".repeat(Math.max(0, max - grit));
const signed = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The hero for an adventure check: its own scores, since adventure gear is
 * added by the check itself (kitBonus) rather than by getCharacter's boost. */
async function loadHero(username: string, broadcasterId: string): Promise<Character | null> {
  const c = await getCharacter(username, broadcasterId);
  return c ? withoutGear(c) : null;
}

// ── Gear: auto-equip and auto-pickup ──

/** The worn items. */
export const equippedOf = (pack: Carried[]) => pack.filter((c) => c.equipped).map((c) => c.item);

/** Wears what the player chose in each slot, else the best item; returns the items newly put on. */
export async function autoEquip(broadcasterId: string, username: string): Promise<Item[]> {
  const [pack, picks] = await Promise.all([getPack(broadcasterId, username), getPicks(broadcasterId, username)]);
  const kit = bestKit(pack, picks);
  const changed = pack.some((c) => c.equipped !== kit.has(c.key));
  if (changed) await setEquipped(broadcasterId, username, kit);
  return pack.filter((c) => kit.has(c.key) && !c.equipped).map((c) => c.item);
}

/** Picks up a found item: into the pack (dropping the worst unworn item if
 * it's full, or leaving the new one behind if that's the worst), then
 * re-equips. Returns the chat note. */
export async function takeItem(broadcasterId: string, username: string, item: Item): Promise<string> {
  const pack = await getPack(broadcasterId, username);
  const incoming: Carried = { key: Number.MAX_SAFE_INTEGER, item, equipped: false };
  const overflow = packOverflow(pack, incoming, await getPicks(broadcasterId, username));
  const found = `🎁 ${RARITY_ICON[item.rarity]} ${item.name}`;
  if (overflow === incoming) return `${found} left behind (pack full).`;
  if (overflow) await removeFromPack(broadcasterId, username, overflow.key);
  await addToPack(broadcasterId, username, item.id);
  const worn = await autoEquip(broadcasterId, username);
  const on = worn.includes(item) ? " equipped!" : " packed.";
  return `${found}${on}${overflow ? ` Dropped ${overflow.item.name}.` : ""}`;
}

/** A carried item by inventory number, by "=key" (the Twitch panel), or by name — preferring one that isn't worn. */
export function pickCarried(order: Carried[], query: string): Carried | undefined {
  const own = query.trim().match(/^=(\d+)$/);
  if (own) return order.find((x) => x.key === Number(own[1]));
  if (/^\s*\d+\s*$/.test(query)) return findItem(order, query, (x) => x.item.name);
  return findItem(order.filter((x) => !x.equipped), query, (x) => x.item.name) ?? findItem(order, query, (x) => x.item.name);
}

/** How a query is quoted back ("=12" is the panel's, not something they typed). */
const itemQuery = (query: string) => (query.startsWith("=") ? "that any more" : `"${query}"`);

/** The pack in the order !adventure inv numbers it: worn (weapon, armor, trinket), then the rest, oldest first. */
export function inventoryOrder(pack: Carried[]): Carried[] {
  const worn = SLOTS.map((s) => pack.find((c) => c.equipped && c.item.slot === s)).filter((c): c is Carried => !!c);
  return [...worn, ...pack.filter((c) => !worn.includes(c))];
}
/** "45s", "3m", "1h05m" — a wait, rounded up. */
export const waitText = (ms: number) => {
  if (ms < MIN) return `${Math.max(1, Math.ceil(ms / 1000))}s`;
  const m = Math.ceil(ms / MIN);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? `${String(m % 60).padStart(2, "0")}m` : ""}`;
};

/** "!adventure 1 = read the runes (INT) · !adventure 2 = put a shoulder into it (STR)" */
function choiceText(c: Hero, scene: Scene, quest: Quest, hero: string): string {
  const opt = (a: Approach, i: number) => `!adventure ${i + 1} = ${fill(a.label, quest, hero)} (${realAbility(c, a.ability)})`;
  return scene.options.map(opt).join(" · ");
}

/** The "what's next" tail of an update: the coming scene, its choices and
 * when it resolves (`brief`: without the scene's setup, for an update that
 * would otherwise be too long). */
export function nextUpText(c: Hero, plan: Plan, chapterIndex: number, hero: string, inMs: number, brief = false): string {
  const quest = QUESTS[plan.quest];
  const scene = sceneAt(plan, chapterIndex);
  const setup = brief ? `${scene.title}.` : fill(scene.setup, quest, hero);
  const how = brief ? "or your hero picks" : "switch any time before then; no pick = your hero's best";
  return `Next (${chapterIndex + 1}/${CHAPTERS}) in ~${waitText(inMs)}: ${setup} ${choiceText(c, scene, quest, hero)} — ${how}.`;
}

/** One chat message's worth. */
export const CHAT_MAX = 500;

/** One resolved chapter as text: "Rope Bridge (2/5): Mira crosses slow and
 * careful — DEX 🎲14+5=19 vs DC 12 ✔ steps light as a cat…" */
export function chapterLine(r: ChapterRoll, scene: Scene, quest: Quest, hero: string, chapterNo: number): string {
  const a = scene.options[r.option];
  const mark = r.crit ? "✨ nat 20!" : r.fumble ? "💥 nat 1!" : r.success ? "✔" : "✘";
  return `${scene.title} (${chapterNo}/${CHAPTERS}): ${hero} ${fill(a.label, quest, hero)} — ${r.ability} 🎲${r.roll}${signed(r.bonus)}=${r.total} vs DC ${r.dc} ${mark} ${
    fill(r.success ? a.win : a.lose, quest, hero)
  }.`;
}

// ── Party ──

/** One hero on an adventure: the leader, or a member riding along. */
export interface Member {
  username: string;
  name: string;
  /** Without sheet-gear boosts: adventure gear counts through `kit`. */
  hero: Hero;
  kit: Item[];
}

/**
 * Who tackles a scene, and how: the viewer's pick (or else whichever
 * approach the party is best at), made by the member with the best bonus for
 * it. Ties go to the earlier member — the leader first — so a solo hero
 * plays exactly as autoPick says.
 */
export function chooseRoller(members: Member[], scene: Scene, pick: number): { member: Member; option: number } {
  const options = pick === 1 || pick === 2 ? [pick - 1] : [0, 1];
  let best = { member: members[0], option: options[0], bonus: -Infinity };
  for (const option of options) {
    for (const m of members) {
      const b = checkBonus(m.hero, scene.options[option].ability, m.kit);
      if (b > best.bonus) best = { member: m, option, bonus: b };
    }
  }
  return { member: best.member, option: best.option };
}

/** Everyone on `leader`'s adventure who still has a hero, the leader first. */
async function loadParty(broadcasterId: string, leader: string, leaderName: string): Promise<Member[]> {
  const roster = [{ username: leader, display_name: leaderName }, ...(await getParty(broadcasterId, leader))];
  const out: Member[] = [];
  for (const p of roster) {
    const hero = await loadHero(p.username, broadcasterId);
    if (!hero) {
      if (p.username !== leader) await removePartyMember(broadcasterId, p.username);
      continue;
    }
    out.push({ username: p.username, name: p.display_name, hero, kit: equippedOf(await getPack(broadcasterId, p.username)) });
  }
  return out;
}

export interface AdventureReport {
  /** The chat message: every chapter resolved this time, then what's next or how it ended. */
  text: string;
  /** A shorter stand-in for chat when `text` won't fit in one message. */
  summary: string;
  done: boolean;
}

const rewardsText = (xp: number, copper: number, party = false) =>
  `+${xp} XP${party ? " each" : ""}${copper > 0 ? `, 🪙 +${formatCoins(copper)}${party ? " split" : ""}` : ""}`;

type Pay = (cr: string) => Promise<{ xp: number; copper: number }>;

/** A monster on the road (!adventure hunt on): one autohunt bout from the
 * channel's bestiary, fought by the party's members in turn. A win pays like
 * a kill (shared like every adventure reward); a loss costs a heart. */
async function huntOnTheRoad(bid: string, party: Member[], index: number, pay: Pay) {
  const m = party[index % party.length];
  // The fight uses the whole hero, sheet gear and worn adventure gear included, as !autohunt does.
  const c = await getCharacter(m.username, bid);
  if (!c) return { line: "", short: "", xp: 0, copper: 0, gritLost: 0 };
  const monster = (await summonMonster(bid, c.level, null, { azeroth: !!c.wow }))!;
  const fight = simulateMonsterFight(c, m.name, monster);
  await recordMonsterOutcome(bid, monster.name, fight.won, c.level);
  await recordBattle(bid, { kind: "adventure", side: m.name, foe: monster.name, outcome: fight.won ? "win" : "loss" });
  // Manual hunts respect the cooldown from this fight, as they do after an autohunt bout.
  await stampHunt(bid, [m.username]);
  if (!fight.won) return { line: `🏹 On the road, a ${monster.name} drives ${m.name} off (-1❤️).`, short: `🏹 lost to a ${monster.name}`, xp: 0, copper: 0, gritLost: 1 };
  const paid = await pay(monster.cr);
  const bounty = await creditBounty(bid, m.username, monster.name);
  const reward = paid.xp || paid.copper ? ` (${rewardsText(paid.xp, paid.copper, party.length > 1)})` : "";
  return { line: `🏹 On the road, ${m.name} beats a ${monster.name} in ${plural(fight.rounds, "round")}${reward}.${bounty}`, short: `🏹 beat a ${monster.name}`, ...paid, gritLost: 0 };
}

/**
 * Resolves every chapter that is due for one adventure and returns the update
 * to post, or null when nothing was due or another resolver got there first.
 * `forceEnd` (!adventure stop) resolves nothing and ends it where it stands.
 */
export async function settleAdventure(
  session: AdventureSession,
  opts: { now?: number; rng?: Rng; forceEnd?: boolean } = {},
): Promise<AdventureReport | null> {
  const now = opts.now ?? Date.now();
  const rng = opts.rng ?? Math.random;
  const { broadcaster_id: bid, username, display_name: name } = session;
  const plan = parsePlan(session.plan);
  const quest = QUESTS[plan.quest];
  const lines: string[] = [];
  /** The same chapters in a few words each, for the summary. */
  const shorts: string[] = [];
  let s = session;
  let ended = "";
  const leveled = new Map<string, number>();
  let party: Member[] = [];
  const due = s.finished_at === 0 && s.chapter < CHAPTERS && s.next_at <= now && !opts.forceEnd;
  const { chapterMs } = due ? await adventureTimings(bid) : { chapterMs: 0 };

  // Catch-up: an offline stream pauses the cron, so several chapters can be due.
  while (s.finished_at === 0 && s.chapter < CHAPTERS && s.next_at <= now && !opts.forceEnd) {
    if (!(await claimAdventureChapter(bid, username, s.next_at, s.next_at + chapterMs))) break;
    party = await loadParty(bid, username, name);
    if (party[0]?.username !== username) {
      ended = "stopped";
      lines.push(`${name}'s hero is no longer on the roster, so the adventure is over.`);
      break;
    }
    const many = party.length > 1;
    const index = s.chapter;
    const finale = index >= CHAPTERS - 1;
    const scene = sceneAt(plan, index);
    const level = Math.max(...party.map((m) => m.hero.level));
    let leaderLevels = 0;
    // Every member earns the XP; the coin is one pot split between them.
    const pay: Pay = async (cr) => {
      let xp = 0;
      for (const m of party) {
        const g = await awardMonsterXp(m.username, cr, bid);
        if (!g) continue;
        if (m.username === username || !xp) xp = g.gained;
        if (g.leveledTo) {
          leveled.set(m.name, g.leveledTo);
          if (m.username === username) leaderLevels++;
        }
      }
      const paid = await awardMonsterLoot(party.map((m) => m.username), cr, bid);
      return { xp, copper: (paid ?? []).reduce((sum, p) => sum + p.copper, 0) };
    };

    const { member, option } = chooseRoller(party, scene, s.pick);
    const r = rollChapter(member.hero, scene, option + 1, finale, rng, member.kit, level);
    let xp = 0;
    let copper = 0;
    if (r.success) ({ xp, copper } = await pay(rewardCr(level, finale || r.crit)));
    let gritLost = r.success ? 0 : r.fumble ? 2 : 1;
    const line = chapterLine(r, scene, quest, member.name, index + 1);
    // Loot: sometimes on a passed check, always on a nat 20 or a won finale; picked up and worn automatically.
    const found = chapterDrop(r.success, finale || r.crit, rng);
    const drop = found ? ` ${many ? `${member.name}: ` : ""}${await takeItem(bid, member.username, found)}` : "";
    let text = line + (xp || copper ? ` ${rewardsText(xp, copper, many)}.` : "") + drop;
    let logLine = line + drop;
    let short = `${scene.title} ${r.crit ? "✨" : r.fumble ? "💥" : r.success ? "✔" : "✘"}`;
    // A monster on the road — not at the finale, and not once the hearts are gone.
    if (s.hunt && !finale && s.grit - gritLost > 0) {
      const road = await huntOnTheRoad(bid, party, index, pay);
      if (road.line) {
        xp += road.xp;
        copper += road.copper;
        gritLost += road.gritLost;
        text += ` ${road.line}`;
        logLine += ` ${road.line}`;
        short += ` ${road.short}`;
      }
    }
    lines.push(text);
    shorts.push(short + (xp ? ` +${xp} XP` : ""));
    await addAdventureProgress(bid, username, { success: r.success, gritLost, xp, copper, levels: leaderLevels, line: logLine });
    s = (await getAdventure(bid, username)) ?? s;
    if (finale) ended = r.success ? "won" : "fled";
    else if (s.grit <= 0) ended = "fallen";
    if (ended) break;
  }
  if (opts.forceEnd && s.finished_at === 0) ended = "stopped";
  if (!lines.length && !ended) return null;

  const roster = party.length ? party.map((m) => m.username) : [username, ...(await getParty(bid, username)).map((p) => p.username)];
  const many = roster.length > 1;
  const who = many ? `${name}'s party` : name;
  if (ended) {
    await finishAdventure(bid, username, ended, now);
    for (const u of roster) await recordAdventureResult(bid, u, s, ended, quest.title, now);
    await disbandParty(bid, username);
    // The battle tracker's "Recent battles" (overlay) and the Orrery's deeds.
    await recordBattle(bid, {
      kind: "adventure",
      side: many ? `${name} +${roster.length - 1}` : name,
      foe: quest.foe,
      outcome: ended === "won" ? "win" : ended === "fallen" ? "loss" : "retreat",
      note: `${quest.title} · ${s.successes}/${s.chapter} checks`,
    });
  }
  const totals = `${s.successes}/${s.chapter} checks passed, ${rewardsText(s.total_xp, s.total_copper, many)}`;
  const level = !leveled.size
    ? ""
    : !many && leveled.size === 1 && leveled.has(name)
    ? ` 🎉 Leveled up to ${leveled.get(name)}!`
    : ` 🎉 ${[...leveled].map(([n, l]) => `${n} reaches level ${l}`).join(", ")}!`;
  let tail: string;
  let briefTail = "";
  if (ended === "won") tail = `🏆 "${quest.title}" complete! ${totals}.${level}`;
  else if (ended === "fled") tail = `🏳️ "${quest.title}" ends in retreat: ${totals}.${level}`;
  else if (ended === "fallen") tail = `💀 Out of hearts, ${who} limps home. "${quest.title}" ends at chapter ${s.chapter}/${CHAPTERS}: ${totals}.${level}`;
  else if (ended === "stopped") tail = `🏠 ${who} heads home from "${quest.title}" after ${s.chapter}/${CHAPTERS} chapters: ${totals}.`;
  else {
    const hero = party[0]?.hero ?? (await loadHero(username, bid));
    tail = level + (hero ? ` ${nextUpText(hero, plan, s.chapter, name, s.next_at - now)}` : "");
    briefTail = level + (hero ? ` ${nextUpText(hero, plan, s.chapter, name, s.next_at - now, true)}` : "");
  }
  if (ended) {
    const { restMs } = await adventureTimings(bid);
    if (restMs > 0) tail += ` ⏳ ${waitText(restMs)} rest.`;
  }
  const tags = many ? roster.slice(1).map((u) => ` @${party.find((m) => m.username === u)?.name ?? u}`).join("") : "";
  const head = `📜 @${name}${tags} `;
  // Remaining hearts open the message.
  const health = hearts(s.grit, s.max_grit);
  const squash = (t: string) => healthFirst(health, t.replace(/\s+/g, " ").trim());
  let text = squash(`${head}${lines.join(" ")} ${tail}`);
  if (text.length > CHAT_MAX && briefTail) text = squash(`${head}${lines.join(" ")} ${briefTail}`);
  const summary = `${head}${shorts.join(" · ")}${shorts.length ? ". " : ""}${
    ended ? tail : `${level} Next: chapter ${s.chapter + 1}/${CHAPTERS} resolves in ~${waitText(s.next_at - now)} — !adventure 1 / 2 to choose:`
  }`;
  return { text, summary: squash(summary), done: !!ended };
}

export function postAdventureReport(r: AdventureReport, broadcasterId: string) {
  return sendChatMessages(r.text, broadcasterId, { summary: r.summary, ai: false });
}

const SETTINGS: Record<string, string> = {
  chapter: "adventure.chapter", chapters: "adventure.chapter", time: "adventure.chapter", length: "adventure.chapter",
  rest: "adventure.rest", cooldown: "adventure.rest", wait: "adventure.rest",
  max: "adventure.max", heroes: "adventure.max", limit: "adventure.max",
};

/** The menu of everything !adventure does, as two chat messages (each fits
 * in one: a longer reply would be cut down to a summary and a link). */
export function menuText(t: { chapterMs: number; restMs: number }): [string, string] {
  const rest = t.restMs > 0 ? `, then ${waitText(t.restMs)} rest` : "";
  return [
    `!adventure start — ${CHAPTERS} chapters, each resolves after ${waitText(t.chapterMs)} (≈${waitText(t.chapterMs * CHAPTERS)}${rest}) · status · 1 / 2 — pick or switch the next approach until it resolves · stop`,
    `Party up: !adventure invite @name · join · leave (up to ${PARTY_MAX}) · Monsters: hunt on|off (a fight on the road each chapter) · autohunt [20m] · Gear: shop · buy # · sell # · drop # · inv · wear # · remove # · Mods: set`,
  ];
}

/** Handles every !adventure command. Returns true if the message matched. */
export async function handleAdventureCommand(
  chatMessage: string,
  chatter: string,
  display: string,
  broadcasterId: string,
  isModerator = false,
): Promise<boolean> {
  const m = chatMessage.trim().match(/^!adventure(?:\s+(\S+)(?:\s+(.*))?)?$/i);
  if (!m) return false;
  const arg = (m[1] ?? "").toLowerCase();
  const rest = (m[2] ?? "").trim();
  const user = chatter.toLowerCase();
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  const now = Date.now();

  if (arg === "shop" || arg === "store") return await showShop(display, broadcasterId), true;
  if (arg === "buy") return await buyItem(rest, user, display, broadcasterId), true;
  if (arg === "sell") return await sellItem(rest, user, display, broadcasterId), true;
  if (arg === "drop") return await dropItem(rest, user, display, broadcasterId), true;
  if (["wear", "equip", "select", "use"].includes(arg)) return await wearItem(rest, user, display, broadcasterId), true;
  if (["remove", "unequip", "takeoff"].includes(arg)) return await takeOffItem(rest, user, display, broadcasterId), true;
  if (["inv", "inventory", "bag", "pack", "gear", "kit"].includes(arg)) return await showInventory(user, display, broadcasterId), true;
  if (arg === "set" || arg === "settings") return await adventureSettings(rest, display, broadcasterId, isModerator), true;
  if (arg === "autohunt") {
    if (!(await isCommandGroupEnabled(broadcasterId, "autohunt"))) {
      await say("autohunt is switched off in this channel.");
      return true;
    }
    return await handleAutohuntCommand(`!autohunt ${rest}`.trim(), chatter, display, broadcasterId);
  }

  // Riding along on someone else's adventure? Then that's the adventure every answer is about.
  let membership = await getMembership(broadcasterId, user);
  const leader = membership?.leader ?? user;
  let session = await getAdventure(broadcasterId, leader);
  if (membership && (!session || session.finished_at !== 0)) {
    // The adventure ended without taking its party home: tidy up.
    await removePartyMember(broadcasterId, user);
    membership = null;
    session = await getAdventure(broadcasterId, user);
  }
  // Bring a running adventure up to date first, so every answer is current.
  if (session && session.finished_at === 0) {
    const report = await settleAdventure(session, { now });
    if (report) await postAdventureReport(report, broadcasterId);
    session = await getAdventure(broadcasterId, membership?.leader ?? user);
    if (report && arg === "status") return true; // that update already says where things stand
  }
  const running = session && session.finished_at === 0 ? session : null;
  if (membership && !running) membership = null; // it just ended, party and all
  const own = membership ? await getAdventure(broadcasterId, user) : session;
  const timings = await adventureTimings(broadcasterId);
  const notOnOne = "you're not on an adventure — !adventure start to set out, or !adventure for the menu.";

  if (!arg || arg === "menu" || arg === "help" || arg === "?") {
    let where: string;
    if (running) {
      const quest = QUESTS[parsePlan(running.plan).quest];
      const with_ = membership ? ` with ${running.display_name}'s party` : "";
      where = `📜 You're on "${quest.title}"${with_}: chapter ${Math.min(running.chapter + 1, CHAPTERS)}/${CHAPTERS} resolves in ~${
        waitText(running.next_at - now)
      }.`;
    } else if (own && own.finished_at + timings.restMs > now) where = `📜 Your hero is resting — ready for another adventure in ${waitText(own.finished_at + timings.restMs - now)}.`;
    else where = "📜 Your hero is ready for an adventure.";
    const [core, more] = menuText(timings);
    const health = running ? hearts(running.grit, running.max_grit) : "";
    await sendChatMessages(healthFirst(health, `@${display} ${where} ${core}`), broadcasterId, { ai: false });
    await sendChatMessages(`📜 ${more}`, broadcasterId, { ai: false });
    return true;
  }

  if (arg === "stop" || arg === "end" || arg === "quit" || arg === "home") {
    if (!running) {
      await say(notOnOne);
      return true;
    }
    if (membership) return await leaveParty(user, display, running, broadcasterId), true;
    const report = await settleAdventure(running, { now, forceEnd: true });
    if (report) await postAdventureReport(report, broadcasterId);
    return true;
  }

  if (arg === "leave") {
    if (!membership || !running) await say(running ? "it's your adventure — !adventure stop heads home (and takes your party with you)." : notOnOne);
    else await leaveParty(user, display, running, broadcasterId);
    return true;
  }

  if (arg === "1" || arg === "2") {
    if (!running) {
      await say(notOnOne);
      return true;
    }
    const plan = parsePlan(running.plan);
    const quest = QUESTS[plan.quest];
    const scene = sceneAt(plan, running.chapter);
    const party = await loadParty(broadcasterId, running.username, running.display_name);
    const choice = Number(arg);
    const a = scene.options[choice - 1];
    await setAdventurePick(broadcasterId, running.username, choice);
    const by = party.length ? chooseRoller(party, scene, choice).member : null;
    const bonus = by ? ` (${realAbility(by.hero, a.ability)} ${signed(checkBonus(by.hero, a.ability, by.kit))})` : "";
    const other = choice === 1 ? 2 : 1;
    const who = by?.name ?? display;
    await say(
      `got it — at ${scene.title}, ${who} ${fill(a.label, quest, who)}${bonus}. That resolves in ~${
        waitText(running.next_at - now)
      }; until then you can switch with !adventure ${other}.`,
    );
    return true;
  }

  if (arg === "hunt" || arg === "hunting") {
    if (!running) {
      await say(notOnOne);
      return true;
    }
    const want = /^(on|yes|1|true)$/i.test(rest) ? true : /^(off|no|0|false)$/i.test(rest) ? false : null;
    if (want === null) {
      await say(`hunting on the road is ${running.hunt ? "on: a monster every chapter, win for XP and loot, lose a ❤️" : "off"} — !adventure hunt ${running.hunt ? "off" : "on"} to change it.`);
      return true;
    }
    if (membership) {
      await say(`only ${running.display_name} (who leads the party) can change that.`);
      return true;
    }
    await setAdventureHunt(broadcasterId, user, want);
    await say(want ? "🏹 your hero will fight a monster on the road every chapter (win: XP and loot; lose: a ❤️)." : "🏹 no more monster hunting on the road — just the quest.");
    return true;
  }

  if (arg === "invite") {
    await invite(rest, user, display, running, membership !== null, broadcasterId, now);
    return true;
  }
  if (arg === "join" || arg === "accept") {
    await join(user, display, running, broadcasterId, now);
    return true;
  }

  if (arg === "status") {
    if (!running) {
      if (own) {
        const quest = QUESTS[parsePlan(own.plan).quest];
        const how: Record<string, string> = { won: "🏆 completed", fled: "🏳️ fled", fallen: "💀 out of hearts", stopped: "🏠 headed home" };
        const wait = own.finished_at + timings.restMs - now;
        await say(
          `your last adventure, "${quest.title}": ${how[own.outcome] ?? "ended"} after ${own.chapter}/${CHAPTERS} chapters, ${own.successes} checks passed, ${
            rewardsText(own.total_xp, own.total_copper)
          }. ${wait > 0 ? `Your hero rests for ${waitText(wait)} more, then !adventure start.` : "Ready for another — !adventure start."}`,
        );
      } else await say(notOnOne);
      return true;
    }
    const plan = parsePlan(running.plan);
    const quest = QUESTS[plan.quest];
    const party = await loadParty(broadcasterId, running.username, running.display_name);
    const scene = sceneAt(plan, running.chapter);
    const pick = running.pick ? ` Picked: ${running.pick} (${fill(scene.options[running.pick - 1].label, quest, display)}).` : "";
    const members = party.length > 1 ? ` Party: ${party.map((p) => p.name).join(", ")}.` : "";
    const many = party.length > 1;
    const health = hearts(running.grit, running.max_grit);
    const head = `📜 "${quest.title}" — ${running.chapter}/${CHAPTERS} chapters done, ${running.successes} checks passed, ${
      rewardsText(running.total_xp, running.total_copper, many)
    }.`;
    await sendChatMessages(
      healthFirst(health, `@${display} ${head}${members} ${party[0] ? nextUpText(party[0].hero, plan, running.chapter, running.display_name, running.next_at - now) : ""}${pick} Hunting on the road: ${
        running.hunt ? "on" : "off"
      }. ${membership ? "!adventure leave" : "!adventure stop"} to head home.`),
      broadcasterId,
      {
        ai: false,
        summary: healthFirst(health, `${head} Chapter ${running.chapter + 1}/${CHAPTERS} (${scene.title}) resolves in ~${waitText(running.next_at - now)}${
          running.pick ? `, you picked ${running.pick}` : ""
        } — !adventure 1 / 2 until then. The choices:`),
      },
    );
    return true;
  }

  if (arg !== "start" && arg !== "go" && arg !== "begin" && arg !== "quest") {
    await say(`I don't know "!adventure ${arg}" — !adventure shows the menu.`);
    return true;
  }

  // Start
  if (running) {
    await say(
      `you're already on "${QUESTS[parsePlan(running.plan).quest].title}"${membership ? ` with ${running.display_name}'s party` : ""} — chapter ${
        running.chapter + 1
      }/${CHAPTERS} resolves in ~${waitText(running.next_at - now)}. !adventure status for the choices.`,
    );
    return true;
  }
  const c = await loadHero(user, broadcasterId);
  if (!c) {
    await say("you need a saved character to go adventuring — try !createchar first.");
    return true;
  }
  if (own && own.finished_at + timings.restMs > now) {
    await say(
      `your hero is still resting from the last adventure — ready in ${waitText(own.finished_at + timings.restMs - now)} (heroes rest ${
        waitText(timings.restMs)
      } after each one). You can still join a friend's party if they !adventure invite you.`,
    );
    return true;
  }
  if (await countRunningAdventures(broadcasterId) >= timings.max) {
    await say(`the roads are crowded (${timings.max} adventures already under way) — try again shortly, or ask someone on one to !adventure invite you.`);
    return true;
  }
  const plan = makePlan();
  const quest = QUESTS[plan.quest];
  await autoEquip(broadcasterId, user);
  const kit = equippedOf(await getPack(broadcasterId, user));
  const maxGrit = START_GRIT + kitHearts(kit);
  await createAdventure({
    broadcaster_id: broadcasterId,
    username: user,
    display_name: display,
    started_at: now,
    next_at: now + timings.chapterMs,
    chapter: 0,
    plan: JSON.stringify(plan),
    pick: 0,
    grit: maxGrit,
    max_grit: maxGrit,
    successes: 0,
    total_xp: 0,
    total_copper: 0,
    levels_gained: 0,
    log: "",
    finished_at: 0,
    outcome: "",
    hunt: 1,
  });
  const health = hearts(maxGrit, maxGrit);
  const intro = healthFirst(health, `📜 @${display} begins "${quest.title}": ${fill(quest.hook, quest, display)}`);
  const pace = `${CHAPTERS} chapters, each resolves after ${waitText(timings.chapterMs)}, with a monster on the road each one (!adventure hunt off to skip).`;
  let next = nextUpText(c, plan, 0, display, timings.chapterMs);
  if (`${intro} ${next}`.length > CHAT_MAX) next = nextUpText(c, plan, 0, display, timings.chapterMs, true);
  await sendChatMessages(`${intro} ${next}`, broadcasterId, {
    ai: false,
    summary: `${health}${HEALTH_SEP}📜 @${display} begins "${quest.title}"! ${pace} Chapter 1 resolves in ~${waitText(timings.chapterMs)} — !adventure 1 / 2 to choose:`,
  });
  return true;
}

// ── Party ──

async function invite(
  rest: string,
  user: string,
  display: string,
  running: AdventureSession | null,
  isMember: boolean,
  broadcasterId: string,
  now: number,
) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  const target = (rest.match(/^@?(\w{1,25})/)?.[1] ?? "").toLowerCase();
  if (!target) return void (await say("invite who? !adventure invite @name"));
  if (!running) return void (await say("start an adventure first (!adventure start), then invite friends along."));
  if (isMember) return void (await say(`only ${running.display_name}, who leads the party, can invite.`));
  if (target === user) return void (await say("you're already on it!"));
  if (running.chapter >= CHAPTERS - 1) return void (await say("too late to bring anyone — it's the finale!"));
  const party = await getParty(broadcasterId, user);
  if (party.length + 1 >= PARTY_MAX) return void (await say(`your party is full (${PARTY_MAX} heroes).`));
  if (party.some((p) => p.username === target)) return void (await say(`${target} is already in your party.`));
  const hero = await getCharacter(target, broadcasterId);
  if (!hero) return void (await say(`${target} has no saved character to bring along.`));
  const theirs = await getAdventure(broadcasterId, target);
  if ((theirs && theirs.finished_at === 0) || (await getMembership(broadcasterId, target))) {
    return void (await say(`${target} is already on an adventure.`));
  }
  await createInvite(broadcasterId, user, target, now + INVITE_MS);
  const quest = QUESTS[parsePlan(running.plan).quest];
  await sendChatMessages(
    `📜 @${target}, ${display} invites you along on "${quest.title}" (chapter ${running.chapter + 1}/${CHAPTERS}) — type !adventure join within ${
      waitText(INVITE_MS)
    }. Everyone in the party earns the XP, the coin is split, and each hero adds a ❤️.`,
    broadcasterId,
    { ai: false },
  );
}

async function join(user: string, display: string, running: AdventureSession | null, broadcasterId: string, now: number) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  if (running) {
    return void (await say(`you're already on "${QUESTS[parsePlan(running.plan).quest].title}" — finish it (or !adventure ${running.username === user ? "stop" : "leave"}) first.`));
  }
  const leader = await takeInvite(broadcasterId, user, now);
  if (!leader) return void (await say("you have no open invitation — someone on an adventure can bring you with !adventure invite @you."));
  const hero = await getCharacter(user, broadcasterId);
  if (!hero) return void (await say("you need a saved character to go adventuring — try !createchar first."));
  const theirs = await getAdventure(broadcasterId, leader);
  if (!theirs || theirs.finished_at !== 0 || theirs.chapter >= CHAPTERS - 1) return void (await say("that adventure has already ended (or reached its finale)."));
  if ((await getParty(broadcasterId, leader)).length + 1 >= PARTY_MAX) return void (await say("that party is already full."));
  await autoEquip(broadcasterId, user);
  await addPartyMember(broadcasterId, leader, user, display, now);
  await adjustAdventureHearts(broadcasterId, leader, 1);
  const s = (await getAdventure(broadcasterId, leader)) ?? theirs;
  const quest = QUESTS[parsePlan(s.plan).quest];
  await sendChatMessages(
    `${hearts(s.grit, s.max_grit)}${HEALTH_SEP}🤝 @${display} joins ${s.display_name}'s party on "${quest.title}" (+1❤️). Chapter ${s.chapter + 1}/${CHAPTERS} resolves in ~${
      waitText(s.next_at - now)
    } — anyone in the party can !adventure 1 / 2, and !adventure leave heads home.`,
    broadcasterId,
    { ai: false },
  );
}

async function leaveParty(user: string, display: string, running: AdventureSession, broadcasterId: string) {
  if (!(await removePartyMember(broadcasterId, user))) return;
  await adjustAdventureHearts(broadcasterId, running.username, -1);
  const s = (await getAdventure(broadcasterId, running.username)) ?? running;
  await sendChatMessages(
    `${hearts(s.grit, s.max_grit)}${HEALTH_SEP}🏠 @${display} leaves ${running.display_name}'s party and heads home, keeping everything earned so far.`,
    broadcasterId,
    { ai: false },
  );
}

/** !adventure set [chapter|rest|max] [value] — mods change the channel's timings. */
async function adventureSettings(rest: string, display: string, broadcasterId: string, isModerator: boolean) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  const t = await adventureTimings(broadcasterId);
  const now = `chapters take ${waitText(t.chapterMs)} each, heroes rest ${t.restMs > 0 ? waitText(t.restMs) : "no time"} between adventures, and up to ${t.max} run at once`;
  const [what = "", ...value] = rest.split(/\s+/).filter(Boolean);
  const key = SETTINGS[what.toLowerCase()];
  if (!key || !value.length) {
    await say(`⚙️ Right now ${now}.${isModerator ? " Mods: !adventure set chapter 2m · !adventure set rest 5m · !adventure set max 10 (or default)." : ""}`);
    return;
  }
  if (!isModerator) return void (await say(`only mods can change that. Right now ${now}.`));
  const o = optionDef(key)!;
  const parsed = parseOptionInput(o, value.join(" "));
  if (!parsed.ok) return void (await say(parsed.error));
  await setOptionValue(broadcasterId, key, parsed.value);
  forgetOptionCache(broadcasterId);
  const v = formatValue(o, await optNum(broadcasterId, key));
  const said: Record<string, string> = {
    "adventure.chapter": `⚙️ adventure chapters now take ${v} each (from the next chapter on).`,
    "adventure.rest": `⚙️ heroes now rest ${v === "off" ? "no time" : v} between adventures.`,
    "adventure.max": `⚙️ up to ${v} adventures can run at once.`,
  };
  await say(said[key]);
}

// ── Shop and inventory ──

async function showShop(display: string, broadcasterId: string) {
  const { items, restockInMs } = shopStock(broadcasterId);
  const list = items.map((i, n) => `${n + 1}. ${itemText(i)} ${formatCoins(PRICE[i.rarity])}`).join(" · ");
  const coinOff = !(await isPointsEnabled(broadcasterId)) ? " (Coin is off in this channel, so nothing can be bought.)" : "";
  await sendChatMessages(
    `@${display} 🛒 Adventure shop, restocks in ${waitText(restockInMs)}: ${list} — !adventure buy <#>. Gear only counts on adventures, and the best in each slot is worn automatically.${coinOff}`,
    broadcasterId,
    { ai: false, summary: `@${display} 🛒 Adventure shop: ${items.length} wares, restocks in ${waitText(restockInMs)} — !adventure buy <#>.` },
  );
}

async function buyItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  if (!(await isPointsEnabled(broadcasterId))) {
    await say("the adventure shop takes coin, and coin is off in this channel.");
    return;
  }
  const { items } = shopStock(broadcasterId);
  const byId = query.match(/^=(\w+)$/)?.[1];
  const item = byId ? items.find((i) => i.id === byId) : findItem(items, query, (i) => i.name);
  if (!item) {
    await say(byId ? "the shop has restocked and that's gone — have a look at what's in now." : query ? `the shop has nothing called "${query}" — !adventure shop shows what's for sale.` : "buy what? !adventure buy <#> — see !adventure shop.");
    return;
  }
  const pack = await getPack(broadcasterId, user);
  if (pack.length >= PACK_SIZE) {
    await say(`your pack is full (${PACK_SIZE} items) — !adventure sell <#> something first.`);
    return;
  }
  const price = PRICE[item.rarity];
  if (!(await trySpend(broadcasterId, user, price))) {
    const have = (await getBalance(broadcasterId, user))?.balance ?? 0;
    await say(`${item.name} costs ${formatCoins(price)} — you have ${formatCoins(have)}.`);
    return;
  }
  await addToPack(broadcasterId, user, item.id);
  const worn = await autoEquip(broadcasterId, user);
  const left = (await getBalance(broadcasterId, user))?.balance ?? 0;
  const on = worn.includes(item) ? "equipped!" : `into the pack, not worn (!adventure wear ${item.name} to put it on).`;
  await say(`🛒 bought ${itemText(item)} for ${formatCoins(price)} — ${on} (${formatCoins(left)} left)`);
}

async function sellItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  if (!(await isPointsEnabled(broadcasterId))) {
    await say("nobody's buying — coin is off in this channel.");
    return;
  }
  // Selling turns gear into fresh coin, so it's closed while offline like every other way to earn.
  if (!(await canEarnGold(broadcasterId))) {
    await say("nobody's buying while the stream is offline — come back when it's live.");
    return;
  }
  const order = inventoryOrder(await getPack(broadcasterId, user));
  const c = pickCarried(order, query);
  if (!c) {
    await say(query ? `you aren't carrying ${itemQuery(query)} — !adventure inv shows your gear.` : "sell what? !adventure sell <#> — see !adventure inv.");
    return;
  }
  if (!(await removeFromPack(broadcasterId, user, c.key))) return;
  const paid = sellPrice(c.item);
  await adjustBalance(broadcasterId, user, display, paid);
  const worn = await autoEquip(broadcasterId, user);
  await say(`sold ${c.item.name} for ${formatCoins(paid)}.${worn.length ? ` Now wearing ${worn.map((i) => i.name).join(", ")}.` : ""}`);
}

/** !adventure drop <#|name> (and !drop): leaves an item behind, no coin. */
export async function dropItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  const order = inventoryOrder(await getPack(broadcasterId, user));
  const c = pickCarried(order, query);
  if (!c) {
    await say(query ? `you aren't carrying ${itemQuery(query)} — !adventure inv shows your gear.` : "drop what? !adventure drop <#> — see !adventure inv.");
    return;
  }
  if (!(await removeFromPack(broadcasterId, user, c.key))) return;
  const worn = await autoEquip(broadcasterId, user);
  await say(`the ${c.item.name} is left behind on the road.${worn.length ? ` Now wearing ${worn.map((i) => i.name).join(", ")}.` : ""}`);
}

/** !adventure wear <#|name|best>: puts an item on and keeps it on, whatever
 * else turns up; "best" goes back to choosing automatically. */
async function wearItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  if (/^(best|auto)$/i.test(query)) {
    await clearPicks(broadcasterId, user);
    await autoEquip(broadcasterId, user);
    const worn = equippedOf(await getPack(broadcasterId, user));
    await say(`your hero wears the best gear in the pack again${worn.length ? `: ${worn.map((i) => i.name).join(", ")}` : ""}.`);
    return;
  }
  const c = pickCarried(inventoryOrder(await getPack(broadcasterId, user)), query);
  if (!c) {
    await say(query ? `you aren't carrying ${itemQuery(query)} — !adventure inv shows your gear.` : "wear what? !adventure wear <#> — see !adventure inv. (!adventure wear best picks for you.)");
    return;
  }
  await setPick(broadcasterId, user, c.item.slot, c.key);
  await autoEquip(broadcasterId, user);
  await say(`${SLOT_ICON[c.item.slot]} now wearing ${itemText(c.item)}, and keeping it on. !adventure wear best goes back to automatic.`);
}

/** !adventure remove <#|name>: takes a worn item off (it stays in the pack)
 * and leaves that slot empty. */
async function takeOffItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  const order = inventoryOrder(await getPack(broadcasterId, user));
  const c = /^[=\d]/.test(query) ? pickCarried(order, query) : findItem(order.filter((x) => x.equipped), query, (x) => x.item.name);
  if (!c || !c.equipped) {
    await say(
      c
        ? `you aren't wearing the ${c.item.name}. To get rid of it: !adventure sell or !adventure drop.`
        : query
        ? `you aren't wearing ${itemQuery(query)} — !adventure inv shows your gear.`
        : "take off what? !adventure remove <#> — see !adventure inv.",
    );
    return;
  }
  await setPick(broadcasterId, user, c.item.slot, 0);
  await autoEquip(broadcasterId, user);
  await say(`you take off the ${c.item.name}; it's in your pack. !adventure wear <#> puts something on, !adventure wear best picks for you.`);
}

export { buyItem as buyAdventureItem, sellItem as sellAdventureItem };

async function showInventory(user: string, display: string, broadcasterId: string) {
  await autoEquip(broadcasterId, user);
  const order = inventoryOrder(await getPack(broadcasterId, user));
  const sheet = (await getCharacter(user, broadcasterId))?.items?.length ?? 0;
  const sheetNote = sheet ? ` Plus ${plural(sheet, "piece")} of gear on your sheet (!gear).` : "";
  if (!order.length) {
    await sendChatMessages(`@${display} 🎒 your pack is empty. Adventures turn up gear, or browse !adventure shop.${sheetNote}`, broadcasterId, { ai: false });
    return;
  }
  const worn = order.filter((c) => c.equipped);
  const wornText = SLOTS.map((slot) => {
    const n = order.findIndex((c) => c.equipped && c.item.slot === slot);
    return n < 0 ? `${SLOT_ICON[slot]} —` : `${SLOT_ICON[slot]} ${n + 1}. ${order[n].item.name} (${bonusText(order[n].item)})`;
  }).join(" · ");
  const packed = order.slice(worn.length).map((c, i) => `${worn.length + i + 1}. ${c.item.name} (${bonusText(c.item)})`).join(" · ");
  const hearts = kitHearts(worn.map((c) => c.item));
  await sendChatMessages(
    `@${display} 🎒 Worn: ${wornText}${hearts ? ` (+${hearts}❤️ per adventure)` : ""} | Pack ${order.length}/${PACK_SIZE}: ${packed || "nothing else"} — !adventure wear / remove / sell / drop <#>.${sheetNote}`,
    broadcasterId,
    { ai: false, summary: `@${display} 🎒 ${order.length}/${PACK_SIZE} items, wearing ${worn.map((c) => c.item.name).join(", ")}.` },
  );
}

// ── On the character sheet (!char, the character page) ──

export interface AdventureSheet {
  /** Worn gear, e.g. "🟢 Chain Shirt (+2 CON)". */
  worn: string[];
  /** Carried but not worn. */
  pack: string[];
  record: AdventureRecord | null;
  /** The adventure under way: 'chapter 2/5 of "The Drowned Bell"'. */
  current: string | null;
}

export async function adventureSheet(broadcasterId: string, username: string): Promise<AdventureSheet> {
  const [order, record, session] = await Promise.all([
    getPack(broadcasterId, username).then(inventoryOrder).catch(() => [] as Carried[]),
    getAdventureRecord(broadcasterId, username).catch(() => null),
    getAdventure(broadcasterId, username).catch(() => null),
  ]);
  let running = session && session.finished_at === 0 ? session : null;
  let with_ = "";
  if (!running) {
    // Riding along in someone else's party.
    const member = await getMembership(broadcasterId, username).catch(() => null);
    const theirs = member ? await getAdventure(broadcasterId, member.leader).catch(() => null) : null;
    if (theirs && theirs.finished_at === 0) {
      running = theirs;
      with_ = ` with ${theirs.display_name}'s party`;
    }
  }
  const current = running ? `chapter ${Math.min(running.chapter + 1, CHAPTERS)}/${CHAPTERS} of "${QUESTS[parsePlan(running.plan).quest].title}"${with_}` : null;
  return {
    worn: order.filter((c) => c.equipped).map((c) => itemText(c.item)),
    pack: order.filter((c) => !c.equipped).map((c) => itemText(c.item)),
    record,
    current,
  };
}

/** The adventure part of !char: " | 📜 on chapter 2/5 of "…" · 3 quests (2 won) | ⚔️ Chain Shirt, Flametongue". */
export function adventureCharNote(a: AdventureSheet): string {
  const parts: string[] = [];
  const r = a.record;
  const tally = r?.quests ? `${plural(r.quests, "quest")} (${r.won} won)` : "";
  if (a.current || tally) parts.push(`📜 ${[a.current ? `on ${a.current}` : "", tally].filter(Boolean).join(" · ")}`);
  if (a.worn.length) parts.push(`⚔️ ${a.worn.map((w) => w.replace(/^\S+ /, "").replace(/ \(.*\)$/, "")).join(", ")}`);
  return parts.length ? ` | ${parts.join(" | ")}` : "";
}

// ── On the Twitch panel (extension_play.ts) ──

/** Where a viewer's adventure stands, for the extension's Adventure tab.
 * Looking resolves nothing: a due chapter waits for the cron or chat. */
export async function adventurePanel(broadcasterId: string, username: string) {
  const now = Date.now();
  const [own, membership, timings] = await Promise.all([
    getAdventure(broadcasterId, username),
    getMembership(broadcasterId, username),
    adventureTimings(broadcasterId),
  ]);
  const theirs = membership ? await getAdventure(broadcasterId, membership.leader) : null;
  const riding = !!theirs && theirs.finished_at === 0;
  const s = riding ? theirs : own && own.finished_at === 0 ? own : null;
  const base = { chapters: CHAPTERS, chapterMs: timings.chapterMs };
  if (!s) {
    const last = own
      ? {
        quest: QUESTS[parsePlan(own.plan).quest].title,
        outcome: own.outcome,
        chapter: own.chapter,
        xp: own.total_xp,
        gold: own.total_copper > 0 ? formatCoins(own.total_copper) : null,
      }
      : null;
    return { ...base, running: null, restMs: own ? Math.max(0, own.finished_at + timings.restMs - now) : 0, last };
  }
  const plan = parsePlan(s.plan);
  const quest = QUESTS[plan.quest];
  const scene = sceneAt(plan, s.chapter);
  const party = await loadParty(broadcasterId, s.username, s.display_name);
  return {
    ...base,
    restMs: 0,
    last: null,
    running: {
      quest: quest.title,
      chapter: Math.min(s.chapter + 1, CHAPTERS),
      hearts: Math.max(0, s.grit),
      maxHearts: s.max_grit,
      passed: s.successes,
      xp: s.total_xp,
      gold: s.total_copper > 0 ? formatCoins(s.total_copper) : null,
      nextInMs: Math.max(0, s.next_at - now),
      hunt: s.hunt === 1,
      leader: riding ? s.display_name : null,
      party: party.length > 1 ? party.map((p) => p.name) : [],
      scene: scene.title,
      setup: fill(scene.setup, quest, s.display_name),
      pick: s.pick,
      options: scene.options.map((o, i) => {
        const by = party.length ? chooseRoller(party, scene, i + 1).member : null;
        return {
          label: fill(o.label, quest, by?.name ?? s.display_name),
          check: by ? `${realAbility(by.hero, o.ability)} ${signed(checkBonus(by.hero, o.ability, by.kit))}` : o.ability,
          by: party.length > 1 && by ? by.name : null,
        };
      }),
    },
  };
}

/** The hero's gear and the shop, for the extension's inventory and shop. */
export async function gearPanel(broadcasterId: string, username: string) {
  const [pack, picks, coinOn, canSell, balance] = await Promise.all([
    getPack(broadcasterId, username),
    getPicks(broadcasterId, username),
    isPointsEnabled(broadcasterId),
    canEarnGold(broadcasterId),
    getBalance(broadcasterId, username),
  ]);
  const { items, restockInMs } = shopStock(broadcasterId);
  const purse = coinOn ? balance?.balance ?? 0 : 0;
  const about = (i: Item) => ({ name: i.name, slot: i.slot, rarity: i.rarity, bonus: bonusText(i) });
  return {
    size: PACK_SIZE,
    items: inventoryOrder(pack).map((c) => ({ key: c.key, ...about(c.item), worn: c.equipped, sell: canSell ? formatCoins(sellPrice(c.item)) : null })),
    /** The player chose some of it themselves (so "wear the best" does something). */
    chosen: Object.keys(picks).length > 0,
    shop: {
      open: coinOn,
      purse: formatCoins(purse),
      restockInMs,
      full: pack.length >= PACK_SIZE,
      items: items.map((i) => ({ id: i.id, ...about(i), price: formatCoins(PRICE[i.rarity]), afford: purse >= PRICE[i.rarity] })),
    },
  };
}
