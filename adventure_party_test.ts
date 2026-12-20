// Tests for !adventure's menu, parties, monsters on the road and the mod
// settings (adventure.ts).
// deno test -A adventure_party_test.ts

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");
Deno.env.set("ADVENTURE_STORY_GAP_MS", "0");
Deno.env.set("TWITCH_CLIENT_ID", "x");
Deno.env.set("TWITCH_CLIENT_SECRET", "x");
Deno.env.set("TWITCH_BOT_ID", "999");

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

const A = await import("./adventure.ts");
const { SCENES } = await import("./adventure_data.ts");
const { ensureTables } = await import("./db_schema.ts");
const { saveCharacter, getCharacter } = await import("./db.ts");
const { generateCharacter } = await import("./characters.ts");
const { sqlite } = await import("./sqlite.ts");
const db = await import("./adventure_db.ts");
const { ensureChannelOptionTables, optNum } = await import("./channel_options.ts");
await ensureTables();
await db.ensureAdventureTables();
await ensureChannelOptionTables();
await (await import("./points_db.ts")).ensurePointsTables();
await (await import("./huntcooldown.ts")).ensureHuntCooldownTables();
await (await import("./bestiary.ts")).ensureBestiaryTables();
await (await import("./battle_log.ts")).ensureBattleLogTables();

const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length];
};
const d20 = (n: number) => (n - 1) / 20 + 0.001;

const hero = (username: string, scores: Partial<Record<string, number>> = {}) => ({
  ...generateCharacter(username),
  username,
  cls: "Rogue",
  level: 1,
  proficiency: 2,
  scores: { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10, ...scores } as any,
});

const say = async (CH: string, msg: string, user = "mira", mod = false) => {
  sent.length = 0;
  await A.handleAdventureCommand(msg, user, user[0].toUpperCase() + user.slice(1), CH, mod);
  return sent.join(" | ");
};

const channel = async (CH: string) => {
  await sqlite.execute("INSERT INTO broadcasters (broadcaster_id, login, display_name, connected, is_live) VALUES (?,?,?,1,1)", [CH, `c${CH}`, `C${CH}`]);
};

