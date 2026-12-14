import { assertEquals } from "jsr:@std/assert@1";
import { setCommandGroupEnabled } from "./db.ts";
import { ensureTables } from "./db_schema.ts";
import { clearActiveChatters, cleanName, handlePassRoute, noteActiveChatter, passLine, PASS_WINDOW_MS } from "./pass_pipe.ts";
import { resolveSwitch } from "./feature_toggle.ts";
import { ensureChannelBotTables } from "./channel_bots.ts";

const NOW = 1_800_000_000_000;

Deno.test("setup", async () => {
  await ensureTables();
  await ensureChannelBotTables();
});

Deno.test("cleanName keeps a Twitch name only", () => {
  assertEquals(cleanName("@Dr_Dactyl"), "Dr_Dactyl");
  assertEquals(cleanName("  neffythekitten "), "neffythekitten");
  assertEquals(cleanName("/ban someone"), "");
  assertEquals(cleanName(".me hi"), "");
  assertEquals(cleanName("radran24 extra words"), "radran24");
  assertEquals(cleanName(null), "");
});

Deno.test("passLine names one active chatter in both spots, never bots, the sender or the streamer", async () => {
  for (let i = 0; i < 30; i++) {
    clearActiveChatters();
    noteActiveChatter("pp1", "streamelements", "StreamElements", NOW - 1000);
    noteActiveChatter("pp1", "nightbot", "Nightbot", NOW - 1000);
    noteActiveChatter("pp1", "rosinhost", "RosinHost", NOW - 1000);
    noteActiveChatter("pp1", "sery_bot", "Sery_Bot", NOW - 1000);
    noteActiveChatter("pp1", "stonedsheamus", "StonedSheamus", NOW - 1000);
    noteActiveChatter("pp1", "dr_dactyl", "Dr_Dactyl", NOW - 1000);
    noteActiveChatter("pp1", "neffythekitten", "neffythekitten", NOW - 1000);
    const line = await passLine("pp1", "stonedsheamus", "Dr_Dactyl", i / 30, NOW);
    assertEquals(line, "Dr_Dactyl passes the pipe to neffythekitten. Puff puff, neffythekitten!");
  }
});

Deno.test("passLine skips quiet chatters and the last pick, and has a fallback", async () => {
  clearActiveChatters();
  noteActiveChatter("pp2", "oldtimer", "OldTimer", NOW - PASS_WINDOW_MS - 1);
  assertEquals((await passLine("pp2", "host", "@Alice", 0, NOW)).includes("but chat's quiet"), true);
  assertEquals((await passLine("pp2", "host", "@Alice", 0, NOW)).toLowerCase().includes("tavern"), false);
  assertEquals((await passLine("pp2", "host", "@Alice", 0, NOW)).startsWith("Alice "), true);

  noteActiveChatter("pp2", "bob", "Bob", NOW - 5000);
  noteActiveChatter("pp2", "cara", "Cara", NOW - 4000);
  const first = await passLine("pp2", "host", "Alice", 0, NOW);
  const second = await passLine("pp2", "host", "Alice", 0, NOW);
  // Two people around: the pipe never goes to the same one twice in a row.
  assertEquals(first === second, false);
  // Only one person around: they can get it again.
  clearActiveChatters();
  noteActiveChatter("pp2", "bob", "Bob", NOW - 5000);
  assertEquals(await passLine("pp2", "host", "Alice", 0, NOW), "Alice passes the pipe to Bob. Puff puff, Bob!");
  assertEquals(await passLine("pp2", "host", "Alice", 0, NOW), "Alice passes the pipe to Bob. Puff puff, Bob!");
});

Deno.test("GET /pass: switch, unknown channel, plain text", async () => {
  await ensureTables();
  await ensureChannelBotTables();
  clearActiveChatters();
  const conns: Record<string, any> = { tavern: { broadcaster_id: "pp3", login: "tavern", connected: 1 } };
  const lookup = async (login: string) => conns[login.toLowerCase()] ?? null;
  const get = async (q: string) => {
    const url = new URL(`https://example.test/pass${q}`);
    const res = await handlePassRoute(new Request(url), url, "/pass", lookup);
    return res ? await res.text() : null;
  };
  assertEquals(await handlePassRoute(new Request("https://example.test/other"), new URL("https://example.test/other"), "/other", lookup), null);
  assertEquals((await get(""))?.includes("?channel="), true);
  assertEquals((await get("?channel=nobody&from=a"))?.includes("isn't connected"), true);
  await setCommandGroupEnabled("pp3", "passpipe", false);
  assertEquals((await get("?channel=tavern&from=a"))?.includes("switched off"), true);
  await setCommandGroupEnabled("pp3", "passpipe", true);
  noteActiveChatter("pp3", "bob", "Bob");
  assertEquals(await get("?channel=tavern&from=Alice"), "Alice passes the pipe to Bob. Puff puff, Bob!");
});

Deno.test("!feature pass finds the switch", () => {
  assertEquals(resolveSwitch("pass"), "passpipe");
  assertEquals(resolveSwitch("passpipe"), "passpipe");
});
