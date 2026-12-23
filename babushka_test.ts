// Tests for the @-mention babushka (babushka.ts) and the recent-chat buffer
// she reads (chat_context.ts), against a throwaway database with Twitch and
// the AI stubbed.
// deno test -A babushka_test.ts

import { assert, assertEquals } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");
Deno.env.set("MENTION_REPLY_USER_COOLDOWN_S", "0");
Deno.env.set("MENTION_REPLY_CHANNEL_COOLDOWN_S", "0");
Deno.env.set("TWITCH_BOT_LOGIN", "guildscribebot");
for (const k of ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET", "TWITCH_BOT_ID"]) Deno.env.set(k, "test");

// Twitch: chat messages land in `sent`; the channel is playing Baldur's
// Gate 3. The AI (http://ai.test/v1): each request lands in `aiAsked` and
// gets the next of `answers` (a number = that HTTP status).
const sent: string[] = [];
const aiAsked: any[] = [];
let answers: (string | number)[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/helix/chat/messages")) {
    sent.push(JSON.parse(String(init?.body ?? "{}")).message ?? "");
    return Response.json({ data: [{ message_id: "m", is_sent: true }] });
  }
  if (url.includes("/helix/channels?")) {
    return Response.json({ data: [{ game_name: "Baldur's Gate 3", title: "Act 2 or bust" }] });
  }
  if (url.startsWith("http://ai.test/")) {
    aiAsked.push(JSON.parse(String(init?.body ?? "{}")));
    const a = answers.shift() ?? "";
    if (typeof a === "number") return new Response("nope", { status: a });
    return Response.json({ choices: [{ message: { content: a }, finish_reason: "stop" }] });
  }
  if (url.includes("oauth2/token")) return Response.json({ access_token: "t", expires_in: 3600, token_type: "bearer" });
  return Response.json({ data: [] });
}) as typeof fetch;

const { babushkaStats, buildMessages, cannedReply, deNyet, echoOf, plainWords, fallbackLines, isRepeatReply, messageKind, maybeReplyToMention, openerOf, resetBabushka, rinPromptLine } = await import("./babushka.ts");
const { clearChatLines, noteChatLine, recentChatLines } = await import("./chat_context.ts");
const { setAiEnabled, setAiOverride } = await import("./openai.ts");
const { ensureTables } = await import("./db_schema.ts");
await ensureTables();
setAiOverride({ baseUrl: "http://ai.test/v1", model: "qwen3.5-35b-a3b", apiKey: "" });

const CH = "3003";
function reset(...next: (string | number)[]) {
  sent.length = 0;
  aiAsked.length = 0;
  answers = next;
  setAiEnabled(true);
}
const opts = { sanitizeResources: false, sanitizeOps: false };
const lastUserLine = (body: any) => String(body.messages.at(-1).content);

Deno.test("chat context: keeps viewers' lines, skips commands, forgets old ones", () => {
  clearChatLines();
  const t = Date.now();
  noteChatLine("c1", "Old", "Old", "way back", t - 11 * 60_000);
  noteChatLine("c1", "Ann", "Ann", "that boss nearly wiped us", t - 1000);
  noteChatLine("c1", "Bob", "Bob", "!roll 1d20", t - 900);
  noteChatLine("c1", "Cid", "Cid", "  shadowheart   best  ", t - 800);
  noteChatLine("c2", "Dee", "Dee", "other channel", t);
  assertEquals(recentChatLines("c1", { now: t }).map((l) => `${l.display}: ${l.text}`), ["Ann: that boss nearly wiped us", "Cid: shadowheart best"]);
  assertEquals(recentChatLines("c1", { now: t, max: 1 }).map((l) => l.display), ["Cid"]);
  for (let i = 0; i < 50; i++) noteChatLine("c3", "X", "X", `line ${i}`, t);
  assertEquals(recentChatLines("c3", { now: t }).length, 30);
});