Deno.test("bare !adventure shows the menu and starts nothing; !adventure start does", async () => {
  const CH = "9101";
  await channel(CH);
  await saveCharacter(hero("mira") as any, CH);
  const menu = await say(CH, "!adventure");
  for (const cmd of ["!adventure start", "!adventure 1 or !adventure 2", "!adventure status", "!adventure stop", "!adventure invite @name", "!adventure join", "!adventure leave", "!adventure hunt on", "!adventure hunt off", "!adventure autohunt 20m", "!adventure shop", "!adventure buy 2", "!adventure inv", "!adventure sell 2", "!adventure drop 2", "!adventure set chapter 2m"]) {
    assert(menu.includes(cmd), `${cmd} in: ${menu}`);
  }
  assertMatch(menu, /ready for an adventure\. Adventure commands:/);
  assertMatch(menu, /5 chapters, each resolves after 3m, ≈15m in all, then your hero rests 10m/);
  assert(sent.every((m) => m.length <= 300), menu); // each message whole, never cut down to a link
  assertEquals(await db.getAdventure(CH, "mira"), null);

  const start = await say(CH, "!adventure start");
  assertMatch(start, /begins "/);
  assertMatch(start, /🎯 The goal: get through 5 chapters .+ A chapter resolves every 3m/);
  assertMatch(start, /➡️ Next, in ~3m: Chapter 1\/5 — .+ How should Mira handle it\? !adventure 1 = /);
  assert(sent.every((m) => m.length <= 300), start);
  const s = (await db.getAdventure(CH, "mira"))!;
  assertEquals([s.finished_at, s.hunt], [0, 1]);
  // While it runs the menu says where it stands.
  assertMatch(await say(CH, "!adventure"), /You're on ".*": chapter 1\/5 resolves in ~3m/);
  // Picking says when it resolves and that it can still be switched.
  assertMatch(await say(CH, "!adventure 2"), /at .+, Mira .+ \((DEX|STR|INT|WIS|CON|CHA) [+-]\d+\)\. That resolves in ~3m; until then you can switch with !adventure 1/);
  assertEquals((await db.getAdventure(CH, "mira"))!.pick, 2);
  assertMatch(await say(CH, "!adventure 1"), /switch with !adventure 2/);
  assertEquals((await db.getAdventure(CH, "mira"))!.pick, 1);
  assertMatch(await say(CH, "!adventure start"), /already on/);
  assertMatch(await say(CH, "!adventure hunt off"), /no more monster hunting/);
  assertEquals((await db.getAdventure(CH, "mira"))!.hunt, 0);
  assertMatch(await say(CH, "!adventure wibble"), /I don't know "!adventure wibble"/);
});

Deno.test("mods change chapter length, rest and the limit; others can only look", async () => {
  const CH = "9102";
  await channel(CH);
  assertMatch(await say(CH, "!adventure set"), /chapters take 3m each, heroes rest 10m between adventures, and up to 10 run at once/);
  assertMatch(await say(CH, "!adventure set chapter 2m"), /only mods/);
  assertEquals(await optNum(CH, "adventure.chapter"), 180);
  assertMatch(await say(CH, "!adventure set chapter 2m", "amod", true), /chapters now take 2m each/);
  assertEquals(await optNum(CH, "adventure.chapter"), 120);
  assertMatch(await say(CH, "!adventure set rest off", "amod", true), /rest no time/);
  assertEquals(await optNum(CH, "adventure.rest"), 0);
  assertMatch(await say(CH, "!adventure set max 3", "amod", true), /up to 3 adventures/);
  assertMatch(await say(CH, "!adventure set chapter 10s", "amod", true), /lowest allowed is 1m/);
  assertMatch(await say(CH, "!adventure set chapter default", "amod", true), /3m each/);
  assertEquals(A.menuText({ chapterMs: 120_000, restMs: 0 })[0][0].includes("each resolves after 2m, ≈10m in all)."), true);
});

Deno.test("the best member takes each check", () => {
  const bridge = SCENES.find((s) => s.title === "The Rope Bridge")!; // DEX vs STR
  const m = (name: string, scores: Record<string, number>) => ({ username: name, name, hero: hero(name, scores) as any, kit: [] });
  const party = [m("lead", { DEX: 12 }), m("brute", { STR: 18 }), m("sneak", { DEX: 16 })];
  assertEquals(A.chooseRoller(party, bridge, 0).member.name, "brute"); // STR +4 beats DEX +3
  assertEquals(A.chooseRoller(party, bridge, 0).option, 1);
  assertEquals(A.chooseRoller(party, bridge, 1).member.name, "sneak"); // told to cross carefully: best DEX
  assertEquals(A.chooseRoller([party[0]], bridge, 0).member.name, "lead");
});

Deno.test("invite, join and leave: hearts follow the party, rewards go to everyone, the end takes them home", async () => {
  const CH = "9103";
  await channel(CH);
  await saveCharacter(hero("lead", { DEX: 20, STR: 20, CON: 20, INT: 20, WIS: 20, CHA: 20 }) as any, CH);
  await saveCharacter(hero("pal") as any, CH);
  await saveCharacter(hero("third") as any, CH);
  assertMatch(await say(CH, "!adventure invite @pal", "lead"), /start an adventure first/);
  await say(CH, "!adventure start", "lead");
  await db.setAdventureHunt(CH, "lead", false);
  assertMatch(await say(CH, "!adventure join", "pal"), /no open invitation/);
  assertMatch(await say(CH, "!adventure invite @nobody", "lead"), /no saved character/);
  assertMatch(await say(CH, "!adventure invite @pal", "lead"), /@pal, Lead invites you along .* !adventure join within 5m/);
  assertMatch(await say(CH, "!adventure join", "pal"), /Pal joins Lead's party .*\+1❤️/);
  const s = (await db.getAdventure(CH, "lead"))!;
  assertEquals([s.grit, s.max_grit], [4, 4]);
  assertEquals((await db.getMembership(CH, "pal"))!.leader, "lead");
  // A member can't start their own, sees the party's adventure, and can steer it.
  assertMatch(await say(CH, "!adventure start", "pal"), /already on .* with Lead's party/);
  assertMatch(await say(CH, "!adventure", "pal"), /with Lead's party/);
  await say(CH, "!adventure 2", "pal");
  assertEquals((await db.getAdventure(CH, "lead"))!.pick, 2);
  assertMatch(await say(CH, "!adventure invite @third", "pal"), /only Lead/);
  assertMatch(await say(CH, "!adventure hunt on", "pal"), /only Lead/);
  assertMatch((await A.adventureSheet(CH, "pal")).current ?? "", /with Lead's party/);

  // A chapter: both earn the XP.
  const before = (await getCharacter("pal", CH))!.xp;
  const r = (await A.settleAdventure((await db.getAdventure(CH, "lead"))!, { now: s.next_at, rng: seq(d20(15)) }))!;
  assertMatch(r.text, /^(❤️|🖤)+ · @Lead @Pal 📜 Chapter 1\/5/);
  assertMatch(r.text, /XP each/);
  assert((await getCharacter("pal", CH))!.xp > before);

  // Leaving takes a heart away again.
  assertMatch(await say(CH, "!adventure leave", "pal"), /leaves Lead's party/);
  assertEquals((await db.getAdventure(CH, "lead"))!.max_grit, 3);
  assertEquals(await db.getMembership(CH, "pal"), null);

  // Back in, then the leader heads home: everyone goes home and the record counts for both.
  await say(CH, "!adventure invite @pal", "lead");
  await say(CH, "!adventure join", "pal");
  assertMatch(await say(CH, "!adventure stop", "lead"), /Lead's party heads home/);
  assertEquals(await db.getParty(CH, "lead"), []);
  assertEquals((await db.getAdventureRecord(CH, "pal"))!.quests, 1);
  assertMatch(await say(CH, "!adventure status", "pal"), /not on an adventure/);
});

Deno.test("hunting on the road fights a monster each chapter", async () => {
  const CH = "9104";
  await channel(CH);
  await saveCharacter({ ...hero("hunter", { DEX: 20, STR: 20, CON: 20, INT: 20, WIS: 20, CHA: 20 }), hpMax: 200, hp: 200 } as any, CH);
  await say(CH, "!adventure start", "hunter");
  const s = (await db.getAdventure(CH, "hunter"))!;
  const r = (await A.settleAdventure(s, { now: s.next_at, rng: seq(d20(15)) }))!;
  assertMatch(r.text, /🏹 On the road, an? .+ \(CR [\d/]+\) attacks! (Hunter beats it in \d+ rounds?, ending on \d+\/200 HP|After \d+ rounds? it drives Hunter off, and the party loses a ❤️)/);
  assert(r.messages.every((m) => m.length <= A.STORY_MAX), r.messages.join("\n"));
  assertMatch((await db.getAdventure(CH, "hunter"))!.log, /🏹 On the road/);
  // The one-message version keeps the timing.
  assertMatch(r.summary, /🏹 (beat|lost to) an? .+ Next: chapter 2\/5 resolves in ~3m — !adventure 1 \/ 2 to choose:/);
  assert(r.summary.length <= 300, r.summary);
});
