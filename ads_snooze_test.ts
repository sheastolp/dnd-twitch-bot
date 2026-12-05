import { assertEquals } from "jsr:@std/assert@1";
import { handleSnoozeCommand, parseTwitchTime, type SnoozeDeps, snoozeReply } from "./ads.ts";
import type { AdSnoozeResult } from "./twitch.ts";

const NOW = 1_800_000_000_000;
const secs = (ms: number) => String(Math.floor(ms / 1000));
const RECONNECT = "the broadcaster needs to reconnect";

function deps(over: Partial<SnoozeDeps> = {}, sent: string[] = []): SnoozeDeps {
  return {
    send: async (t) => { sent.push(t); },
    hasCustomCommand: async () => false,
    isLive: async () => true,
    token: async () => "tok",
    snooze: async () => ({ status: 200, snoozeCount: 2, snoozeRefreshAt: "", nextAdAt: secs(Date.now() + 9 * 60_000) }),
    schedule: async () => null,
    ...over,
  };
}

Deno.test("parseTwitchTime: Unix seconds, ms and RFC3339", () => {
  assertEquals(parseTwitchTime("1800000000"), 1_800_000_000_000);
  assertEquals(parseTwitchTime("1800000000000"), 1_800_000_000_000);
  assertEquals(parseTwitchTime("2027-01-15T08:00:00Z"), Date.parse("2027-01-15T08:00:00Z"));
  assertEquals(parseTwitchTime(""), 0);
  assertEquals(parseTwitchTime("nope"), 0);
});

Deno.test("snoozeReply: success, last snooze, errors", () => {
  const ok: AdSnoozeResult = { status: 200, snoozeCount: 2, snoozeRefreshAt: secs(NOW + 30 * 60_000), nextAdAt: secs(NOW + 8 * 60_000) };
  assertEquals(snoozeReply("Mod", ok, null, RECONNECT, NOW), "@Mod 📺 Ad snoozed 5 min. Next ad in ~8 min. 2 snoozes left.");
  assertEquals(
    snoozeReply("Mod", { ...ok, snoozeCount: 0 }, null, RECONNECT, NOW),
    "@Mod 📺 Ad snoozed 5 min. Next ad in ~8 min. That was the last snooze — another one comes in ~30 min.",
  );
  assertEquals(snoozeReply("Mod", { ...ok, status: 400 }, null, RECONNECT, NOW), "@Mod 📺 No ad is scheduled right now, so there's nothing to snooze.");
  assertEquals(snoozeReply("Mod", { ...ok, status: 401 }, null, RECONNECT, NOW), `@Mod 📺 I can't snooze ads yet — ${RECONNECT}.`);
  // 429 with no snoozes left vs Twitch busy.
  const none = { snoozeCount: 0, snoozeRefreshAt: secs(NOW + 20 * 60_000), nextAdAt: secs(NOW + 4 * 60_000), lastAdAt: "", durationSeconds: 90, prerollFreeTime: 0 };
  assertEquals(
    snoozeReply("Mod", { ...ok, status: 429 }, none, RECONNECT, NOW),
    "@Mod 📺 No snoozes left. Next ad in ~4 min. Another snooze comes in ~20 min.",
  );
  assertEquals(snoozeReply("Mod", { ...ok, status: 429 }, { ...none, snoozeCount: 1 }, RECONNECT, NOW).includes("try !snooze again"), true);
  assertEquals(snoozeReply("Mod", { ...ok, status: 0 }, null, RECONNECT, NOW), "@Mod 📺 Twitch didn't snooze the ad — try again shortly.");
});

Deno.test("!snooze: who may use it and when", async () => {
  assertEquals(await handleSnoozeCommand("!snoozed", "V", "b1", true, "https://x", deps()), false);
  // A channel's own !snooze wins.
  assertEquals(await handleSnoozeCommand("!snooze", "V", "b1", true, "https://x", deps({ hasCustomCommand: async () => true })), false);

  let calls = 0;
  const counting = { snooze: async () => { calls++; return { status: 200, snoozeCount: 1, snoozeRefreshAt: "", nextAdAt: "" }; } };
  let sent: string[] = [];
  assertEquals(await handleSnoozeCommand("!snooze", "Viewer", "b1", false, "https://x", deps(counting, sent)), true);
  assertEquals(sent[0], "@Viewer only the broadcaster or a moderator can use !snooze.");
  assertEquals(calls, 0);

  sent = [];
  await handleSnoozeCommand("!snooze", "Mod", "b1", true, "https://x", deps({ ...counting, isLive: async () => false }, sent));
  assertEquals(sent[0], "@Mod 📺 The stream isn't live, so there's no ad to snooze.");
  sent = [];
  await handleSnoozeCommand("!SNOOZE", "Mod", "b1", true, "https://x", deps({ ...counting, token: async () => null }, sent));
  assertEquals(sent[0], "@Mod 📺 I can't snooze ads yet — the broadcaster needs to reconnect at https://x/connect and approve the new permissions.");
  assertEquals(calls, 0);

  sent = [];
  await handleSnoozeCommand(" !snooze ", "Mod", "b1", true, "https://x", deps({}, sent));
  assertEquals(sent[0], "@Mod 📺 Ad snoozed 5 min. Next ad in ~9 min. 2 snoozes left.");
});

Deno.test("dashboard card asks for a reconnect only when !snooze isn't granted", async () => {
  const { renderChannelStatusCard } = await import("./channel_status.ts");
  const base = {
    broadcasterId: "b1", name: "Tester", health: "ok" as const, connected: true, connectedAt: Date.now(),
    disconnectedAt: null, disconnectReason: null, enabled: true, blocked: false, isLive: false, hasToken: true,
    missingScopes: [] as Array<{ scope: string; feature: string }>, missingSubscriptions: [],
  };
  const granted = renderChannelStatusCard(base, "/connect");
  assertEquals(granted.includes("!snooze"), false);
  assertEquals(granted.includes("Reconnect channel"), false);
  const missing = renderChannelStatusCard({ ...base, missingScopes: [{ scope: "channel:manage:ads", feature: "!snooze" }] }, "/connect");
  assertEquals(missing.includes("Reconnect to turn on <code>!snooze</code>"), true);
  assertEquals(missing.includes('href="/connect"'), true);
  // Other optional permissions alone don't add the line.
  const clipsOnly = renderChannelStatusCard({ ...base, missingScopes: [{ scope: "clips:edit", feature: "!clip" }] }, "/connect");
  assertEquals(clipsOnly.includes("Reconnect channel"), false);
});
