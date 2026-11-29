// How long GuildScribe takes to answer a !command, so slow replies show up.
//
// Every request (main.ts runRequestScope, whisper.ts) starts a clock when
// it begins. twitch.ts adds to it the time spent on the AI wording the line
// (ai_voice.ts), waiting for the channel's chat slot (Twitch's send pace)
// and posting to Twitch, and calls noteReplySent() once the first reply to
// a !command is posted. That reply's time goes into the counts on /admin/ai,
// and one slower than SLOW_REPLY_MS (default 3 s) is logged on the console
// and on /admin/logs as slow_reply, with where the time went:
//   "100 !help 5024 ms: AI wording 5009 ms, chat pace 0 ms, Twitch 15 ms, other 0 ms"
// "other" is everything else: the command's own work, including its own
// AI call for the commands that are AI on purpose (!haggle, !askme, NPCs).

import { getReplyInitiator, replyClock } from "./whisper.ts";
import { recordMonitorEvent } from "./db.ts";

export const SLOW_REPLY_MS = Math.max(250, Number(Deno.env.get("SLOW_REPLY_MS") ?? "3000"));
const KEEP = 50;

export const replyTimingStats = { replies: 0, slow: 0, totalMs: 0, slowestMs: 0, slowestCommand: "", recent: [] as number[] };

/** Adds `ms` to one part of this request's reply clock (no-op outside a request or after its first reply). */
export function addReplyTime(part: "ai" | "queue" | "twitch", ms: number) {
  const c = replyClock();
  if (c && !c.done) c[part] += Math.max(0, ms);
}

/** The line for one reply's timing. */
export function describeReplyTiming(totalMs: number, c: { ai: number; queue: number; twitch: number }): string {
  const other = Math.max(0, totalMs - c.ai - c.queue - c.twitch);
  return `${totalMs} ms: AI wording ${c.ai} ms, chat pace ${c.queue} ms, Twitch ${c.twitch} ms, other ${other} ms`;
}

/** twitch.ts: a reply was posted. Counts the first reply to a !command. */
export function noteReplySent(broadcasterId: string) {
  const c = replyClock();
  const who = getReplyInitiator();
  if (!c || c.done || !who) return;
  c.done = true;
  const total = Date.now() - c.startedAt;
  const s = replyTimingStats;
  s.replies++;
  s.totalMs += total;
  s.recent.push(total);
  if (s.recent.length > KEEP) s.recent.shift();
  if (total > s.slowestMs) {
    s.slowestMs = total;
    s.slowestCommand = who.command ?? "";
  }
  if (total <= SLOW_REPLY_MS) return;
  s.slow++;
  const line = `${broadcasterId} ${who.command || "reply"} ${describeReplyTiming(total, c)}`;
  console.log(`slow reply: ${line}`);
  recordMonitorEvent("slow_reply", line).catch(() => {});
}

/** The middle of the last KEEP replies' times, in ms (0 when none yet). */
export function medianReplyMs(): number {
  const r = [...replyTimingStats.recent].sort((a, b) => a - b);
  return r.length ? r[Math.floor(r.length / 2)] : 0;
}
