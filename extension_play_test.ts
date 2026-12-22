// Tests for the Twitch panel's Adventure tab: /ext/state's play section and
// the buttons behind /ext/action (extension.ts, extension_play.ts, main.ts).
// deno test -A extension_play_test.ts

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");
Deno.env.set("TWITCH_CLIENT_ID", "x");
Deno.env.set("TWITCH_CLIENT_SECRET", "x");
Deno.env.set("TWITCH_BOT_ID", "999");
Deno.env.set("COMMAND_COOLDOWN_MS", "250");
const SECRET = btoa("panel-test-secret");
Deno.env.set("TWITCH_EXT_SECRET", SECRET);

const LOGINS: Record<string, string> = { "11": "Mira", "12": "Bran", "13": "Nohero" };
const sent: string[] = [];
let whispers = 0;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/helix/chat/messages")) {
    sent.push(JSON.parse(String(init?.body ?? "{}")).message ?? "");
    return Promise.resolve(Response.json({ data: [{ message_id: "m", is_sent: true }] }));
  }
  if (url.includes("/helix/whispers")) whispers++;
  if (url.includes("oauth2/token")) return Promise.resolve(Response.json({ access_token: "t", expires_in: 3600, token_type: "bearer" }));
  const id = url.match(/helix\/users\?id=(\d+)/)?.[1];
  if (id && LOGINS[id]) return Promise.resolve(Response.json({ data: [{ id, login: LOGINS[id].toLowerCase(), display_name: LOGINS[id] }] }));
  return Promise.resolve(Response.json({ data: [] }));
}) as typeof fetch;