Deno.test("the prompt: one system message, the stream, recent chat, her openers and the line she answers", () => {
  const msgs = buildMessages({
    system: "SYS",
    history: [
      { role: "user", content: "Ann: hi babushka" },
      { role: "assistant", content: "Nu, hello devochka. You eat today?" },
    ],
    display: "Bob",
    message: "is Karlach a good pick?",
    chat: [{ display: "Cid", text: "we just reached act 2" }],
    stream: { gameName: "Baldur's Gate 3", title: "Act 2 or bust" },
  });
  assertEquals(msgs.filter((m) => m.role === "system").length, 1);
  assertEquals(msgs[0], { role: "system", content: "SYS" });
  assertEquals(msgs.length, 4);
  const last = msgs.at(-1)!;
  assertEquals(last.role, "user");
  assert(last.content.includes(`playing Baldur's Gate 3, titled "Act 2 or bust"`), last.content);
  assert(last.content.includes("Cid: we just reached act 2"), last.content);
  assert(last.content.includes(`"Nu, hello devochka"`), last.content);
  assert(last.content.endsWith("Bob: is Karlach a good pick?"), last.content);
  // No stream, no chat, no history: just the line.
  const bare = buildMessages({ system: "SYS", history: [], display: "Bob", message: "", chat: [], stream: null });
  assertEquals(bare.length, 2);
  assertEquals(bare[1].content, "[Bob tags you and says:]\nBob: (just tagged you and said nothing)");
  assertEquals(openerOf("  Ay-yay-yay,   malchik! You again?"), "Ay-yay-yay, malchik! You");
});

Deno.test("a repeat of an earlier reply or a canned line counts as a parrot", () => {
  const earlier = ["Da, dragon is just big lizard with attitude. Like my cousin Olga."];
  assert(isRepeatReply("Da, dragon is just big lizard with attitude. Like my cousin Olga!", earlier));
  assert(isRepeatReply("Is good you talk to babushka. Nobody else calls anymore.", []));
  assert(!isRepeatReply("Karlach? Da, strong girl, hot temper. Good pick, unlike your haircut.", earlier));
});

Deno.test({
  name: "she answers with the AI's words, seeing the room, and remembers the exchange",
  ...opts,
  fn: async () => {
    resetBabushka();
    clearChatLines();
    noteChatLine(CH, "cid", "Cid", "we just reached act 2");
    noteChatLine(CH, "bob", "Bob", "@GuildScribeBot is Karlach a good pick?");
    reset("Karlach? Da, strong girl, hot engine. Good pick for act 2, malchik.");
    assert(await maybeReplyToMention("@GuildScribeBot is Karlach a good pick?", "bob", "Bob", CH, false));
    assertEquals(sent, ["@Bob Karlach? Da, strong girl, hot engine. Good pick for act 2, malchik."]);
    assertEquals(aiAsked.length, 1);
    const line = lastUserLine(aiAsked[0]);
    assert(line.includes("Baldur's Gate 3"), line);
    assert(line.includes("Cid: we just reached act 2"), line);
    // The line she's answering is there once, at the end, not also as "chat".
    assertEquals(line.split("is Karlach a good pick?").length, 2, line);
    assert(line.endsWith("Bob: is Karlach a good pick?"), line);
    assertEquals(aiAsked[0].chat_template_kwargs, { enable_thinking: false });

    // Next time she has the exchange in memory and is told how she opened.
    reset("Act 2 is dark place. Bring torch and snacks, Ann.");
    await maybeReplyToMention("@GuildScribeBot any tips for act 2?", "ann", "Ann", CH, false);
    const msgs = aiAsked[0].messages;
    assertEquals(msgs[1], { role: "user", content: "Bob: is Karlach a good pick?" });
    assertEquals(msgs[2].role, "assistant");
    assert(lastUserLine(aiAsked[0]).includes(`"Karlach? Da, strong"`), lastUserLine(aiAsked[0]));
    assertEquals(babushkaStats.ai, 2);
  },
});

