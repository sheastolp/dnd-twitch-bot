// Tests for AI-worded replies (ai_voice.ts) and the AI switch (openai.ts,
// ai_model.ts), against a throwaway database with Twitch and the AI stubbed.
// deno test -A ai_voice_test.ts

import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");
Deno.env.set("AI_REWORD_TIMEOUT_MS", "1500");
Deno.env.set("SLOW_REPLY_MS", "1000");
const SECRET = "test-secret-0123456789-abcdefghijklmnop";
Deno.env.set("ADMIN_API_SECRET", SECRET);
for (const k of ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET", "TWITCH_BOT_ID"]) Deno.env.set(k, "test");

// Twitch: chat messages land in `sent`. The AI (http://ai.test/v1): answers
// `aiAnswer`, after `aiDelay` ms; each request lands in `aiAsked`.
const sent: string[] = [];
const aiAsked: any[] = [];
let aiAnswer = "";
let aiDelay = 0;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/helix/chat/messages")) {
    sent.push(JSON.parse(String(init?.body ?? "{}")).message ?? "");
    return Response.json({ data: [{ message_id: "m", is_sent: true }] });
  }
  if (url.startsWith("http://ai.test/")) {
    aiAsked.push(JSON.parse(String(init?.body ?? "{}")));
    if (aiDelay) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, aiDelay);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("timed out", "TimeoutError"));
        });
      });
    }
    return Response.json({ choices: [{ message: { content: aiAnswer }, finish_reason: "stop" }] });
  }
  if (url.includes("oauth2/token")) return Response.json({ access_token: "t", expires_in: 3600, token_type: "bearer" });
  return Response.json({ data: [] });
}) as typeof fetch;

const { aiWordReply, checkFacts, isRewordEnabled, namesIn, notRewordable, numbersIn, resetRewordRest, rewordPending, rewordStats, setRewordEnabled } = await import("./ai_voice.ts");
const { AiOffError, isAiEnabled, OpenAI, setAiEnabled, setAiOverride } = await import("./openai.ts");
const { handleAiAdminRoute, handleAiSwitchCommand, loadAiSettings, setAiSwitch, setRewordSwitch } = await import("./ai_model.ts");
const { replyTimingStats } = await import("./reply_timing.ts");
const { runRequestScope, setReplyInitiator } = await import("./whisper.ts");
const { sqlite } = await import("./sqlite.ts");
const { sendChatMessage, sendChatMessages } = await import("./twitch.ts");
const { ensureTables } = await import("./db_schema.ts");
await ensureTables();
await loadAiSettings();
// Fresh install: plain replies aren't reworded (they'd wait for the AI).
const rewordOnAtStart = isRewordEnabled();
setAiOverride({ baseUrl: "http://ai.test/v1", model: "qwen3.5-35b-a3b", apiKey: "" });

const CH = "2002";
function reset(answer = "") {
  sent.length = 0;
  aiAsked.length = 0;
  aiAnswer = answer;
  aiDelay = 0;
  setAiEnabled(true);
  setRewordEnabled(true);
  resetRewordRest();
  setAiOverride({ baseUrl: "http://ai.test/v1", model: "qwen3.5-35b-a3b", apiKey: "" }); // loadAiSettings() clears it
}

const opts = { sanitizeResources: false, sanitizeOps: false };

