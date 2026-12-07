// Tests for WoW trophies (wow_trophies.ts): stats by quality and suffix,
// drops kept as trophies, holding them in one or both hands, and putting them
// away again taking back exactly what was given — against a throwaway
// database with Twitch stubbed out.
// deno test -A wow_trophies_test.ts

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");
for (const k of ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET", "TWITCH_BOT_ID"]) Deno.env.set(k, "test");

const sent: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/helix/chat/messages")) {
    sent.push(JSON.parse(String(init?.body ?? "{}")).message ?? "");
    return Response.json({ data: [{ message_id: "m", is_sent: true }] });
  }
  if (url.includes("oauth2/token")) return Response.json({ access_token: "t", expires_in: 3600, token_type: "bearer" });
  return Response.json({ data: [] });
}) as typeof fetch;

const T = await import("./wow_trophies.ts");
const { wowLootNote } = await import("./wow_loot.ts");
const { ensureTables } = await import("./db_schema.ts");
const { getCharacter, saveCharacter, resetCharacter } = await import("./db.ts");
const { buildWowCharacter } = await import("./wow_chars.ts");
const { transferCharacter } = await import("./db_transfer.ts");
const { renderCharacterPage } = await import("./pages.ts");
await ensureTables();
await (await import("./wildshape.ts")).ensureWildShapeTables();
await (await import("./hoard_db.ts")).ensureHoardTables();

const CH = "5001";
const say = async (user: string, msg: string) => {
  sent.length = 0;
  const handled = await T.handleWowTrophyCommand(msg, user, user, CH, "https://gs.test");
  return { handled, reply: sent.join(" | ") };
};
const hero = async (name: string) => {
  const c = buildWowCharacter(name, { faction: "Horde", race: "Orc", cls: "Warrior" }, [15, 14, 13, 12, 10, 8]);
  await saveCharacter(c, CH);
  return (await getCharacter(name, CH))!;
};
const drop = (quality: any, item: string) => ({ quality, item, vendorCopper: 0 });

Deno.test("stats: suffixes, boss kinds, legendaries, two-handers", () => {
  assertEquals(T.trophyStats("Common", "Linen Cloth"), null);
  assertEquals(T.trophyStats("Poor", "Broken Fang"), null);
  assertEquals(T.trophyStats("Uncommon", "Chain Gloves of the Bear"), { scores: { STR: 1, CON: 1 } });
  assertEquals(T.trophyStats("Uncommon", "Leather Belt of the Owl"), { scores: { INT: 1, WIS: 1 } });
  // A two-hander gets +1 on its main stat.
  assertEquals(T.trophyStats("Uncommon", "Battle Staff of the Owl"), { scores: { INT: 2, WIS: 1 } });
  assert(T.isTwoHand("Battle Staff of the Owl"));
  assert(!T.isTwoHand("Longsword of the Tiger"));
  const rare = T.trophyStats("Rare", "Hogger's Longsword", () => 0)!;
  assertEquals(rare, { scores: { STR: 2, DEX: 1 } });
  const epic = T.trophyStats("Epic", "Onyxia's Greatstaff", () => 0)!;
  assertEquals(epic, { scores: { INT: 3, STR: 2 }, hp: 5 });
  assertEquals(T.trophyStats("Legendary", "Sulfuras, Hand of Ragnaros"), { scores: { STR: 4, CON: 2 }, hp: 10 });
  assert(T.isTwoHand("Sulfuras, Hand of Ragnaros"));
  assert(!T.isTwoHand("Thunderfury, Blessed Blade of the Windseeker"));
  assertEquals(T.parseEffect("+3 STR, +2 CON, +5 max HP"), { scores: { STR: 3, CON: 2 }, hp: 5 });
});

