import { assertEquals } from "jsr:@std/assert@1";
import { ensureTables } from "./db_schema.ts";
import { ensureChannelBotTables } from "./channel_bots.ts";
import { clearActiveChatters, handlePassRoute, passLine } from "./pass_pipe.ts";
import { handleIrcLine, isWatchedChannel, watchedChannels, watchKey } from "./pass_watch.ts";

const NOW = 1_800_000_000_000;
const msg = (login: string, display: string, channel = "luminous_valerie", text = "hi") =>
  `@badge-info=;color=#FF0000;display-name=${display};mod=0 :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #${channel} :${text}`;

Deno.test("watched channels: the built-in list plus PASS_WATCH_CHANNELS", () => {
  Deno.env.set("PASS_WATCH_CHANNELS", " @SomeFriend , bad name!, #other_one");
  try {
    assertEquals(watchedChannels(), ["luminous_valerie", "somefriend", "other_one"]);
    assertEquals(isWatchedChannel("Luminous_Valerie"), true);
    assertEquals(isWatchedChannel("stranger"), false);
  } finally {
    Deno.env.delete("PASS_WATCH_CHANNELS");
  }
});

Deno.test("IRC lines from the guest connection fill the list; timeouts and bans drop a viewer", async () => {
  await ensureTables();
  await ensureChannelBotTables();
  clearActiveChatters();
  assertEquals(handleIrcLine("PING :tmi.twitch.tv"), "ping");
  assertEquals(handleIrcLine(":tmi.twitch.tv 001 justinfan12345 :Welcome, GLHF!"), null);
  assertEquals(handleIrcLine(msg("streamelements", "StreamElements"), NOW), "privmsg");
  assertEquals(handleIrcLine(msg("luminous_valerie", "Luminous_Valerie"), NOW), "privmsg");
  assertEquals(handleIrcLine(msg("dr_dactyl", "Dr_Dactyl", "luminous_valerie", "!pass"), NOW), "privmsg");
  assertEquals(handleIrcLine(msg("neffythekitten", "neffythekitten"), NOW), "privmsg");
  assertEquals(handleIrcLine(msg("troll", "Troll"), NOW), "privmsg");
  assertEquals(handleIrcLine("@ban-duration=600 :tmi.twitch.tv CLEARCHAT #luminous_valerie :troll"), "clear");
  const got = new Set<string>();
  for (let i = 0; i < 10; i++) {
    clearActiveChatters();
    for (const [l, d] of [["streamelements", "StreamElements"], ["luminous_valerie", "Luminous_Valerie"], ["dr_dactyl", "Dr_Dactyl"], ["neffythekitten", "neffythekitten"], ["troll", "Troll"]]) {
      handleIrcLine(msg(l, d), NOW);
    }
    handleIrcLine("@ban-duration=600 :tmi.twitch.tv CLEARCHAT #luminous_valerie :troll");
    got.add(await passLine(watchKey("luminous_valerie"), "luminous_valerie", "Dr_Dactyl", i / 10, NOW));
  }
  // The streamer is always in the pool; the banned troll and bots never are.
  assertEquals([...got].sort(), [
    "Dr_Dactyl passes the pipe to Luminous_Valerie. Puff puff, Luminous_Valerie!",
    "Dr_Dactyl passes the pipe to neffythekitten. Puff puff, neffythekitten!",
  ]);
});

Deno.test("GET /pass for a watched channel that isn't connected to GuildScribe", async () => {
  await ensureTables();
  await ensureChannelBotTables();
  clearActiveChatters();
  handleIrcLine(msg("bob", "Bob"));
  const url = new URL("https://example.test/pass?channel=Luminous_Valerie&from=Luminous_Valerie");
  const res = await handlePassRoute(new Request(url), url, "/pass", async () => null);
  assertEquals(await res?.text(), "Luminous_Valerie passes the pipe to Bob. Puff puff, Bob!");
  clearActiveChatters();
  const url2 = new URL("https://example.test/pass?channel=Luminous_Valerie&from=Alice");
  const res3 = await handlePassRoute(new Request(url2), url2, "/pass", async () => null);
  assertEquals(await res3?.text(), "Alice passes the pipe to luminous_valerie. Puff puff, luminous_valerie!");
  const other = new URL("https://example.test/pass?channel=stranger&from=Alice");
  const res2 = await handlePassRoute(new Request(other), other, "/pass", async () => null);
  assertEquals((await res2?.text())?.includes("isn't connected"), true);
});