Deno.test({
  name: "a garbled or repeated reply gets one more try",
  ...opts,
  fn: async () => {
    resetBabushka();
    clearChatLines();
    reset("/".repeat(80), "Mimic? Is chest with teeth. Like my mother-in-law's purse.");
    await maybeReplyToMention("@GuildScribeBot what is a mimic", "bob", "Bob", CH, false);
    assertEquals(aiAsked.length, 2);
    assert(lastUserLine(aiAsked[1]).includes("first try didn't answer"), lastUserLine(aiAsked[1]));
    assertEquals(sent, ["@Bob Mimic? Is chest with teeth. Like my mother-in-law's purse."]);
    assertEquals(babushkaStats.retried, 1);

    // Parroting what she just said counts too.
    reset("Mimic? Is chest with teeth. Like my mother-in-law's purse.", "So, you ask twice? Same chest, same teeth, malchik.");
    await maybeReplyToMention("@GuildScribeBot mimic again?", "bob", "Bob", CH, false);
    assertEquals(aiAsked.length, 2);
    assertEquals(sent, ["@Bob So, you ask twice? Same chest, same teeth, malchik."]);
  },
});

Deno.test({
  name: "AI down or off: a canned grumble, and it stays out of her memory",
  ...opts,
  fn: async () => {
    resetBabushka();
    clearChatLines();
    reset(401); // a real failure (500s count as busy and are asked again)
    await maybeReplyToMention("@GuildScribeBot hello", "bob", "Bob", CH, false);
    assertEquals(sent.length, 1);
    assert(sent[0].startsWith("@Bob "));
    assertEquals(babushkaStats.canned, 1);
    assertEquals(babushkaStats.failed, 1);
    const canned = sent[0].slice("@Bob ".length);

    reset("Hello again, Bob. Still no hat, I see.");
    await maybeReplyToMention("@GuildScribeBot hello again", "bob", "Bob", CH, false);
    const msgs = aiAsked[0].messages;
    assertEquals(msgs.length, 2); // system + this line: no canned exchange before it
    assert(!JSON.stringify(msgs).includes(canned));

    reset("never sent");
    setAiEnabled(false);
    await maybeReplyToMention("@GuildScribeBot you there?", "bob", "Bob", CH, false);
    assertEquals(aiAsked.length, 0);
    assertEquals(sent.length, 1);
    setAiEnabled(true);
  },
});

Deno.test("commands and messages that don't tag her are left alone", async () => {
  reset("x");
  assertEquals(await maybeReplyToMention("!roll @GuildScribeBot", "bob", "Bob", CH, false), false);
  assertEquals(await maybeReplyToMention("hello chat", "bob", "Bob", CH, false), false);
  assertEquals(aiAsked.length, 0);
});

Deno.test("she says no, never nyet, and her canned lines never brush anyone off", () => {
  assertEquals(deNyet("Nyet, malchik. nyet! NYET. Nyetwork stays."), "No, malchik. no! NO. Nyetwork stays.");
  for (const line of fallbackLines()) {
    assert(!/nyet/i.test(line), line);
    assert(!/ask (me )?(again )?later|i am busy|go away|ignore|never is also good|whatever it is/i.test(line), line);
  }
});

Deno.test({
  name: "an AI reply that says nyet goes out with no",
  ...opts,
  fn: async () => {
    resetBabushka();
    clearChatLines();
    reset("Nyet, malchik, goblins are not friends. Nyet!");
    await maybeReplyToMention("@GuildScribeBot are goblins friends?", "bob", "Bob", CH, false);
    assertEquals(sent, ["@Bob No, malchik, goblins are not friends. No!"]);
    assert(!JSON.stringify(aiAsked[0].messages[0]).includes("(da, nyet"));
  },
});

Deno.test({
  name: "a busy AI is not asked again: the shared AI Pool is left for Rosin and a canned line goes out",
  ...opts,
  fn: async () => {
    resetBabushka();
    clearChatLines();
    reset(503, "never asked");
    await maybeReplyToMention("@GuildScribeBot Let's raise a mug for those who miss their turns at the bar!", "rosinhost", "RosinHost", CH, false);
    assertEquals(aiAsked.length, 1);
    assertEquals(sent.length, 1);
    assert(sent[0].startsWith("@RosinHost "), sent[0]);
    assert(!sent[0].includes("never asked"));
    assertEquals(babushkaStats.busy, 1);
    assertEquals(babushkaStats.canned, 1);
  },
});