Deno.test("drops are kept as trophies; gray junk is not", async () => {
  await hero("garrosh");
  assertEquals(await T.keepTrophy(CH, "garrosh", drop("Poor", "Broken Fang")), 0);
  const id = await T.keepTrophy(CH, "garrosh", drop("Common", "Linen Cloth"));
  assert(id > 0);
  const note = await wowLootNote(CH, "garrosh", "Onyxia", "13");
  assertMatch(note, /^ 🎁 Loot: (🔵|🟣|🟠) \[[^\]]+\]( — LEGENDARY!| \(\w+\)) #\d+ \(!equip \d+ to hold it\)\.$/);
  const all = await T.listTrophies(CH, "garrosh");
  assertEquals(all.length, 2);
  assert(["Rare", "Epic", "Legendary"].includes(all[0].quality), "best first");
  const r = await say("garrosh", "!trophies");
  assertMatch(r.reply, /🏆 you have 2 trophies: #\d+ .*Linen Cloth\] trade goods.*Hands empty/);
  assertMatch(r.reply, /https:\/\/gs\.test\/\?user=garrosh&channel=5001/);
  const other = await say("someone", "!trophies @garrosh");
  assertMatch(other.reply, /garrosh has 2 trophies/);
  const cloth = await say("garrosh", `!equip ${id}`);
  assertMatch(cloth.reply, /trade goods — a trophy to keep, not to hold/);
});

Deno.test("two hands: main, off, a two-hander takes both, and putting away gives back", async () => {
  const before = await hero("thrall");
  const bear = await T.keepTrophy(CH, "thrall", drop("Uncommon", "Chain Gloves of the Bear"));
  const owl = await T.keepTrophy(CH, "thrall", drop("Uncommon", "Leather Belt of the Owl"));
  const staff = await T.keepTrophy(CH, "thrall", drop("Legendary", "Atiesh, Greatstaff of the Guardian"));

  let r = await say("thrall", `!equip ${bear}`);
  assertMatch(r.reply, /Chain Gloves of the Bear\] in your main hand: \+1 STR, \+1 CON/);
  r = await say("thrall", "!equip owl");
  assertMatch(r.reply, /Leather Belt of the Owl\] in your off hand/);
  let c = (await getCharacter("thrall", CH))!;
  assertEquals(c.scores.STR, before.scores.STR + 1);
  assertEquals(c.scores.INT, before.scores.INT + 1);
  assertEquals(T.heldOn(c).map((h) => h.hands.join("+")).sort(), ["main", "off"]);

  // The two-hander puts both away.
  r = await say("thrall", `!equip ${staff}`);
  assertMatch(r.reply, /in both hands \(put away \[.+\] and \[.+\]\): \+4 INT, \+2 WIS, \+10 max HP/);
  c = (await getCharacter("thrall", CH))!;
  assertEquals(c.scores.STR, before.scores.STR);
  assertEquals(c.scores.INT, before.scores.INT + 4);
  assertEquals(c.hpMax, before.hpMax + 10);
  assertEquals(T.heldOn(c).length, 1);
  assertMatch(c.items.join("|"), /Both hands: \[Atiesh, Greatstaff of the Guardian\] #\d+ \(\+4 INT, \+2 WIS, \+10 max HP\)/);

  // A one-hander in the off hand takes the two-hander out of both.
  r = await say("thrall", `!equip ${owl} off`);
  assertMatch(r.reply, /off hand \(put away \[Atiesh/);

  r = await say("thrall", "!trophy atiesh");
  assertMatch(r.reply, /Legendary\. Two-handed: takes both hands\. While held: \+4 INT, \+2 WIS, \+10 max HP/);

  r = await say("thrall", "!unequip");
  assertMatch(r.reply, /you put away \[Leather Belt of the Owl\]/);
  c = (await getCharacter("thrall", CH))!;
  assertEquals(c.scores, before.scores);
  assertEquals(c.hpMax, before.hpMax);
  assertEquals(c.items, before.items);
  r = await say("thrall", "!unequip");
  assertMatch(r.reply, /already empty/);
});

Deno.test("a score at 20 takes HP instead, and the same comes back off", async () => {
  const c0 = await hero("grom");
  c0.scores.STR = 20;
  await saveCharacter(c0, CH);
  const id = await T.keepTrophy(CH, "grom", drop("Uncommon", "Longsword of the Bear"));
  await say("grom", `!equip ${id}`);
  let c = (await getCharacter("grom", CH))!;
  assertEquals(c.scores.STR, 20);
  assertMatch(c.items.join("|"), /Main hand: \[Longsword of the Bear\] #\d+ \(\+1 CON, \+2 max HP\)/);
  await say("grom", "!unequip main");
  c = (await getCharacter("grom", CH))!;
  assertEquals(c.scores, c0.scores);
  assertEquals(c.hpMax, c0.hpMax);
});

Deno.test("trophies follow the character: page, transfer, reset", async () => {
  await hero("rexxar");
  const id = await T.keepTrophy(CH, "rexxar", drop("Epic", "Onyxia's Signet"), () => 0);
  await say("rexxar", `!equip ${id}`);
  const c = (await getCharacter("rexxar", CH))!;
  const html = renderCharacterPage(c, await T.listTrophies(CH, "rexxar"));
  assertMatch(html, /<h2>Trophies<\/h2>/);
  assertMatch(html, /Onyxia&#39;s Signet|Onyxia's Signet/);
  assertMatch(html, /✋ Main hand/);
  assertEquals(await transferCharacter("rexxar", "rexxar2", CH), "ok");
  assertEquals((await T.listTrophies(CH, "rexxar")).length, 0);
  assertEquals((await T.listTrophies(CH, "rexxar2")).length, 1);
  await resetCharacter("rexxar2", CH);
  assertEquals((await T.listTrophies(CH, "rexxar2")).length, 0);
});

Deno.test("past the cap, the worst oldest spare trophy goes", async () => {
  await hero("vol");
  const first = await T.keepTrophy(CH, "vol", drop("Common", "Linen Cloth"));
  const epic = await T.keepTrophy(CH, "vol", drop("Epic", "Onyxia's Crown"));
  for (let i = 0; i < T.MAX_TROPHIES - 1; i++) await T.keepTrophy(CH, "vol", drop("Uncommon", "Mail Boots of the Wolf"));
  const all = await T.listTrophies(CH, "vol");
  assertEquals(all.length, T.MAX_TROPHIES);
  assert(!all.some((t) => t.id === first));
  assert(all.some((t) => t.id === epic));
});
