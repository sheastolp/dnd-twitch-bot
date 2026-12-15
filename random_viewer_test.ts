import { assertEquals } from "jsr:@std/assert@1";
import { setCommandGroupEnabled } from "./db.ts";
import { ensureTables } from "./db_schema.ts";
import { clearActiveChatters, noteActiveChatter, PASS_WINDOW_MS } from "./pass_pipe.ts";
import { clearRandomViewerPicks, handleRandomViewerRoute, randomViewer } from "./random_viewer.ts";
import { resolveSwitch } from "./feature_toggle.ts";
import { ensureChannelBotTables } from "./channel_bots.ts";

const NOW = 1_800_000_000_000;

Deno.test("setup", async () => {
  await ensureTables();
  await ensureChannelBotTables();
});

Deno.test("randomViewer: the streamer is in the pool even when they haven't chatted", async () => {
  clearActiveChatters();
  clearRandomViewerPicks();
  // Nobody around (only bots and someone who went quiet): the streamer.
  noteActiveChatter("rv1", "streamelements", "StreamElements", NOW - 1000);
  noteActiveChatter("rv1", "oldtimer", "OldTimer", NOW - PASS_WINDOW_MS - 1);
  assertEquals(await randomViewer("rv1", "stonedsheamus", "StonedSheamus", null, 0.5, NOW), "StonedSheamus");
  // One chatter plus the streamer: both come up across rolls, never bots.
  clearRandomViewerPicks();
  noteActiveChatter("rv1", "bob", "Bob", NOW - 1000);
  const got = new Set<string>();
  for (let i = 0; i < 20; i++) {
    clearRandomViewerPicks();
    got.add(await randomViewer("rv1", "stonedsheamus", "StonedSheamus", null, i / 20, NOW));
  }
  assertEquals([...got].sort(), ["Bob", "StonedSheamus"]);
});

Deno.test("randomViewer: skips the sender (not the streamer) and doesn't repeat", async () => {
  clearActiveChatters();
  clearRandomViewerPicks();
  noteActiveChatter("rv2", "bob", "Bob", NOW - 1000);
  for (let i = 0; i < 10; i++) {
    clearRandomViewerPicks();
    assertEquals(await randomViewer("rv2", "host", "Host", "@Bob", i / 10, NOW), "Host");
  }
  // The streamer asking still can get themselves.
  clearActiveChatters();
  assertEquals(await randomViewer("rv2", "host", "Host", "host", 0, NOW), "Host");
  // Two in the pool: alternates.
  noteActiveChatter("rv2", "cara", "Cara", NOW - 1000);
  clearRandomViewerPicks();
  const a = await randomViewer("rv2", "host", "Host", null, 0, NOW);
  const b = await randomViewer("rv2", "host", "Host", null, 0, NOW);
  assertEquals(a === b, false);
});

Deno.test("GET /randomviewer: switch, unknown channel, plain name", async () => {
  clearActiveChatters();
  clearRandomViewerPicks();
  const conns: Record<string, any> = { tavern: { broadcaster_id: "rv3", login: "tavern", display_name: "Tavern", connected: 1 } };
  const lookup = async (login: string) => conns[login.toLowerCase()] ?? null;
  const get = async (q: string, path = "/randomviewer") => {
    const url = new URL(`https://example.test${path}${q}`);
    const res = await handleRandomViewerRoute(new Request(url), url, path, lookup);
    return res ? await res.text() : null;
  };
  assertEquals(await get("", "/other"), null);
  assertEquals((await get(""))?.includes("?channel="), true);
  assertEquals((await get("?channel=nobody"))?.includes("isn't connected"), true);
  await setCommandGroupEnabled("rv3", "randomviewer", false);
  assertEquals((await get("?channel=tavern"))?.includes("switched off"), true);
  await setCommandGroupEnabled("rv3", "randomviewer", true);
  assertEquals(await get("?channel=tavern"), "Tavern");
  noteActiveChatter("rv3", "bob", "Bob");
  assertEquals(await get("?channel=tavern&from=Bob", "/api/randomviewer"), "Tavern");
});

Deno.test("!feature randomviewer finds the switch", () => {
  assertEquals(resolveSwitch("randomviewer"), "randomviewer");
  assertEquals(resolveSwitch("randomuser"), "randomviewer");
});
