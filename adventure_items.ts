// Adventure gear for !adventure (adventure.ts): the items, the shop's
// rotating stock, loot drops, and the pure rules for a hero's kit — what's
// equipped (the best item in each slot, chosen automatically), what a full
// pack leaves behind, and what bonus the kit gives a check.
//
// Adventure gear only counts on adventures. It is kept apart from the
// peddler's gear (gear.ts), which is written into the character sheet and so
// counts in every fight; this keeps the adventure's own loot loop from
// spilling into duels, hunts and raids.
//
// Items are stored by id (adventure_db.ts), so names here can be reworded,
// but an id must never change or be reused.

import type { Ability } from "./types.ts";
import type { CheckAbility } from "./adventure_data.ts";
import { COPPER_PER_GOLD } from "./coins.ts";

/** Outside adventures a +1 becomes +2 to the ability score (the same +1 to
 * rolls), capped here. */
export const BOOSTED_SCORE_CAP = 24;
const ABILITIES: Ability[] = ["STR", "DEX", "CON", "INT", "WIS", "CHA"];

/** The score bonus worn gear gives a character everywhere (gear_boost.ts):
 * +2 per point to its ability, an attack (ATK) bonus to the stat the hero
 * attacks with, an all-checks bonus to every ability; never past
 * BOOSTED_SCORE_CAP. Hearts only count on adventures. */
export function scoreBoost(equipped: Item[], base: Record<Ability, number>, attackWith: Ability): Partial<Record<Ability, number>> {
  const want: Partial<Record<Ability, number>> = {};
  const add = (a: Ability, n: number) => (want[a] = (want[a] ?? 0) + 2 * n);
  for (const i of equipped) {
    for (const [k, n] of Object.entries(i.bonus)) {
      if (!n) continue;
      if (k === "ALL") ABILITIES.forEach((a) => add(a, n));
      else if (k === "ATK") add(attackWith, n);
      else add(k as Ability, n);
    }
  }
  const out: Partial<Record<Ability, number>> = {};
  for (const a of ABILITIES) {
    const n = Math.max(0, Math.min(want[a] ?? 0, BOOSTED_SCORE_CAP - Number(base[a] ?? 10)));
    if (n) out[a] = n;
  }
  return out;
}

export type Slot = "weapon" | "armor" | "trinket";
export type Rarity = "common" | "uncommon" | "rare" | "legendary";
/** A bonus to one kind of check, or to every check ("ALL"). */
export type BonusKey = CheckAbility | "ALL";

export interface Item {
  id: string;
  name: string;
  slot: Slot;
  rarity: Rarity;
  bonus: Partial<Record<BonusKey, number>>;
  /** Extra hearts at the start of an adventure. */
  hearts?: number;
}

export const SLOTS: Slot[] = ["weapon", "armor", "trinket"];
export const SLOT_ICON: Record<Slot, string> = { weapon: "⚔️", armor: "🛡️", trinket: "💍" };
export const RARITY_ICON: Record<Rarity, string> = { common: "⚪", uncommon: "🟢", rare: "🔵", legendary: "🟠" };
/** Shop price in copper (legendaries are never sold, only found). */
export const PRICE: Record<Rarity, number> = { common: 25, uncommon: COPPER_PER_GOLD, rare: 3 * COPPER_PER_GOLD, legendary: 10 * COPPER_PER_GOLD };
/** Selling back pays this share of the price. */
export const SELL_SHARE = 0.5;
/** Items a hero can carry, equipped ones included. */
export const PACK_SIZE = 8;