Deno.test("facts: numbers, dice, names, tags, commands, links and quotes must survive", () => {
  assertEquals(numbersIn("@Bob rolled 1d20+3: 14 + 3 = 17, 1,250 gold"), ["1d20+3", "14", "3", "17", "1250"]);
  assertEquals(namesIn("You found a Longsword of Flame in the Goblin's lair. Nice!"), ["Longsword", "Flame", "Goblin's"]);
  const canned = "🎲 rolled 1d20: 14. Your Dagger glints. Try !roll again";
  assertEquals(checkFacts(canned, "The dice tumble: 1d20 shows 14! Your Dagger gleams. Fancy another !roll?"), null);
  assertEquals(checkFacts(canned, "The dice tumble: 1d20 shows 15! Your Dagger gleams. !roll again?"), "added a number");
  assertEquals(checkFacts(canned, "The dice tumble and show 14! Your Dagger gleams. !roll again?"), "lost a number");
  assertEquals(checkFacts(canned, "Your 14 came off a 1d20! Your Dagger gleams. !roll again?"), "moved numbers around");
  assertEquals(checkFacts(canned, "1d20 lands on 14! Your blade gleams. !roll again?"), "lost the name Dagger");
  assertEquals(checkFacts(canned, "1d20 lands on 14! Your Dagger gleams."), "lost a !command");
  assertEquals(checkFacts(canned, "1d20 lands on 14! Your Dagger gleams. !roll or !duel?"), "added a !command");
  assertEquals(checkFacts("thanks @Ann", "thanks @Ann and @Cid"), "added an @-tag");
  assertEquals(checkFacts("see https://x.test/a", "see the page"), "lost a link");
  assertEquals(checkFacts(`the scribe wrote "Bob owes 3 ale"`, `the scribe noted Bob owes 3 mead`), "changed quoted text");
});

Deno.test("only prose is worded: no long text, usage lines, tables or lists", () => {
  assertEquals(notRewordable("@Bob you have 12 gold and 4 silver."), null);
  assertEquals(notRewordable("x".repeat(400)), "long");
  assertEquals(notRewordable("usage: !npc talk <name> <message>"), "usage line");
  assertEquals(notRewordable("STR 14 DEX 12 CON 13 INT 10 WIS 8 CHA 15 HP 9"), "many numbers");
  assertEquals(notRewordable("Fighter | Wizard | Rogue | Cleric"), "list");
});

Deno.test({
  name: "a reply goes out worded by the AI, with its @Name lead and facts intact",
  ...opts,
  fn: async () => {
    reset("The bones clatter across the table: your 1d20 lands on 14!");
    await sendChatMessage("@Bob 🎲 you rolled 1d20 and got 14.", CH);
    assertEquals(sent, ["@Bob The bones clatter across the table: your 1d20 lands on 14!"]);
    assertEquals(aiAsked.length, 1);
    assertEquals(aiAsked[0].chat_template_kwargs, { enable_thinking: false });
    assert(String(aiAsked[0].messages[1].content).includes("you rolled 1d20 and got 14."));

    // The AI repeating the tag doesn't double it.
    reset("@Bob Your 1d20 says 14, the bones have spoken.");
    await sendChatMessages("@Bob 🎲 you rolled 1d20 and got 14.", CH);
    assertEquals(sent, ["@Bob Your 1d20 says 14, the bones have spoken."]);
  },
});

Deno.test({
  name: "the canned line goes out when the AI drops a fact, garbles, or tries a chat command",
  ...opts,
  fn: async () => {
    const canned = "@Bob 🎲 you rolled 1d20 and got 14.";
    for (const bad of ["The bones clatter: a 15!", "////////////////////////////////", "/ban everyone 1d20 14", ""]) {
      reset(bad);
      const before = rewordStats.blocked;
      await sendChatMessage(canned, CH);
      assertEquals(sent, [canned], bad);
      assertEquals(rewordStats.blocked, before + 1, bad);
    }
  },
});

Deno.test({
  name: "ai: false, long text and the streamer's own words go out word for word, with no AI call",
  ...opts,
  fn: async () => {
    reset("Something else entirely 14.");
    await sendChatMessage("📜 #3: \"Never trust a mimic\" — Bob, 2026", CH, [], { ai: false });
    await sendChatMessages("Welcome to the stream, follow for more!", CH, { ai: false });
    const long = "Fireball. 3rd-level evocation. ".repeat(14).trim();
    await sendChatMessages(long, CH);
    assertEquals(aiAsked.length, 0);
    assertEquals(sent[0], "📜 #3: \"Never trust a mimic\" — Bob, 2026");
    assertEquals(sent[1], "Welcome to the stream, follow for more!");
  },
});

