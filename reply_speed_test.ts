// A plain !command answers straight away even when the AI is slow: the
// whole EventSub path (signature, moderation, handlers, nicknames, send)
// with the AI Pool stubbed at 5 s a reply. Rewording is off by default
// (ai_voice.ts), so nothing waits for the AI.
// deno test -A reply_speed_test.ts

import { assert } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");
const SECRET = "eventsub-test-secret-0123";
Deno.env.set("EVENTSUB_SECRET", SECRET);
for (const k of ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET"]) Deno.env.set(k, "test");
Deno.env.set("TWITCH_BOT_ID", "999");

const sent: { at: number; text: string }[] = [];
let aiAsked = 0;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/helix/chat/messages")) {
    sent.push({ at: Date.now(), text: JSON.parse(String(init?.body ?? "{}")).message ?? "" });
    return Response.json({ data: [{ message_id: "m", is_sent: true }] });
  }
  if (url.startsWith("http://ai.test/")) {
    aiAsked++;
    await new Promise((r) => setTimeout(r, 5000));
    return Response.json({ choices: [{ message: { content: "Slow words." } }] });
  }
  if (url.includes("oauth2/token")) return Response.json({ access_token: "t", expires_in: 3600, token_type: "bearer" });
  return Response.json({ data: [] });
}) as typeof fetch;

const { default: handler } = await import("./main.ts");
const { setAiOverride } = await import("./openai.ts");
const { loadAiSettings } = await import("./ai_model.ts");
const { sqlite } = await import("./sqlite.ts");
await handler(new Request("http://gs.test/healthz")); // builds the schema
await loadAiSettings();
setAiOverride({ baseUrl: "http://ai.test/v1", model: "qwen3.5-35b-a3b", apiKey: "" });
await sqlite.execute(
  "INSERT OR REPLACE INTO broadcasters (broadcaster_id, login, display_name, connected, is_live, stream_status_subscribed) VALUES ('100', 'chan', 'Chan', 1, 1, 1)",
);

async function chat(text: string, user: string) {
  const body = JSON.stringify({
    subscription: { type: "channel.chat.message" },
    event: {
      broadcaster_user_id: "100", chatter_user_id: `id-${user}`, chatter_user_login: user, chatter_user_name: user,
      message_id: crypto.randomUUID(), message: { text, fragments: [{ type: "text", text }] }, badges: [],
    },
  });
  const id = crypto.randomUUID();
  const ts = new Date().toISOString();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(id + ts + body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await handler(new Request("http://gs.test/eventsub", {
    method: "POST",
    body,
    headers: {
      "Twitch-Eventsub-Message-Id": id, "Twitch-Eventsub-Message-Timestamp": ts,
      "Twitch-Eventsub-Message-Signature": `sha256=${sig}`, "Twitch-Eventsub-Message-Type": "notification",
    },
  }));
}

async function firstReplyMs(text: string, user: string): Promise<number> {
  sent.length = 0;
  const started = Date.now();
  await chat(text, user);
  while (!sent.length && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 10));
  return sent.length ? sent[0].at - started : Infinity;
}

Deno.test({
  name: "plain commands answer in well under a second while the AI takes 5 s",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    for (const [i, cmd] of ["!help", "!gold", "!ai"].entries()) {
      const ms = await firstReplyMs(cmd, `viewer${i}`);
      assert(ms < 1000, `${cmd} took ${ms} ms`);
    }
    assert(aiAsked === 0, `asked the AI ${aiAsked} times`);
  },
});