export const ITEMS: Item[] = [
  // common
  { id: "rusty_sword", name: "Rusty Shortsword", slot: "weapon", rarity: "common", bonus: { ATK: 1 } },
  { id: "oak_cudgel", name: "Oak Cudgel", slot: "weapon", rarity: "common", bonus: { ATK: 1 } },
  { id: "padded_jerkin", name: "Padded Jerkin", slot: "armor", rarity: "common", bonus: { CON: 1 } },
  { id: "soft_boots", name: "Soft Leather Boots", slot: "armor", rarity: "common", bonus: { DEX: 1 } },
  { id: "lucky_coin", name: "Lucky Copper Coin", slot: "trinket", rarity: "common", bonus: { CHA: 1 } },
  { id: "candle_stub", name: "Candle Stub", slot: "trinket", rarity: "common", bonus: { INT: 1 } },
  { id: "sage_sprig", name: "Sprig of Sage", slot: "trinket", rarity: "common", bonus: { WIS: 1 } },
  { id: "rope_gloves", name: "Rope Gloves", slot: "trinket", rarity: "common", bonus: { STR: 1 } },
  // uncommon
  { id: "elven_bow", name: "Elven Longbow", slot: "weapon", rarity: "uncommon", bonus: { ATK: 1, DEX: 1 } },
  { id: "dwarf_hammer", name: "Dwarven Warhammer", slot: "weapon", rarity: "uncommon", bonus: { ATK: 2 } },
  { id: "studded_leather", name: "Studded Leather", slot: "armor", rarity: "uncommon", bonus: { DEX: 1, CON: 1 } },
  { id: "chain_shirt", name: "Chain Shirt", slot: "armor", rarity: "uncommon", bonus: { CON: 2 } },
  { id: "silver_pin", name: "Silver-Tongue Pin", slot: "trinket", rarity: "uncommon", bonus: { CHA: 2 } },
  { id: "spectacles", name: "Scholar's Spectacles", slot: "trinket", rarity: "uncommon", bonus: { INT: 2 } },
  { id: "owl_charm", name: "Owl Feather Charm", slot: "trinket", rarity: "uncommon", bonus: { WIS: 2 } },
  { id: "ogre_belt", name: "Ogre-Hide Belt", slot: "trinket", rarity: "uncommon", bonus: { STR: 2 } },
  // rare
  { id: "flametongue", name: "Flametongue", slot: "weapon", rarity: "rare", bonus: { ATK: 3 } },
  { id: "sage_staff", name: "Staff of the Sage", slot: "weapon", rarity: "rare", bonus: { ATK: 2, INT: 1 } },
  { id: "mithral_shirt", name: "Mithral Shirt", slot: "armor", rarity: "rare", bonus: { DEX: 2, CON: 1 } },
  { id: "troll_cloak", name: "Troll-Hide Cloak", slot: "armor", rarity: "rare", bonus: { CON: 1 }, hearts: 1 },
  { id: "fortune_amulet", name: "Amulet of Fortune", slot: "trinket", rarity: "rare", bonus: { ALL: 1 } },
  { id: "wit_ring", name: "Ring of Quick Wit", slot: "trinket", rarity: "rare", bonus: { INT: 2, CHA: 1 } },
  // legendary (found only)
  { id: "dawnbreaker", name: "Dawnbreaker", slot: "weapon", rarity: "legendary", bonus: { ATK: 3, CHA: 1 } },
  { id: "dragonscale", name: "Dragonscale Mail", slot: "armor", rarity: "legendary", bonus: { CON: 2, DEX: 1 }, hearts: 1 },
  { id: "phoenix_feather", name: "Phoenix Feather", slot: "trinket", rarity: "legendary", bonus: { ALL: 1 }, hearts: 1 },
];

const BY_ID = new Map(ITEMS.map((i) => [i.id, i]));
export const itemById = (id: string): Item | undefined => BY_ID.get(id);

/** "+2 ATK +1 DEX +1❤️" */
export function bonusText(i: Item): string {
  const parts = Object.entries(i.bonus).map(([k, v]) => `+${v} ${k === "ALL" ? "all" : k}`);
  if (i.hearts) parts.push(`+${i.hearts}❤️`);
  return parts.join(" ");
}

/** "🟢 Chain Shirt (+2 CON)" */
export const itemText = (i: Item) => `${RARITY_ICON[i.rarity]} ${i.name} (${bonusText(i)})`;

/** How good an item is, for auto-equipping and for what a full pack drops:
 * its bonuses (an all-checks bonus counts triple) and hearts. */
export function itemValue(i: Item): number {
  const b = Object.entries(i.bonus).reduce((sum, [k, v]) => sum + (k === "ALL" ? 3 : 1) * (v ?? 0), 0);
  return b + 3 * (i.hearts ?? 0);
}

export const sellPrice = (i: Item) => Math.max(1, Math.floor(PRICE[i.rarity] * SELL_SHARE));

/** One carried item: `key` is its row in the pack (adventure_db.ts). */
export interface Carried {
  key: number;
  item: Item;
  equipped: boolean;
}

/** Better first; on a tie the item carried longer (lower key) wins. */
const better = (a: Carried, b: Carried) => itemValue(b.item) - itemValue(a.item) || a.key - b.key;

/** What the player chose to wear (!adventure wear / remove): an item's key per
 * slot, 0 for deliberately nothing. A slot without a choice wears the best item. */
export type Picks = Partial<Record<Slot, number>>;

/** The keys to equip: the player's choice in each slot (while they still carry
 * it), otherwise the best item. */
