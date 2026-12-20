// WoW trophies: the items a WoW hero's kills drop (wow_loot.ts) are kept,
// can be looked at, and can be held — one in each hand, or one two-hander in
// both — and what a hero holds changes their character.
//
//   !trophies [@user]           the hero's trophies, best first, with what's held
//   !trophy <#|name>            one trophy in full: quality, hands, stats
//   !equip <#|name> [main|off]  hold it (a two-hander takes both hands)
//   !unequip [main|off|all]     put it away (default: both hands)
//
// Every gear trophy (green and up) has stats: a green's "of the Bear/Eagle…"
// suffix names its two abilities the classic way (Bear = Strength + Stamina →
// STR + CON, Owl = Intellect + Spirit → INT + WIS …), a boss's blue or purple
// leans on its kind (a Warblade STR, a Greatstaff INT, a Signet CHA), epics and
// legendaries add max HP, and a two-hander gets +1 more on its main stat.
// White trade goods (cloth, ore) are trophies to look at, not to hold; gray
// junk is vendored when it drops and never kept.
//
// Holding a trophy works like peddler gear (gear.ts applyGear): the bonus is
// written onto the sheet's scores and max HP, so duels, hunts, raids, !char
// and the character page all see it, and the sheet gets a line
//   "Main hand: [Onyxia's Warblade] #12 (+3 STR, +2 CON, +5 max HP)"
// That line is the record of what's held and of the bonus actually applied
// (a score already at 20 takes +2 max HP per point instead), so putting the
// trophy away takes back exactly that. The sheet is the source of truth: a
// !loadchar or a new character brings its own hands with it. Max HP from a
// held trophy survives level changes like any gear's (gearHpBonus).

import type { Ability, Character } from "./types.ts";
import { sqlite } from "./sqlite.ts";
import { getCharacter, saveCharacter } from "./db.ts";
import { applyGear, effectText, type GearEffect } from "./gear.ts";
import { healthFirst, mentionAfterHealth, modifier, statHealth } from "./utils.ts";
import { withBaseScores } from "./gear_boost.ts";
import { sendChatMessage, sendChatMessages } from "./twitch.ts";
import { type Quality, QUALITY_ICON, type WowDrop } from "./wow_loot.ts";

/** Trophies kept per hero; past this the oldest of the lowest quality (not held) goes. */
export const MAX_TROPHIES = 50;

const RANK: Quality[] = ["Poor", "Common", "Uncommon", "Rare", "Epic", "Legendary"];
const ABILITIES: Ability[] = ["STR", "DEX", "CON", "INT", "WIS", "CHA"];

export type Hand = "main" | "off";
export type Trophy = {
  id: number;
  item: string;
  quality: Quality;
  /** Ability points and max HP it gives while held; null for trade goods. */
  stats: GearEffect | null;
  twoHand: boolean;
  createdAt: number;
};

// ── Stats ────────────────────────────────────────────────────────────────

// Classic suffixes, WoW's stats in 5e terms: Strength STR, Agility DEX,
// Stamina CON, Intellect INT, Spirit WIS.
const SUFFIX_STATS: Record<string, [Ability, Ability]> = {
  bear: ["STR", "CON"], eagle: ["CON", "INT"], monkey: ["DEX", "CON"], tiger: ["STR", "DEX"], owl: ["INT", "WIS"],
  whale: ["CON", "WIS"], wolf: ["DEX", "WIS"], falcon: ["DEX", "INT"], gorilla: ["STR", "INT"], boar: ["STR", "WIS"],
};

// What a kind of item leans on (matched against the item's name).
const KIND_STAT: Array<[RegExp, Ability]> = [
  [/longsword|war axe|warblade|gauntlets|plate helm|breastplate|spaulders|girdle|sulfuras/i, "STR"],
  [/bow|leather belt|chain gloves|mail boots|studded cloak|thunderfury/i, "DEX"],
  [/staff|robe|mantle|atiesh/i, "INT"],
  [/signet|crown/i, "CHA"],
  [/talisman/i, "WIS"],
  [/bracers/i, "CON"],
];

const TWO_HAND = /battle staff|greatstaff|recurve bow|sulfuras|atiesh/i;

