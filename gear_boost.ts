// Worn adventure gear (adventure_items.ts) counts everywhere: getCharacter
// (db.ts) adds its bonus to the loaded character's ability scores and records
// what it added in `gearBoost`. It is never saved: saveCharacter and
// backupCharacter write the base scores, and code that recalculates the sheet
// from its scores (HP on level-up, peddler gear, WoW trophies) does it on the
// base scores with withBaseScores. Everything else — duels, hunts, raids,
// !roll checks, !char — simply reads the boosted scores.

import type { Ability, Character } from "./types.ts";

/** A score without its gear bonus. */
export const baseScore = (c: Pick<Character, "scores"> & { gearBoost?: Character["gearBoost"] }, a: Ability) =>
  Number(c.scores?.[a] ?? 10) - Number(c.gearBoost?.[a] ?? 0);

/** All six scores without gear. */
export function baseScores(c: Pick<Character, "scores"> & { gearBoost?: Character["gearBoost"] }): Record<Ability, number> {
  const out = { ...c.scores };
  for (const [a, n] of Object.entries(c.gearBoost ?? {})) out[a as Ability] = Number(out[a as Ability] ?? 10) - Number(n ?? 0);
  return out;
}

/** A copy of the character without its gear bonus. */
export function withoutGear<T extends Pick<Character, "scores"> & { gearBoost?: Character["gearBoost"] }>(c: T): T {
  return { ...c, scores: baseScores(c), gearBoost: undefined };
}

/** Runs `fn` with `c`'s scores at their base values, then puts the gear bonus
 * back on whatever scores `fn` left (so changes it made to the base stick). */
export function withBaseScores<R>(c: Character, fn: () => R): R {
  const boost = c.gearBoost;
  if (!boost || !Object.keys(boost).length) return fn();
  c.scores = baseScores(c);
  c.gearBoost = undefined;
  try {
    return fn();
  } finally {
    for (const [a, n] of Object.entries(boost)) c.scores[a as Ability] = Number(c.scores[a as Ability] ?? 10) + Number(n ?? 0);
    c.gearBoost = boost;
  }
}