Deno.test("canned lines fit the message, echo the viewer's words and don't repeat", () => {
  resetBabushka();
  assertEquals(messageKind("Hello babushka, it is a joy to have you here!"), "greeting");
  assertEquals(messageKind("Oh, a fine question! What's on your mind today?"), "question");
  assertEquals(messageKind("Let's raise a mug for those who miss their turns"), "comment");
  assertEquals(echoOf("Oh, a fine question! I'd say our stream is stew. What's on your mind today?"), "What's on your mind today");
  assertEquals(echoOf("see https://x.test and @Bob 🎉🎉"), "see and");
  assertEquals(echoOf("🎉🎉🎉"), "");
  const q = "Oh, a fine question! What's on your mind today?";
  const seen = new Set<string>();
  for (let i = 0; i < 24; i++) {
    const line = cannedReply("ch-x", q);
    assert(!seen.has(line), `repeated: ${line}`);
    seen.add(line);
    assert(!/nyet|\{echo\}/i.test(line), line);
  }
  // Questions mostly get a question line that quotes them.
  const quoting = [...seen].filter((l) => l.includes("What's on your mind today")).length;
  assert(quoting >= 6, `only ${quoting} quoted the question`);
  // Nothing to echo: no empty quotes.
  for (let i = 0; i < 10; i++) assert(!cannedReply("ch-y", "🎉🎉🎉 ?").includes(`""`));
});

Deno.test("she says no and pancakes, never nu or bliny, whole words only", () => {
  assertEquals(plainWords("Nu, malchik, eat bliny. NU! BLINY! nu? Blini too."), "No, malchik, eat pancakes. NO! PANCAKES! no? Pancakes too.");
  assertEquals(plainWords("Nuts, nuance, menu, gnu, Blinyard and nu-metal stay."), "Nuts, nuance, menu, gnu, Blinyard and no-metal stay.");
  for (const line of fallbackLines()) assert(!/(?<![\p{L}'])(?:nu|bliny|blini|nyet)(?![\p{L}'])/iu.test(line), line);
});

Deno.test({
  name: "an AI reply with nu and bliny goes out with no and pancakes",
  ...opts,
  fn: async () => {
    resetBabushka();
    clearChatLines();
    reset("Nu, malchik, you want bliny? First wash hands.");
    await maybeReplyToMention("@GuildScribeBot can I have a snack?", "bob", "Bob", CH, false);
    assertEquals(sent, ["@Bob No, malchik, you want pancakes? First wash hands."]);
    const system = String(aiAsked[0].messages[0].content);
    assert(!/\(da, nu|bliny\)/.test(system), system);
  },
});

Deno.test("Rin: only RinKaneko or Rin's name brings up the unspoken thing", () => {
  assert(rinPromptLine("RinKaneko", ["hello"]));
  for (const t of ["who is Rin?", "RINKANEKO is here", "ask @RinKaneko", "Rin's tea", "Rin Kaneko: hi"]) assert(rinPromptLine("bob", [t]), t);
  for (const t of ["a ring of rings", "Karin and Rinna", "rinse it", "drinking", ""]) assertEquals(rinPromptLine("bob", [t]), "", t);
  assertEquals(rinPromptLine("rin_other", ["hello"]), "");
});

Deno.test({
  name: "Rin: she is told about it when Rin talks to her, and not otherwise",
  ...opts,
  fn: async () => {
    const ask = async (login: string, display: string, text: string) => {
      resetBabushka();
      clearChatLines();
      reset("Tea is where you left it.");
      await maybeReplyToMention(`@GuildScribeBot ${text}`, login, display, CH, false);
      return String(aiAsked[0].messages[0].content);
    };
    assert((await ask("rinkaneko", "RinKaneko", "good evening")).includes("unspoken understanding"));
    assert((await ask("bob", "Bob", "how do you know Rin?")).includes("unspoken understanding"));
    assert(!(await ask("bob", "Bob", "good evening")).includes("unspoken understanding"));
  },
});