const LEGENDARY_STATS: Array<[RegExp, GearEffect]> = [
  [/sulfuras/i, { scores: { STR: 4, CON: 2 }, hp: 10 }],
  [/atiesh/i, { scores: { INT: 4, WIS: 2 }, hp: 10 }],
  [/thunderfury/i, { scores: { DEX: 3, STR: 2 }, hp: 10 }],
];

/** True for an item held in both hands. */
export function isTwoHand(item: string): boolean {
  return TWO_HAND.test(item);
}

/** What a dropped item gives while held. Null for trade goods and junk.
 * Pure, given `rng` (a boss item's second stat is rolled). */
export function trophyStats(quality: Quality, item: string, rng: () => number = Math.random): GearEffect | null {
  if (quality === "Poor" || quality === "Common") return null;
  const two = isTwoHand(item) ? 1 : 0;
  if (quality === "Legendary") {
    const fixed = LEGENDARY_STATS.find(([re]) => re.test(item))?.[1] ?? { scores: { STR: 3, DEX: 2 }, hp: 10 };
    return { scores: { ...fixed.scores }, hp: fixed.hp };
  }
  const main = KIND_STAT.find(([re]) => re.test(item))?.[1] ?? ABILITIES[Math.floor(rng() * ABILITIES.length)];
  if (quality === "Uncommon") {
    const suffix = item.match(/ of the (\w+)$/i)?.[1]?.toLowerCase();
    const pair = (suffix && SUFFIX_STATS[suffix]) || [main, main];
    const scores: Partial<Record<Ability, number>> = {};
    scores[pair[0]] = (scores[pair[0]] ?? 0) + 1 + two;
    scores[pair[1]] = (scores[pair[1]] ?? 0) + 1;
    return { scores };
  }
  const others = ABILITIES.filter((a) => a !== main);
  const second = others[Math.floor(rng() * others.length)];
  if (quality === "Rare") return { scores: { [main]: 2 + two, [second]: 1 } };
  return { scores: { [main]: 2 + two, [second]: 2 }, hp: 5 }; // Epic
}

/** "+3 STR, +2 CON, +5 max HP", or "trade goods". */
export function statsText(t: Pick<Trophy, "stats">): string {
  return t.stats ? effectText(t.stats) : "trade goods";
}

// ── Storage ──────────────────────────────────────────────────────────────

