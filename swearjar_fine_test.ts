// Tests for !fine (swearjar.ts): the set fine, a mod's one-off amount and !fine set.
// deno test -A swearjar_fine_test.ts

import { assertEquals, assertMatch } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");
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

const { ensureTables } = await import("./db_schema.ts");
const { sqlite } = await import("./sqlite.ts");
const { ensurePointsTables, setPointsEnabled, adjustBalance, getBalance } = await import("./points_db.ts");
const jar = await import("./swearjar.ts");
const { ensureChannelOptionTables } = await import("./channel_options.ts");
await ensureTables();
await ensurePointsTables();
await jar.ensureSwearJarTables();
await ensureChannelOptionTables();

const CH = "8001";
await sqlite.execute("INSERT INTO broadcasters (broadcaster_id, login, display_name, connected, is_live) VALUES (?,?,?,1,1)", [CH, "streamer", "Streamer"]);
await setPointsEnabled(CH, true);
await adjustBalance(CH, "streamer", "Streamer", 10_000); // 100 gp
const purse = async () => (await getBalance(CH, "streamer"))?.balance ?? 0;
const fine = async (msg: string, mod = false) => {
  sent.length = 0;
  await jar.handleJarCommand(msg, mod ? "amod" : "viewer", mod ? "AMod" : "Viewer", CH, mod);
  return sent.join(" | ");
};

Deno.test("plain !fine charges one swear's worth until a set fine is chosen", async () => {
  const before = await purse();
  await fine("!fine");
  assertEquals(before - await purse(), 2);
  await fine("!fine that was rude"); // words aren't an amount: still a plain fine
  assertEquals(before - await purse(), 4);
});

Deno.test("!fine set changes what a plain !fine charges (mods only)", async () => {
  assertMatch(await fine("!fine set 5sp"), /only mods can change the fine/);
  assertMatch(await fine("!fine set 5sp", true), /!fine now fines the streamer 5 sp/);
  const before = await purse();
  await fine("!fine");
  assertEquals(before - await purse(), 50);
  assertMatch(await fine("!fine set", true), /fines the streamer 5 sp/);
  assertMatch(await fine("!fine set lots", true), /can't read "lots"/);
  assertMatch(await fine("!fine set 5000gp", true), /at most 1,000 gp/);
  assertMatch(await fine("!fine set default", true), /fines the streamer 2 cp \(one swear's worth\)/);
});

Deno.test("!fine <amount> is a mod's one-off; viewers are told the set fine", async () => {
  const before = await purse();
  assertMatch(await fine("!fine 1gp"), /only mods can pick the amount — plain !fine fines the streamer 2 cp/);
  assertEquals(await purse(), before);
  assertMatch(await fine("!fine 1gp", true), /1 gp/);
  assertEquals(before - await purse(), 100);
  // Never more than the streamer has.
  await fine("!fine 1000gp", true);
  assertEquals(await purse(), 0);
  assertMatch(await fine("!fine 1gp", true), /has no coin/);
});
