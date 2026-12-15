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

Deno.test("passLine names one active chatter or the streamer in both spots, never bots or the sender", async () => {
  const got = new Set<string>();
  for (let i = 0; i < 30; i++) {
    clearActiveChatters();
    noteActiveChatter("pp1", "streamelements", "StreamElements", NOW - 1000);
    noteActiveChatter("pp1", "nightbot", "Nightbot", NOW - 1000);
    noteActiveChatter("pp1", "rosinhost", "RosinHost", NOW - 1000);
    noteActiveChatter("pp1", "sery_bot", "Sery_Bot", NOW - 1000);
    noteActiveChatter("pp1", "stonedsheamus", "StonedSheamus", NOW - 1000);
    noteActiveChatter("pp1", "dr_dactyl", "Dr_Dactyl", NOW - 1000);
    noteActiveChatter("pp1", "neffythekitten", "neffythekitten", NOW - 1000);
    got.add(await passLine("pp1", "stonedsheamus", "Dr_Dactyl", i / 30, NOW));
  }
  assertEquals([...got].sort(), [
    "Dr_Dactyl passes the pipe to StonedSheamus. Puff puff, StonedSheamus!",
    "Dr_Dactyl passes the pipe to neffythekitten. Puff puff, neffythekitten!",
  ]);
});

Deno.test("passLine: the streamer gets the pipe even when they haven't chatted, but not from themselves", async () => {
  clearActiveChatters();
  assertEquals(await passLine("pp4", "host", "Alice", 0, NOW, "TheHost"), "Alice passes the pipe to TheHost. Puff puff, TheHost!");
  clearActiveChatters();
  assertEquals(await passLine("pp4", "host", "Alice", 0, NOW), "Alice passes the pipe to host. Puff puff, host!");
  clearActiveChatters();
  noteActiveChatter("pp4", "bob", "Bob", NOW - 1000);
  for (let i = 0; i < 10; i++) {
    clearActiveChatters();
    noteActiveChatter("pp4", "bob", "Bob", NOW - 1000);
    assertEquals(await passLine("pp4", "host", "@host", i / 10, NOW), "host passes the pipe to Bob. Puff puff, Bob!");
  }
});

Deno.test("passLine skips quiet chatters and the last pick, and has a fallback", async () => {
  clearActiveChatters();
  noteActiveChatter("pp2", "oldtimer", "OldTimer", NOW - PASS_WINDOW_MS - 1);
  // Quiet chat and the streamer is the one passing: nobody to pass to.
  assertEquals((await passLine("pp2", "host", "@Host", 0, NOW)).includes("but chat's quiet"), true);
  assertEquals((await passLine("pp2", "host", "@Host", 0, NOW)).toLowerCase().includes("tavern"), false);
  assertEquals((await passLine("pp2", "host", "@Host", 0, NOW)).startsWith("Host "), true);

  noteActiveChatter("pp2", "bob", "Bob", NOW - 5000);
  noteActiveChatter("pp2", "cara", "Cara", NOW - 4000);
  const first = await passLine("pp2", "host", "Alice", 0, NOW);
  const second = await passLine("pp2", "host", "Alice", 0, NOW);
  // Two people around: the pipe never goes to the same one twice in a row.
  assertEquals(first === second, false);
  // Only one person to pass to: they can get it again.
  clearActiveChatters();
  noteActiveChatter("pp2", "bob", "Bob", NOW - 5000);
  assertEquals(await passLine("pp2", "host", "host", 0, NOW), "host passes the pipe to Bob. Puff puff, Bob!");
  assertEquals(await passLine("pp2", "host", "host", 0, NOW), "host passes the pipe to Bob. Puff puff, Bob!");
});

Deno.test("GET /pass: switch, unknown channel, plain text", async () => {
  await ensureTables();
  await ensureChannelBotTables();
  clearActiveChatters();
  const conns: Record<string, any> = { tavern: { broadcaster_id: "pp3", login: "tavern", display_name: "Tavern", connected: 1 } };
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
  assertEquals(await get("?channel=tavern&from=tavern"), "tavern passes the pipe to Bob. Puff puff, Bob!");
  clearActiveChatters();
  assertEquals(await get("?channel=tavern&from=Alice"), "Alice passes the pipe to Tavern. Puff puff, Tavern!");
});

Deno.test("!feature pass finds the switch", () => {
  assertEquals(resolveSwitch("pass"), "passpipe");
  assertEquals(resolveSwitch("passpipe"), "passpipe");
});