let ready: Promise<void> | null = null;
export function ensureWowTrophyTables(): Promise<void> {
  ready ??= (async () => {
    await sqlite.execute(
      `CREATE TABLE IF NOT EXISTS wow_trophies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        broadcaster_id TEXT NOT NULL, username TEXT NOT NULL,
        item TEXT NOT NULL, quality TEXT NOT NULL, stats TEXT,
        two_hand INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      )`,
    );
    await sqlite.execute("CREATE INDEX IF NOT EXISTS wow_trophies_owner ON wow_trophies (broadcaster_id, username)");
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

export async function purgeWowTrophyData(broadcasterId: string) {
  await ensureWowTrophyTables();
  await sqlite.execute("DELETE FROM wow_trophies WHERE broadcaster_id = ?", [broadcasterId]);
}

/** A reset character's trophies go with it. */
export async function deleteTrophies(broadcasterId: string, username: string) {
  await ensureWowTrophyTables();
  await sqlite.execute("DELETE FROM wow_trophies WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username]);
}

/** !transferchar: the trophies move with the character. */
export async function transferTrophies(broadcasterId: string, from: string, to: string) {
  await ensureWowTrophyTables();
  await sqlite.execute("UPDATE wow_trophies SET username = ? WHERE broadcaster_id = ? AND username = ?", [to, broadcasterId, from]);
}

const rowToTrophy = (r: any): Trophy => ({
  id: Number(r.id),
  item: String(r.item),
  quality: String(r.quality) as Quality,
  stats: r.stats ? JSON.parse(String(r.stats)) : null,
  twoHand: Number(r.two_hand) === 1,
  createdAt: Number(r.created_at),
});

/** A hero's trophies, best first, newest first within a quality. */
export async function listTrophies(broadcasterId: string, username: string): Promise<Trophy[]> {
  await ensureWowTrophyTables();
  const res = await sqlite.execute(
    "SELECT * FROM wow_trophies WHERE broadcaster_id = ? AND username = ? ORDER BY id DESC",
    [broadcasterId, username],
  );
  return res.rows.map(rowToTrophy).sort((a, b) => RANK.indexOf(b.quality) - RANK.indexOf(a.quality));
}

/** Keeps a drop as `user`'s trophy (gray junk is never kept). Returns its id,
 * or 0. Past MAX_TROPHIES, the oldest of the lowest quality not held goes. */
export async function keepTrophy(broadcasterId: string, user: string, d: WowDrop, rng: () => number = Math.random): Promise<number> {
  if (d.quality === "Poor") return 0;
  await ensureWowTrophyTables();
  const stats = trophyStats(d.quality, d.item, rng);
  const res = await sqlite.execute(
    "INSERT INTO wow_trophies (broadcaster_id, username, item, quality, stats, two_hand, created_at) VALUES (?,?,?,?,?,?,?) RETURNING id",
    [broadcasterId, user, d.item, d.quality, stats ? JSON.stringify(stats) : null, stats && isTwoHand(d.item) ? 1 : 0, Date.now()],
  );
  const id = Number(res.rows[0]?.id ?? 0);
  const all = await listTrophies(broadcasterId, user);
  if (all.length > MAX_TROPHIES) {
    const held = new Set(heldOn(await getCharacter(user, broadcasterId)).map((h) => h.id));
    const spare = all.filter((t) => !held.has(t.id) && t.id !== id);
    // listTrophies is best-first, newest-first: the last spares are the worst, oldest.
    for (const t of spare.slice(-(all.length - MAX_TROPHIES))) {
      await sqlite.execute("DELETE FROM wow_trophies WHERE id = ?", [t.id]);
    }
  }
  return id;
}

// ── Hands (the sheet lines) ──────────────────────────────────────────────

const HAND_LABEL = { main: "Main hand", off: "Off hand", both: "Both hands" } as const;
const LINE = /^(Main hand|Off hand|Both hands): \[(.+)\] #(\d+)(?: \((.*)\))?$/;

export type Held = { line: string; hands: Hand[]; item: string; id: number; applied: GearEffect };

/** "+3 STR, +5 max HP" → the effect (as effectText writes it). */
export function parseEffect(text: string): GearEffect {
  const e: GearEffect = {};
  for (const m of String(text).matchAll(/\+(\d+) (STR|DEX|CON|INT|WIS|CHA|max HP|ft speed)/g)) {
    const n = Number(m[1]);
    if (m[2] === "max HP") e.hp = (e.hp ?? 0) + n;
    else if (m[2] === "ft speed") e.speed = (e.speed ?? 0) + n;
    else (e.scores ??= {})[m[2] as Ability] = n;
  }
  return e;
}

/** What the sheet says the hero holds. */
export function heldOn(c: Pick<Character, "items"> | null | undefined): Held[] {
  const out: Held[] = [];
  for (const line of c?.items ?? []) {
    const m = String(line).match(LINE);
    if (!m) continue;
    const hands: Hand[] = m[1] === "Main hand" ? ["main"] : m[1] === "Off hand" ? ["off"] : ["main", "off"];
    out.push({ line, hands, item: m[2], id: Number(m[3]), applied: parseEffect(m[4] ?? "") });
  }
  return out;
}

/** Takes a held trophy off the sheet (mutates `c`), taking back exactly the
 * bonus its line records. Caller saves. */
export function removeHeld(c: Character, h: Held) {
  withBaseScores(c, () => removeHeldFromBase(c, h));
}

function removeHeldFromBase(c: Character, h: Held) {
  const oldConMod = modifier(c.scores.CON);
  for (const a of ABILITIES) {
    const n = h.applied.scores?.[a] ?? 0;
    if (n) c.scores[a] = Math.max(1, c.scores[a] - n);
  }
  const conHp = (modifier(c.scores.CON) - oldConMod) * Math.max(1, c.level);
  const lost = (h.applied.hp ?? 0) - conHp;
  if (lost) {
    const alive = c.hpCurrent > 0;
    c.hpMax = Math.max(1, c.hpMax - lost);
    c.hpCurrent = Math.min(c.hpMax, Math.max(alive ? 1 : 0, c.hpCurrent - lost));
  }
  if (h.applied.speed) c.speed = Math.max(0, c.speed - h.applied.speed);
  const i = c.items.indexOf(h.line);
  if (i >= 0) c.items = [...c.items.slice(0, i), ...c.items.slice(i + 1)];
}

/** Puts a trophy in `hand` (both hands for a two-hander), putting away
 * whatever was there. Mutates `c`; caller saves. Returns what was put away
 * and the "STR 15→18" changes. */
export function holdTrophy(c: Character, t: Trophy, hand: Hand): { putAway: Held[]; changes: string } {
  const hands: Hand[] = t.twoHand ? ["main", "off"] : [hand];
  const putAway: Held[] = [];
  for (const h of heldOn(c)) {
    if (h.id === t.id || h.hands.some((x) => hands.includes(x))) {
      removeHeld(c, h);
      if (h.id !== t.id) putAway.push(h);
    }
  }
  const label = t.twoHand ? HAND_LABEL.both : HAND_LABEL[hand];
  const { changes } = applyGear(c, { name: `${label}: [${t.item}] #${t.id}`, desc: t.item, price: "", effect: t.stats ?? {} });
  return { putAway, changes };
}

// ── Chat ─────────────────────────────────────────────────────────────────

/** "🟣 [Onyxia's Warblade]" */
const label = (t: Pick<Trophy, "quality" | "item">) => `${QUALITY_ICON[t.quality]} [${t.item}]`;

const handName = (h: Pick<Held, "hands">) => (h.hands.length === 2 ? "both hands" : h.hands[0] === "main" ? "main hand" : "off hand");

/** " ✋ main hand" when `t` is held, else "". */
const handTag = (t: Trophy, held: Held[]) => {
  const h = held.find((x) => x.id === t.id);
  return h ? ` ✋ ${handName(h)}` : "";
};

/** A trophy by its #id, its place in !trophies, or (part of) its name. */
export function findTrophy(all: Trophy[], arg: string): Trophy | null {
  const a = arg.trim().replace(/^#/, "").replace(/^\[|\]$/g, "").toLowerCase();
  if (!a) return null;
  if (/^\d+$/.test(a)) {
    const n = Number(a);
    return all.find((t) => t.id === n) ?? null;
  }
  return all.find((t) => t.item.toLowerCase() === a) ??
    all.find((t) => t.stats && t.item.toLowerCase().includes(a)) ??
    all.find((t) => t.item.toLowerCase().includes(a)) ?? null;
}

const parseHand = (w: string | undefined): Hand | null =>
  !w ? null : /^(main|mh|right|r|1|mainhand)$/i.test(w) ? "main" : /^(off|oh|left|l|2|offhand)$/i.test(w) ? "off" : null;

/** !trophies, !trophy, !equip, !unequip. True when handled. */
export async function handleWowTrophyCommand(
  chatMessage: string,
  username: string,
  display: string,
  broadcasterId: string,
  baseUrl = "",
): Promise<boolean> {
  const m = chatMessage.trim().match(/^!(trophies|trophy|equip|unequip)(?:\s+(.*))?$/i);
  if (!m) return false;
  const word = m[1].toLowerCase();
  let arg = (m[2] ?? "").trim();
  const say = (t: string) => sendChatMessage(`@${display} ${t}`, broadcasterId);

  if (word === "trophies") {
    const other = arg.match(/^@?([A-Za-z0-9_]{1,25})$/)?.[1]?.toLowerCase();
    const who = other ?? username;
    const c = await getCharacter(who, broadcasterId);
    const all = await listTrophies(broadcasterId, who);
    const whose = who === username ? "you have" : `${who} has`;
    if (!all.length) {
      await say(c?.wow
        ? `${whose} no trophies yet — a WoW hero's kills in !dndduel, !hunt, raids and autohunts drop them.`
        : `${whose} no trophies — only WoW heroes (!wowchar) get item drops.`);
      return true;
    }
    const held = heldOn(c);
    const page = `${baseUrl}/?user=${encodeURIComponent(who)}&channel=${encodeURIComponent(broadcasterId)}`;
    const list = all.map((t) => `#${t.id} ${label(t)}${t.twoHand ? " (2H)" : ""} ${statsText(t)}${handTag(t, held)}`).join(" · ");
    const hands = held.length
      ? `Holding: ${held.map((h) => `[${h.item}] (${handName(h)})`).join(", ")}.`
      : "Hands empty.";
    const tip = who === username ? " !equip <#> [main|off] to hold one, !trophy <#> for details." : "";
    await sendChatMessages(`@${display} 🏆 ${whose} ${all.length} troph${all.length === 1 ? "y" : "ies"}: ${list}. ${hands}${tip} ${page}`, broadcasterId, { ai: false });
    return true;
  }

  const c = await getCharacter(username, broadcasterId);
  if (!c) {
    await say("you need a character first — !wowchar makes a WoW hero whose kills drop trophies.");
    return true;
  }
  const all = await listTrophies(broadcasterId, username);

  if (word === "trophy") {
    if (!arg) return say("which one? !trophy <#> — !trophies lists them.").then(() => true);
    const t = findTrophy(all, arg);
    if (!t) return say(`you have no trophy matching "${arg}" — !trophies lists them.`).then(() => true);
    const h = heldOn(c).find((x) => x.id === t.id);
    const how = !t.stats
      ? "Trade goods: a trophy to keep, not to hold."
      : `${t.twoHand ? "Two-handed: takes both hands." : "One-handed: main or off hand."} While held: ${statsText(t)}.`;
    const when = new Date(t.createdAt).toISOString().slice(0, 10);
    await say(`🏆 #${t.id} ${label(t)} — ${t.quality}. ${how}${h ? ` Held: ${handName(h)}.` : ""} Dropped ${when}.`);
    return true;
  }

  if (word === "unequip") {
    const held = heldOn(c);
    if (!held.length) return say("your hands are already empty.").then(() => true);
    const hand = parseHand(arg.split(/\s+/)[0]);
    let off = held;
    if (hand) off = held.filter((h) => h.hands.includes(hand));
    else if (arg && !/^(all|both)$/i.test(arg)) {
      const t = findTrophy(all, arg);
      off = held.filter((h) => (t ? h.id === t.id : h.item.toLowerCase().includes(arg.toLowerCase())));
    }
    if (!off.length) return say(`nothing to put away there. Holding: ${held.map((h) => `[${h.item}]`).join(", ")}.`).then(() => true);
    for (const h of off) removeHeld(c, h);
    await saveCharacter(c, broadcasterId);
    await sendChatMessage(mentionAfterHealth(healthFirst(statHealth(c), `you put away ${off.map((h) => `[${h.item}]`).join(" and ")}.`), display), broadcasterId);
    return true;
  }

  // !equip <#|name> [main|off]
  if (!arg) return say("which one? !equip <#> [main|off] — !trophies lists them.").then(() => true);
  const words = arg.split(/\s+/);
  let hand = parseHand(words[words.length - 1]);
  if (hand && words.length > 1) arg = words.slice(0, -1).join(" ");
  else hand = null;
  const t = findTrophy(all, arg);
  if (!t) return say(`you have no trophy matching "${arg}" — !trophies lists them.`).then(() => true);
  if (!t.stats) return say(`${label(t)} is trade goods — a trophy to keep, not to hold.`).then(() => true);
  const held = heldOn(c);
  if (!hand) {
    // Already held in one hand: stays there. Otherwise the first free hand, else the main hand.
    const busy = new Set(held.filter((h) => h.id !== t.id).flatMap((h) => h.hands));
    hand = held.find((h) => h.id === t.id && h.hands.length === 1)?.hands[0] ??
      (!busy.has("main") ? "main" : !busy.has("off") ? "off" : "main");
  }
  const { putAway, changes } = holdTrophy(c, t, hand);
  await saveCharacter(c, broadcasterId);
  const where = t.twoHand ? "both hands" : `your ${hand} hand`;
  const swapped = putAway.length ? ` (put away ${putAway.map((h) => `[${h.item}]`).join(" and ")})` : "";
  await say(`✋ ${label(t)} in ${where}${swapped}: ${statsText(t)}.${changes ? ` ${changes}.` : ""}`);
  return true;
}
