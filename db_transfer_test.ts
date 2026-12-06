// Tests for !transferchar (db_transfer.ts) against a throwaway database.
// deno test --allow-env --allow-read --allow-write --allow-ffi db_transfer_test.ts

import { assertEquals } from "jsr:@std/assert@1";

Deno.env.set("DB_PATH", await Deno.makeTempFile({ suffix: ".sqlite" }));
const { sqlite } = await import("./sqlite.ts");
const { transferCharacter } = await import("./db_transfer.ts");

const B = "chan1";
await sqlite.batch([
  "CREATE TABLE characters (broadcaster_id TEXT, username TEXT, level INTEGER, PRIMARY KEY (broadcaster_id, username))",
  "CREATE TABLE character_backups (broadcaster_id TEXT, username TEXT, level INTEGER, PRIMARY KEY (broadcaster_id, username))",
  "CREATE TABLE channel_characters (broadcaster_id TEXT, username TEXT, PRIMARY KEY (broadcaster_id, username))",
  "CREATE TABLE wild_shapes (broadcaster_id TEXT, username TEXT, form TEXT, PRIMARY KEY (broadcaster_id, username))",
  "CREATE TABLE hoard_players (broadcaster_id TEXT, username TEXT, potions TEXT, PRIMARY KEY (broadcaster_id, username))",
  "CREATE TABLE map_tokens (broadcaster_id TEXT, map_name TEXT, username TEXT, display_name TEXT, x INTEGER, y INTEGER, PRIMARY KEY (broadcaster_id, map_name, username))",
  "CREATE TABLE party_members (broadcaster_id TEXT, party_name TEXT, username TEXT, PRIMARY KEY (broadcaster_id, party_name, username))",
  "CREATE TABLE parties (broadcaster_id TEXT, party_name TEXT, owner TEXT, PRIMARY KEY (broadcaster_id, party_name))",
  "CREATE TABLE creation_sessions (broadcaster_id TEXT, username TEXT, PRIMARY KEY (broadcaster_id, username))",
  `INSERT INTO characters VALUES ('${B}','oldname',7), ('other','oldname',2), ('${B}','taken',1)`,
  `INSERT INTO character_backups VALUES ('${B}','oldname',6)`,
  `INSERT INTO channel_characters VALUES ('${B}','oldname')`,
  `INSERT INTO hoard_players VALUES ('${B}','oldname','{"heal":2}'), ('${B}','newname','{}')`,
  `INSERT INTO map_tokens VALUES ('${B}','cave','oldname','oldname',1,1), ('${B}','arena','oldname','oldname',2,2), ('${B}','arena','newname','newname',3,3)`,
  `INSERT INTO party_members VALUES ('${B}','wolves','oldname')`,
  `INSERT INTO parties VALUES ('${B}','wolves','oldname')`,
]);

const rows = async (sql: string) => (await sqlite.execute(sql)).rows.map((r: any) => Object.values(r).join("|"));

Deno.test("refuses when there's nothing to move or the new name is taken", async () => {
  assertEquals(await transferCharacter("nobody", "newname", B), "no_character");
  assertEquals(await transferCharacter("oldname", "taken", B), "taken");
});

Deno.test("moves the character and what hangs off it, in this channel only", async () => {
  assertEquals(await transferCharacter("oldname", "newname", B), "ok");
  assertEquals(await rows("SELECT broadcaster_id, username, level FROM characters ORDER BY 1, 2"), ["chan1|newname|7", "chan1|taken|1", "other|oldname|2"]);
  assertEquals(await rows("SELECT username, level FROM character_backups"), ["newname|6"]);
  assertEquals(await rows("SELECT username FROM channel_characters"), ["newname"]);
  assertEquals(await rows("SELECT username, potions FROM hoard_players"), ['newname|{"heal":2}']);
  assertEquals(await rows("SELECT map_name, username, display_name, x FROM map_tokens ORDER BY 1"), ["arena|newname|newname|3", "cave|newname|newname|1"]);
  assertEquals(await rows("SELECT username FROM party_members"), ["newname"]);
  assertEquals(await rows("SELECT owner FROM parties"), ["newname"]);
});