export function bestKit(pack: Carried[], picks: Picks = {}): Set<number> {
  const out = new Set<number>();
  for (const slot of SLOTS) {
    if (picks[slot] === 0) continue;
    if (pack.some((c) => c.key === picks[slot] && c.item.slot === slot)) {
      out.add(picks[slot]!);
      continue;
    }
    const best = pack.filter((c) => c.item.slot === slot).sort(better)[0];
    if (best) out.add(best.key);
  }
  return out;
}

/** The bonus equipped gear gives a check made with `ability` (as the scene
 * names it — "ATK" for an attack, then also the stat the hero attacks with). */
export function kitBonus(equipped: Item[], ability: CheckAbility, real: Ability): number {
  let n = 0;
  for (const i of equipped) {
    n += i.bonus.ALL ?? 0;
    n += i.bonus[ability] ?? 0;
    if (ability === "ATK") n += i.bonus[real] ?? 0;
  }
  return n;
}

export const kitHearts = (equipped: Item[]) => equipped.reduce((n, i) => n + (i.hearts ?? 0), 0);

/** What a full pack leaves behind when `incoming` is picked up: the worst
 * item not worn (after re-equipping with the new one counted), or the new one
 * itself if it's the worst. Null while there's room. */
export function packOverflow(pack: Carried[], incoming: Carried, picks: Picks = {}): Carried | null {
  if (pack.length < PACK_SIZE) return null;
  const all = [...pack, incoming];
  const kit = bestKit(all, picks);
  return all.filter((c) => !kit.has(c.key)).sort(better).at(-1) ?? null;
}

type Rng = () => number;
const WEIGHTS: Record<"normal" | "big", Array<[Rarity, number]>> = {
  normal: [["common", 60], ["uncommon", 30], ["rare", 9], ["legendary", 1]],
  big: [["uncommon", 50], ["rare", 40], ["legendary", 10]],
};
/** Chance a passed check (not a nat 20 or the finale) turns up an item. */
export const DROP_CHANCE = 0.3;

/** A random item: `big` (a nat 20 or beating the finale) skews it rarer. */
export function rollItem(big: boolean, rng: Rng = Math.random): Item {
  const table = WEIGHTS[big ? "big" : "normal"];
  let r = rng() * table.reduce((s, [, w]) => s + w, 0);
  let rarity: Rarity = table[0][0];
  for (const [k, w] of table) {
    if ((r -= w) < 0) {
      rarity = k;
      break;
    }
  }
  const pool = ITEMS.filter((i) => i.rarity === rarity);
  return pool[Math.floor(rng() * pool.length)];
}

/** What a passed check drops, if anything. */
export function chapterDrop(success: boolean, big: boolean, rng: Rng = Math.random): Item | null {
  if (!success) return null;
  if (!big && rng() >= DROP_CHANCE) return null;
  return rollItem(big, rng);
}

// ── Shop ──

export const SHOP_SLOTS = 5;
export const SHOP_REFRESH_MS = 30 * 60_000;

/** A small string hash (FNV-1a) — the shop's stock is a pure function of the
 * channel and the time window, so it needs no table. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** The shop's wares for a channel right now: SHOP_SLOTS different
 * non-legendary items, cheapest first, the same for everyone until it
 * restocks. */
export function shopStock(broadcasterId: string, now = Date.now()): { items: Item[]; restockInMs: number } {
  const window = Math.floor(now / SHOP_REFRESH_MS);
  const pool = ITEMS.filter((i) => i.rarity !== "legendary");
  // At least one weapon, armor and trinket, then any.
  const picked: Item[] = [];
  let seed = hash(`${broadcasterId}:${window}`);
  const next = () => (seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) >>> 0, seed);
  for (const slot of SLOTS) {
    const options = pool.filter((i) => i.slot === slot && !picked.includes(i));
    picked.push(options[next() % options.length]);
  }
  while (picked.length < SHOP_SLOTS) {
    const options = pool.filter((i) => !picked.includes(i));
    picked.push(options[next() % options.length]);
  }
  const rank: Record<Rarity, number> = { common: 0, uncommon: 1, rare: 2, legendary: 3 };
  picked.sort((a, b) => rank[a.rarity] - rank[b.rarity] || a.name.localeCompare(b.name));
  return { items: picked, restockInMs: (window + 1) * SHOP_REFRESH_MS - now };
}

/** An item by list number (1-based) or by (part of) its name. */
export function findItem<T>(list: T[], query: string, nameOf: (t: T) => string): T | undefined {
  const q = query.trim().toLowerCase();
  if (/^\d+$/.test(q)) return list[Number(q) - 1];
  if (!q) return undefined;
  return list.find((t) => nameOf(t).toLowerCase() === q) ?? list.find((t) => nameOf(t).toLowerCase().includes(q));
}