Deno.test({
  name: "a slow or busy AI: canned line after the time limit, extra lines skip the queue",
  ...opts,
  fn: async () => {
    reset("Your purse holds 12 gold, friend.");
    aiDelay = 3000; // past AI_REWORD_TIMEOUT_MS (1.5 s)
    const started = Date.now();
    const canned = "@Ann you have 12 gold.";
    const lines = await Promise.all([aiWordReply(canned, CH), aiWordReply(canned, CH), aiWordReply(canned, CH), aiWordReply(canned, CH)]);
    assertEquals(lines, [canned, canned, canned, canned]);
    assert(Date.now() - started < 2900, "nobody waited past the time limit");
    // One worded at a time and nobody queues: the other three never asked.
    assertEquals(aiAsked.length, 1);
    assertEquals(rewordPending(), 0);
  },
});

Deno.test({
  name: "AI switch off: no AI request at all, canned lines, and it's saved across restarts",
  ...opts,
  fn: async () => {
    reset("The bones clatter: 1d20 shows 14!");
    await setAiSwitch(false, "test");
    assertEquals(isAiEnabled(), false);
    await sendChatMessage("@Bob 🎲 you rolled 1d20 and got 14.", CH);
    assertEquals(sent, ["@Bob 🎲 you rolled 1d20 and got 14."]);
    await assertRejects(() => new OpenAI().chat.completions.create({ model: "m", messages: [] }), AiOffError);
    assertEquals(aiAsked.length, 0);

    // A restart reads the switch back.
    setAiEnabled(true);
    await loadAiSettings();
    assertEquals(isAiEnabled(), false);

    // /admin/ai: the switch is shown and flips it back on.
    const get = new Request(`https://gs.test/admin/ai?key=${SECRET}`);
    const html = await (await handleAiAdminRoute(get, new URL(get.url), "/admin/ai"))!.text();
    assert(html.includes("AI replies: OFF"));
    const form = new FormData();
    form.set("key", SECRET);
    form.set("intent", "power_on");
    const post = new Request("https://gs.test/admin/ai", { method: "POST", body: form });
    const after = await (await handleAiAdminRoute(post, new URL(post.url), "/admin/ai"))!.text();
    assert(after.includes("AI replies: ON"));
    assertEquals(isAiEnabled(), true);
    await loadAiSettings();
    assertEquals(isAiEnabled(), true);
  },
});

Deno.test({
  name: "rewording is off by default: plain replies go out straight away with no AI call, and the switch is saved",
  ...opts,
  fn: async () => {
    assertEquals(rewordOnAtStart, false);
    reset("The bones clatter: 1d20 shows 14!");
    aiDelay = 5000; // an AI Pool reply
    await setRewordSwitch(false, "test");
    const started = Date.now();
    await sendChatMessage("@Bob 🎲 you rolled 1d20 and got 14.", CH);
    assert(Date.now() - started < 500, `took ${Date.now() - started} ms`);
    assertEquals(sent, ["@Bob 🎲 you rolled 1d20 and got 14."]);
    assertEquals(aiAsked.length, 0);
    setRewordEnabled(true);
    await loadAiSettings();
    assertEquals(isRewordEnabled(), false);

    // Only the operator flips it from chat; anyone can ask.
    reset();
    assert(await handleAiSwitchCommand("!ai reword on", "someviewer", "Someviewer", CH));
    assertEquals(isRewordEnabled(), true); // reset() set it; the viewer's ask changed nothing saved
    await loadAiSettings();
    assertEquals(isRewordEnabled(), false);
    assert(sent[0].includes("only the bot's operator"));
    assert(await handleAiSwitchCommand("!ai reword on", "stonedsheamus", "StonedSheamus", CH));
    await loadAiSettings();
    assertEquals(isRewordEnabled(), true);
    assert(await handleAiSwitchCommand("!ai reword", "someviewer", "Someviewer", CH));
    assert(sent.at(-1)!.includes("rewording of plain replies is on"));

    // /admin/ai shows it and turns it off.
    const form = new FormData();
    form.set("key", SECRET);
    form.set("intent", "reword_off");
    const post = new Request("https://gs.test/admin/ai", { method: "POST", body: form });
    const html = await (await handleAiAdminRoute(post, new URL(post.url), "/admin/ai"))!.text();
    assert(html.includes("AI rewording of plain replies: OFF"));
    await loadAiSettings();
    assertEquals(isRewordEnabled(), false);
  },
});

