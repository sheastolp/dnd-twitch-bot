// !transferchar: move a character to a renamed viewer's new username.

import { sqlite } from "./sqlite.ts";

/** Moves a character (and what hangs off it in this channel) from one
 * username to another — for a viewer who renamed their Twitch account.
 * Carries the character, its backup, its Wild Shape and Hunt & Hoard state,
 * its WoW trophies, its map tokens and its party memberships/leadership. Coin,
 * watch time and other per-viewer stats stay put. All in one transaction
 * (the trophies just after it). Returns
 * "no_character" when `from` has none here, "taken" when `to` already has
 * one (reset it first), or "ok". */
export async function transferCharacter(
  from: string,
  to: string,
  broadcasterId: string,
): Promise<"ok" | "no_character" | "taken"> {
  const has = async (username: string) =>
    (await sqlite.execute("SELECT 1 FROM characters WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username])).rows.length > 0;
  if (!(await has(from))) return "no_character";
  if (await has(to)) return "taken";
  const b = broadcasterId;
  // One-row-per-viewer tables: the old name's row replaces whatever the new
  // name had (a stray row from chatting without a character).
  const replaceRow = (table: string) => [
    {
      sql: `DELETE FROM ${table} WHERE broadcaster_id = ? AND username = ?
              AND EXISTS (SELECT 1 FROM ${table} WHERE broadcaster_id = ? AND username = ?)`,
      args: [b, to, b, from],
    },
    { sql: `UPDATE ${table} SET username = ? WHERE broadcaster_id = ? AND username = ?`, args: [to, b, from] },
  ];
  // Several-rows tables: move what doesn't collide, drop the old rest.
  const mergeRows = (table: string, extraSet = "", extraArgs: unknown[] = []) => [
    {
      sql: `UPDATE OR IGNORE ${table} SET username = ?${extraSet} WHERE broadcaster_id = ? AND username = ?`,
      args: [to, ...extraArgs, b, from],
    },
    { sql: `DELETE FROM ${table} WHERE broadcaster_id = ? AND username = ?`, args: [b, from] },
  ];
  await sqlite.batch([
    { sql: "UPDATE characters SET username = ? WHERE broadcaster_id = ? AND username = ?", args: [to, b, from] },
    ...replaceRow("character_backups"),
    ...replaceRow("channel_characters"),
    ...replaceRow("wild_shapes"),
    ...replaceRow("hoard_players"),
    ...mergeRows("map_tokens", ", display_name = ?", [to]),
    ...mergeRows("party_members"),
    { sql: "UPDATE parties SET owner = ? WHERE broadcaster_id = ? AND owner = ?", args: [to, b, from] },
    { sql: "DELETE FROM creation_sessions WHERE broadcaster_id = ? AND username = ?", args: [b, from] },
  ] as any);
  // A WoW hero's trophies (wow_trophies.ts) move too; the table may not exist yet.
  await sqlite.execute("UPDATE wow_trophies SET username = ? WHERE broadcaster_id = ? AND username = ?", [to, b, from]).catch(() => {});
  return "ok";
}
