// What viewers said in chat lately, per channel, so an AI reply can follow
// the conversation instead of answering one line in a vacuum (the @-mention
// babushka, babushka.ts). In memory only, like chat_pace.ts: the always-on
// process sees every chat message, and after a restart it simply starts over.
//
// main.ts notes every viewer chat message here (bots' messages, GuildScribe's
// own included, never get this far). "!commands" are skipped: they're
// instructions to bots, not conversation.

export const CONTEXT_MAX_LINES = 30; // kept per channel
export const CONTEXT_MAX_AGE_MS = 10 * 60_000;
const MAX_LINE_LEN = 200;

export type ChatLine = { at: number; login: string; display: string; text: string };

const lines = new Map<string, ChatLine[]>();

/** Notes one viewer chat message in this channel. */
export function noteChatLine(broadcasterId: string, login: string, display: string, text: string, now = Date.now()) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!broadcasterId || !t || t.startsWith("!")) return;
  const list = lines.get(broadcasterId) ?? [];
  list.push({ at: now, login: login.toLowerCase(), display: display || login, text: t.length > MAX_LINE_LEN ? `${t.slice(0, MAX_LINE_LEN - 1)}…` : t });
  if (list.length > CONTEXT_MAX_LINES) list.splice(0, list.length - CONTEXT_MAX_LINES);
  lines.set(broadcasterId, list);
}

/** Up to `max` of this channel's chat lines from the last `withinMs`,
 * oldest first. */
export function recentChatLines(
  broadcasterId: string,
  opts: { max?: number; withinMs?: number; now?: number } = {},
): ChatLine[] {
  const now = opts.now ?? Date.now();
  const within = opts.withinMs ?? CONTEXT_MAX_AGE_MS;
  const list = (lines.get(broadcasterId) ?? []).filter((l) => now - l.at <= within && l.at <= now);
  return list.slice(-(opts.max ?? CONTEXT_MAX_LINES));
}

/** Test hook. */
export function clearChatLines() {
  lines.clear();
}