Deno.test({
  name: "rewording on: a reply never waits behind other AI work, and rests after a slow answer",
  ...opts,
  fn: async () => {
    reset("Your purse holds 12 gold, friend.");
    aiDelay = 1200;
    // An NPC or the babushka is using GuildScribe's one AI slot.
    const other = new OpenAI().chat.completions.create({ model: "m", messages: [{ role: "user", content: "hi" }] }, { timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 20));
    let started = Date.now();
    assertEquals(await aiWordReply("@Ann you have 12 gold.", CH), "@Ann you have 12 gold.");
    assert(Date.now() - started < 200, `waited ${Date.now() - started} ms behind other AI work`);
    await other;

    // Too slow once (1.5 s limit in this test): the next lines don't ask at all for a while.
    aiDelay = 3000;
    aiAsked.length = 0;
    assertEquals(await aiWordReply("@Ann you have 12 gold.", CH), "@Ann you have 12 gold.");
    assertEquals(aiAsked.length, 1);
    const rested = rewordStats.rested;
    started = Date.now();
    aiDelay = 0;
    assertEquals(await aiWordReply("@Ann you have 12 gold.", CH), "@Ann you have 12 gold.");
    assert(Date.now() - started < 100);
    assertEquals(aiAsked.length, 1);
    assertEquals(rewordStats.rested, rested + 1);

    // Rest over: worded again.
    resetRewordRest();
    assertEquals(await aiWordReply("@Ann you have 12 gold.", CH), "@Ann Your purse holds 12 gold, friend.");
  },
});

Deno.test({
  name: "slow command replies are timed and logged with where the time went",
  ...opts,
  fn: async () => {
    reset("The bones clatter: your 1d20 lands on 14!");
    aiDelay = 1300; // over SLOW_REPLY_MS (1 s in this test), under the 1.5 s reword limit
    const before = { ...replyTimingStats };
    const command = () =>
      runRequestScope(async () => {
        setReplyInitiator({ userId: "u1", login: "bob", display: "Bob", broadcasterId: CH, command: "!roll" });
        await sendChatMessage("@Bob 🎲 you rolled 1d20 and got 14.", CH);
        await sendChatMessage("@Bob a second line isn't timed.", CH, [], { ai: false });
      });
    await command();
    assertEquals(replyTimingStats.replies, before.replies + 1);
    assertEquals(replyTimingStats.slow, before.slow + 1);
    const row = (await sqlite.execute("SELECT detail FROM monitor_events WHERE kind = 'slow_reply' ORDER BY id DESC LIMIT 1")).rows[0] as any;
    assert(row, "slow_reply logged");
    assert(/^2002 !roll \d+ ms: AI wording 1[23]\d\d ms, chat pace \d+ ms, Twitch \d+ ms, other \d+ ms$/.test(String(row.detail)), String(row.detail));

    // Rewording off: the same command is quick and isn't logged.
    setRewordEnabled(false);
    await command();
    assertEquals(replyTimingStats.replies, before.replies + 2);
    assertEquals(replyTimingStats.slow, before.slow + 1);
  },
});