const { default: handler } = await import("./main.ts");
const { panelCommand } = await import("./extension_play.ts");
const { saveCharacter, setCommandGroupEnabled } = await import("./db.ts");
const { generateCharacter } = await import("./characters.ts");
const { sqlite } = await import("./sqlite.ts");

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function jwt(channel: string, user?: string, role = "viewer") {
  const enc = new TextEncoder();
  const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({ channel_id: channel, opaque_user_id: "U", user_id: user, role, exp: Math.floor(Date.now() / 1000) + 600 })));
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(SECRET), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${head}.${body}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${head}.${body}`))))}`;
}
const call = async (path: string, token: string, body?: unknown) => {
  const res = await handler(
    new Request(`https://x.test${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, ...(await res.json()) };
};
const press = async (ch: string, body: unknown, user: string | undefined = "11", role?: string) => {
  await new Promise((r) => setTimeout(r, 300)); // past the command cooldown
  sent.length = 0;
  return await call("/ext/action", await jwt(ch, user, role), body);
};
async function channel(ch: string, live = 1) {
  await call("/ext/state", "bad"); // makes the tables
  await sqlite.execute("INSERT INTO broadcasters (broadcaster_id, login, display_name, connected, is_live, stream_status_subscribed) VALUES (?,?,?,1,?,1)", [ch, `c${ch}`, `C${ch}`, live]);
  for (const g of ["adventure", "autohunt", "hunts", "duels"]) await setCommandGroupEnabled(ch, g, true);
  for (const u of ["mira", "bran"]) await saveCharacter({ ...generateCharacter(u), username: u } as any, ch);
}
const opts = { sanitizeOps: false, sanitizeResources: false };

Deno.test("only the listed actions become commands", () => {
  assertEquals(panelCommand({ action: "adventure-start" }), { command: "!adventure start" });
  assertEquals(panelCommand({ action: "autohunt-start", minutes: 30 }), { command: "!autohunt 30m" });
  assertEquals(panelCommand({ action: "duel-challenge", target: "@Bran" }), { command: "!dndduel @Bran" });
  assertEquals(panelCommand({ action: "duel-challenge", target: "Bran", classic: true }), { command: "!dndduel classic @Bran" });
  for (const bad of [null, {}, { action: "!dndbot leave" }, { action: "toString" }, { action: "autohunt-start", minutes: 7 }, { action: "duel-challenge", target: "x !gold set" }, { action: "duel-challenge" }, { action: "gear-wear" }, { action: "gear-sell", item: "1 x" }, { action: "gear-drop", item: -1 }, { action: "shop-buy", item: "excalibur" }]) {
    assert("error" in panelCommand(bad), JSON.stringify(bad));
  }
});

Deno.test({ ...opts, name: "adventure: start, pick, head home", fn: async () => {
  await channel("801");
  const before = await call("/ext/state", await jwt("801", "11"));
  assertEquals(before.play, { adventure: true, autohunt: true, hunts: true, duels: true });
  assertEquals(before.viewer.play.adventure.running, null);

  const start = await press("801", { action: "adventure-start" });
  assert(start.ok, JSON.stringify(start));
  assertMatch(start.replies[0], /^❤️.*begins/u);
  assertEquals(sent, [], "chat is quiet, so a reply that would be whispered stays on the panel");
  assertEquals(start.viewer.play.adventure.running.chapter, 1);
  assertEquals(start.viewer.play.adventure.running.options.length, 2);

  const pick = await press("801", { action: "adventure-2" });
  assert(pick.ok);
  assertEquals(pick.viewer.play.adventure.running.pick, 2);
  const home = await press("801", { action: "adventure-stop" });
  assert(home.ok);
  assertEquals(home.viewer.play.adventure.running, null);
  assert(home.viewer.play.adventure.restMs > 0);
  assertEquals(whispers, 0);
} });

Deno.test({ ...opts, name: "autohunt: start and stop", fn: async () => {
  await channel("802");
  const start = await press("802", { action: "autohunt-start", minutes: 30 });
  assert(start.ok, JSON.stringify(start));
  assert(start.viewer.play.autohunt.endsInMs > 29 * 60_000);
  assert(start.viewer.play.huntWaitMs >= 0);
  const stop = await press("802", { action: "autohunt-stop" });
  assert(stop.ok);
  assertEquals(stop.viewer.play.autohunt, null);
} });

Deno.test({ ...opts, name: "dndduel: a monster, and a challenge accepted", fn: async () => {
  await channel("803");
  const monster = await press("803", { action: "duel-monster" });
  assert(monster.ok, JSON.stringify(monster));
  assertMatch(monster.replies[0], /^❤️/u);

  const ask = await press("803", { action: "duel-challenge", target: "bran" });
  assert(ask.ok);
  assert(ask.viewer.play.duel.outgoing);
  assert(sent.some((m) => /@bran.*!dndduel accept/i.test(m)), "the challenge is posted in chat");
  const theirs = await call("/ext/state", await jwt("803", "12"));
  assertMatch(theirs.viewer.play.duel.incoming.from, /mira/i);
  const fight = await press("803", { action: "duel-accept" }, "12");
  assert(fight.ok, JSON.stringify(fight));
  assertEquals(fight.viewer.play.duel.incoming, null);
} });

Deno.test({ ...opts, name: "refused: no identity, bad token, bad action, offline viewers", fn: async () => {
  await channel("804", 0);
  // A default parameter would turn undefined into a user, so sign this one by hand.
  assertEquals((await call("/ext/action", await jwt("804"), { action: "adventure-start" })).status, 403);
  assertEquals((await call("/ext/action", "a.b.c", { action: "adventure-start" })).status, 401);
  assertEquals((await press("804", { action: "nope" })).status, 400);
  const off = await press("804", { action: "adventure-start" });
  assertEquals([off.ok, off.viewer.play.adventure.running], [false, null]);
  assertMatch(off.error, /live/);
  assert((await press("804", { action: "adventure-start" }, "11", "moderator")).ok, "mods can test offline, as in chat");
} });

Deno.test({ ...opts, name: "a switched-off feature stays off", fn: async () => {
  await channel("805");
  await setCommandGroupEnabled("805", "autohunt", false);
  const r = await press("805", { action: "autohunt-start", minutes: 15 });
  assertMatch(r.replies[0], /switched off/);
  assertEquals(r.viewer.play.autohunt, null);
  assertEquals((await call("/ext/state", await jwt("805", "11"))).play.autohunt, false);
} });

Deno.test({ ...opts, name: "shop and inventory: buy, wear, take off, sell, drop", fn: async () => {
  await channel("806");
  const { setPointsEnabled, adjustBalance } = await import("./points_db.ts");
  const { addToPack } = await import("./adventure_db.ts");
  await setPointsEnabled("806", true);
  await adjustBalance("806", "mira", "Mira", 100000);
  const shop = (await call("/ext/state", await jwt("806", "11"))).viewer.play.gear.shop;
  assertEquals([shop.open, shop.items.length], [true, 5]);
  const bought = await press("806", { action: "shop-buy", item: shop.items[0].id });
  assert(bought.ok, JSON.stringify(bought));
  const [it] = bought.viewer.play.gear.items;
  assertEquals([it.name, it.worn], [shop.items[0].name, true]);

  const off = await press("806", { action: "gear-remove", item: it.key });
  assertEquals([off.viewer.play.gear.items[0].worn, off.viewer.play.gear.chosen], [false, true]);
  const on = await press("806", { action: "gear-wear", item: it.key });
  assertEquals(on.viewer.play.gear.items[0].worn, true);
  const theirs = await addToPack("806", "bran", "oak_cudgel");
  const nope = await press("806", { action: "gear-drop", item: theirs });
  assertMatch(nope.replies[0], /aren't carrying that any more/);
  const sold = await press("806", { action: "gear-sell", item: it.key });
  assertEquals(sold.viewer.play.gear.items, []);
  await addToPack("806", "mira", "oak_cudgel");
  const mine = (await press("806", { action: "gear-best" })).viewer.play.gear.items[0];
  const dropped = await press("806", { action: "gear-drop", item: mine.key });
  assertEquals(dropped.viewer.play.gear.items, []);
  const gone = await press("806", { action: "shop-buy", item: "dawnbreaker" }); // legendary: never for sale
  assertMatch(gone.replies[0], /restocked/);
} });
