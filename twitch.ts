// Twitch API helpers (tokens, chat, EventSub)

import { applyNicknames, getChannelNicknames, limitNameAppearances, lookupViewerNames, shortenNames } from "./mentions.ts";
import { MAX_LOOKUP_MESSAGE_LENGTH } from "./data.ts";
import { mentionAfterHealth, splitChatMessage } from "./utils.ts";
import { claimWhisperNotice, defer, forgetWhisperIntro, getBotUserToken, getReplyInitiator, LONG_REPLY_PARTS, panelReplies, replySummary, sendWhisperParts, setWhisperReplies, WHISPER_MAX, whisperIntroNeeded, whisperMode } from "./whisper.ts";
import { saveReplyPage } from "./replypages.ts";
import { recordMonitorEvent, sqlite } from "./db.ts";
import { aiWordReply, type RewordGuard } from "./ai_voice.ts";
import { addReplyTime, noteReplySent } from "./reply_timing.ts";

export const env = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
};

const CHAT_MAX = Math.min(MAX_LOOKUP_MESSAGE_LENGTH, 480);
// Rules need more parts than other lookups; spells use sendSpellSections separately.
const MAX_PARTS = 5;
const PART_DELAY_MS = 450;
// Twitch chat-send limits apply per channel, not bot-account-wide. With the
// bot modded in its channels, the applicable limit is 100 messages/30s
// (~300ms/message); default sits a little above that floor for safety.
// Each channel gets its own queue slot so a busy channel's duels/lookups
// never throttle chat sends in a different channel.
const GLOBAL_CHAT_MIN_INTERVAL_MS = Math.max(50, Number(Deno.env.get("CHAT_GLOBAL_MIN_INTERVAL_MS") ?? "320"));
const nextChatSendAtByChannel = new Map<string, number>();

async function waitForChatSlot(broadcasterId: string) {
  const now = Date.now();
  const nextAt = nextChatSendAtByChannel.get(broadcasterId) ?? 0;
  const wait = Math.max(0, nextAt - now);
  nextChatSendAtByChannel.set(broadcasterId, Math.max(now, nextAt) + GLOBAL_CHAT_MIN_INTERVAL_MS);
  if (wait) {
    await sleep(wait);
    addReplyTime("queue", wait);
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Cap + truncate parts so multi-message lookups always finish. */
function prepareParts(text: string, maxLen = CHAT_MAX, maxParts = MAX_PARTS): string[] {
  let parts = splitChatMessage(text, maxLen).map((p) => p.slice(0, maxLen));
  if (parts.length > maxParts) {
    parts = parts.slice(0, maxParts);
    const last = parts[parts.length - 1];
    parts[parts.length - 1] = last.slice(0, Math.max(0, maxLen - 12)).trimEnd() + " …(cut)";
  }
  return parts.filter((p) => p.length > 0);
}

/** Keep URL on the first chat part so it is never dropped. */
function preferLinkInFirstPart(parts: string[]): string[] {
  if (parts.length <= 1) return parts;
  const linkMatch = parts.join(" ").match(/https?:\/\/[^\s|]+/);
  if (!linkMatch) return parts;
  const link = linkMatch[0];
  if (parts[0].includes(link)) return parts;
  const prefix = `🔗 ${link} | `;
  let first = prefix + parts[0].replace(/🔗\s*https?:\/\/[^\s|]+\s*\|\s*/g, "");
  if (first.length > CHAT_MAX) first = first.slice(0, CHAT_MAX - 1) + "…";
  const rest = parts
    .slice(1)
    .map((p) => p.replace(link, "").replace(/\s*\|\s*$/g, "").trim())
    .filter(Boolean);
  return [first, ...rest];
}

/** The chatter this request is answering, as names to guard (login and
 * display name) — see limitNameAppearances. */
function initiatorNames(): string[] {
  const i = getReplyInitiator();
  return i ? [i.display, i.login] : [];
}

/** Logs a reply to someone's !command on their reply page (replypages.ts)
 * without making the reply wait. No-op outside a command. */
function logReply(broadcasterId: string, summary: string, detail = summary) {
  const i = getReplyInitiator();
  if (!i || i.broadcasterId !== broadcasterId || !detail.trim()) return;
  defer(saveReplyPage(broadcasterId, i.login, summary, detail));
}

/** Whisper mode (!whisperme, the channel's replies.mode, or a command sent
 * by whisper — whisper.ts): a reply addressed to the chatter whose command
 * this is ("@Name …") is whispered to them, without the @, instead of
 * posted. In mode "all" anything else is posted and also whispered to them.
 * Returns false — post in chat — unless the reply was whispered instead;
 * after a failed whisper the rest of this request's replies go to chat.
 * The first whisper to a viewer the channel whispers without their asking
 * (or a quiet or busy chat, in auto mode) starts with WHISPER_INTRO: why, and how
 * to get chat replies. */
async function whisperReplyInstead(text: string, broadcasterId: string, opts?: { log?: boolean; detail?: string; whisper?: boolean; summary?: string }): Promise<boolean> {
  const i = getReplyInitiator();
  const mode = whisperMode();
  if (!i || i.broadcasterId !== broadcasterId || opts?.whisper === false) return false;
  const panel = panelReplies();
  if (!mode && !panel) return false;
  const m = text.match(/^([^\w@]*)@([^\s,:!?.]+)[\s,:]*/);
  const addressed = !!m && [i.login, i.display].some((n) => n.toLowerCase() === m[2].toLowerCase());
  if (!addressed && mode !== "all" && !panel) return false;
  const body = (addressed ? m![1] + text.slice(m![0].length) : text).trim();
  if (!body) return false;
  if (panel) {
    // They're looking at the panel: it shows them everything (a long fight as
    // its summary), so nothing is whispered.
    panel.push(body.length > CHAT_MAX && opts?.summary ? opts.summary : body);
    if (!addressed || !mode) return false; // and chat still gets it
    if (opts?.log !== false) logReply(broadcasterId, body, opts?.detail ?? body);
    return true;
  }
  const intro = addressed ? await whisperIntroNeeded(i.userId) : null;
  const parts = splitChatMessage(body, WHISPER_MAX).filter((p) => p.trim());
  if (!(await sendWhisperParts(i.userId, intro ? [intro, ...parts] : parts))) {
    if (intro) await forgetWhisperIntro(i.userId);
    setWhisperReplies(false);
    return false;
  }
  if (!addressed) return false; // a copy: still posted for the rest of chat
  if (opts?.log !== false) logReply(broadcasterId, body, opts?.detail ?? body);
  await noteWhisperSent(broadcasterId);
  return true;
}

/** After whispering the chatter whose command this is, says so in chat once
 * per command ("📬 check your whispers"), so a whispered reply isn't mistaken
 * for no reply. Skipped for a command that itself came by whisper (mode
 * "all"): that viewer is already reading their whispers. */
export async function noteWhisperSent(broadcasterId: string) {
  const i = getReplyInitiator();
  if (!i || i.broadcasterId !== broadcasterId || whisperMode() === "all") return;
  if (!claimWhisperNotice()) return;
  await sendChatMessage(`@${i.display} 📬 I've whispered you my reply — check your whispers.`, broadcasterId, [], { whisper: false, log: false });
}

/** A !command's handler threw: tell the chatter instead of going silent.
 * Never throws. */
export async function notifyCommandFailed() {
  const i = getReplyInitiator();
  if (!i) return;
  try {
    await sendChatMessage(
      `@${i.display} ⚠️ Something went wrong running ${i.command || "that command"} — please try again in a moment.`,
      i.broadcasterId,
      [],
      { whisper: false, log: false },
    );
  } catch (_) { /* best effort */ }
}

// opts.log: false when the caller logs the reply as a whole itself (parts of
// a longer reply, or the summary of one already saved). opts.keepNames: leave
// real names alone (!nick list, which has to show who has which nickname, and
// redeem / sub / raid / follow announcements, which name people by username).
// opts.whisper: false when the caller already applied whisper mode to the
// reply as a whole. opts.ai: false when the line must go out word for word
// (the AI already wrote it, people wrote it, or it's part of a longer reply);
// otherwise the AI words it first (ai_voice.ts), canned line as fallback.
// opts.aiGuard: what the AI's wording must and must not name (!oracle's
// chosen option, and the options it didn't pick).
export async function sendChatMessage(text: string, broadcasterId: string, names: string[] = [], opts?: { log?: boolean; keepNames?: boolean; whisper?: boolean; ai?: boolean; aiGuard?: RewordGuard }) {
  if (opts?.ai !== false) text = await aiWordReply(text, broadcasterId, opts?.aiGuard);
  // A one-message response gets the same nicknames and 2-appearances-per-name
  // cap (mentions.ts); parts of a longer one were already handled as a whole.
  if (await whisperReplyInstead(text, broadcasterId, opts)) {
    noteReplySent(broadcasterId);
    return true;
  }
  const guard = [...names, ...initiatorNames()];
  // The token lookup (cached; at worst one query or one Twitch call) runs
  // alongside the nickname lookup instead of after it. Failures surface in
  // the try below, like any other send failure.
  const token = getAppToken();
  token.catch(() => {});
  const nicks = await getChannelNicknames(broadcasterId);
  // keepNames: names stay usernames, but a name repeated past the cap is
  // shortened to the viewer's nickname rather than a cut-down username.
  const message = limitNameAppearances(opts?.keepNames ? text.slice(0, 500) : applyNicknames(text.slice(0, 500), guard, nicks), guard, { nicks });
  if (!message.trim()) return true;
  try {
    await waitForChatSlot(broadcasterId);
    const send = async (token: string) =>
      fetch("https://api.twitch.tv/helix/chat/messages", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Client-Id": env("TWITCH_CLIENT_ID"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          broadcaster_id: broadcasterId,
          sender_id: env("TWITCH_BOT_ID"),
          message,
        }),
      });

    const postStarted = Date.now();
    let res = await send(await token);
    if (res.status === 401) {
      // Cached token was rejected (expired/revoked) — drop it and get a fresh one, once.
      invalidateAppToken();
      await waitForChatSlot(broadcasterId);
      res = await send(await getAppToken());
    }
    addReplyTime("twitch", Date.now() - postStarted);
    if (!res.ok && res.status !== 429) {
      console.error(`Twitch chat send failed: ${res.status}`);
    }
    // Brief backoff on rate limit so following parts can still send
    if (res.status === 429) {
      await sleep(1100);
      return false;
    }
    if (!res.ok) return false;
    // Twitch answers 200 even when it refuses to post the message (AutoMod,
    // channel settings, duplicate…): data[0].is_sent is false with a
    // drop_reason. Treat that as a failure and log why, so it shows up on
    // /admin/logs instead of the bot just going quiet.
    const body = await res.json().catch(() => null);
    const result = body?.data?.[0];
    if (result && result.is_sent === false) {
      const why = `${result.drop_reason?.code ?? "unknown"}: ${result.drop_reason?.message ?? ""}`;
      console.error(`Twitch dropped chat message (${why})`);
      await recordMonitorEvent("chat_message_dropped", `${broadcasterId} ${why} | ${message.slice(0, 200)}`).catch(() => {});
      return false;
    }
    if (opts?.log !== false) logReply(broadcasterId, message);
    noteReplySent(broadcasterId); // how long the command waited for it (reply_timing.ts)
    return true;
  } catch (err) {
    console.error("sendChatMessage failed", err);
    return false;
  }
}

/** Posts `text` as a chat announcement (the highlighted "Announcement" box)
 * from the bot account, via Helix Send Chat Announcement. Needs the bot's
 * user token with moderator:manage:announcements (/connect-bot) and the bot
 * modded in the channel; on any failure it's posted as a normal chat
 * message instead, so the notice still goes out. */
export async function sendChatAnnouncement(text: string, broadcasterId: string, color: "primary" | "blue" | "green" | "orange" | "purple" = "primary", opts?: { ai?: boolean }) {
  const message = (opts?.ai === false ? text : await aiWordReply(text, broadcasterId)).slice(0, 500);
  if (!message.trim()) return true;
  try {
    const send = (token: string) =>
      fetch(`https://api.twitch.tv/helix/chat/announcements?${new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: env("TWITCH_BOT_ID") })}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Client-Id": env("TWITCH_CLIENT_ID"), "Content-Type": "application/json" },
        body: JSON.stringify({ message, color }),
      });
    let token = await getBotUserToken();
    if (token) {
      await waitForChatSlot(broadcasterId);
      let res = await send(token);
      if (res.status === 401) {
        token = await getBotUserToken(true);
        if (token) res = await send(token);
      }
      if (res.ok) return true;
      const detail = (await res.text().catch(() => "")).slice(0, 200);
      await recordMonitorEvent("chat_announcement_failed", `${broadcasterId} ${res.status}: ${detail}`).catch(() => {});
    }
  } catch (err) {
    console.error("sendChatAnnouncement failed", err);
  }
  return await sendChatMessage(message, broadcasterId, [], { log: false, whisper: false, ai: false });
}

/** Sends one chat message as the broadcaster themself, not as GuildScribe:
 * `userToken` is the broadcaster's own token and must carry user:write:chat.
 * Used for voice Pokéball throws (pokeball.ts), which PokemonCommunityGame
 * has to see coming from the streamer. True once Twitch posted it. */
export async function sendChatMessageAsBroadcaster(userToken: string, broadcasterId: string, message: string): Promise<boolean> {
  try {
    const res = await fetch("https://api.twitch.tv/helix/chat/messages", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${userToken}`,
        "Client-Id": env("TWITCH_CLIENT_ID"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ broadcaster_id: broadcasterId, sender_id: broadcasterId, message: message.slice(0, 500) }),
    });
    if (!res.ok) {
      console.error(`Twitch chat send (as broadcaster) failed: ${res.status} ${await res.text().catch(() => "")}`);
      return false;
    }
    const result = (await res.json().catch(() => null))?.data?.[0];
    if (result && result.is_sent === false) {
      console.error(`Twitch dropped a message sent as the broadcaster: ${result.drop_reason?.message ?? result.drop_reason?.code ?? "no reason given"}`);
      return false;
    }
    return true;
  } catch (e) {
    console.error("Twitch chat send (as broadcaster) failed:", (e as Error).message);
    return false;
  }
}

export async function sendChatMessages(
  text: string,
  broadcasterId: string,
  // summary: the one chat message used in place of a long reply (see
  // summarizeLongReply) — fights pass fightSummary(...). detail: the full
  // output for the reply's /r/<id> page when it differs from `text` (fights
  // pass their uncut battle log).
  // ai: false sends it word for word (see sendChatMessage).
  opts?: { maxParts?: number; names?: string[]; summary?: string; detail?: string; ai?: boolean },
): Promise<boolean> {
  if (opts?.ai !== false) text = await aiWordReply(text, broadcasterId);
  const original = text;
  if (await whisperReplyInstead(text, broadcasterId, { detail: opts?.detail, summary: opts?.summary })) {
    noteReplySent(broadcasterId);
    return true;
  }
  const maxParts = opts?.maxParts ?? MAX_PARTS;
  // Battle logs shorten bare names; every name appears in full at most twice
  // per response. See mentions.ts.
  let displays = new Map<string, string>();
  const guard = [...(opts?.names ?? []), ...initiatorNames()];
  // Nicknames (!nick or automatic) apply to every reply (cached per channel, mentions.ts).
  const nicks = await getChannelNicknames(broadcasterId);
  if (opts?.names?.length) {
    // Battle logs: bare names -> one whole word of the display name ("Stoned").
    displays = await lookupViewerNames(broadcasterId, opts.names).catch(() => new Map<string, string>()); // fall back to the text's own names
    const lead = text.match(/^(?:[^\w@]*|(?:❤️|🖤)[^·]*· )@([A-Za-z0-9_]{1,25})\b/u)?.[1];
    if (lead) displays.set(lead.toLowerCase(), lead);
    text = shortenNames(text, opts.names, displays, nicks);
  }
  text = applyNicknames(text, guard, nicks);
  text = limitNameAppearances(text, guard, { displays, nicks });
  let parts = prepareParts(text, CHAT_MAX, maxParts);
  parts = preferLinkInFirstPart(parts);
  const summarized = await summarizeLongReply(text, opts?.detail ?? original, parts.length, broadcasterId, opts?.summary, opts?.names);
  if (summarized !== null) return summarized;
  // True only when every part was posted (callers may send a fallback).
  let allSent = true;
  if (parts.length > 1) logReply(broadcasterId, parts.join(" "), opts?.detail ?? parts.join(" "));
  const log = parts.length === 1;
  for (let i = 0; i < parts.length; i++) {
    let ok = await sendChatMessage(parts[i], broadcasterId, [], { log, whisper: false, ai: false });
    if (!ok && i < parts.length - 1) {
      await sleep(700);
      ok = await sendChatMessage(parts[i], broadcasterId, [], { log, whisper: false, ai: false });
    }
    if (!ok) allSent = false;
    if (i < parts.length - 1) await sleep(PART_DELAY_MS);
  }
  return allSent;
}

/** Anything that would take LONG_REPLY_PARTS+ chat messages becomes one chat
 * message: a short summary ending in a link to a page with the full output
 * (replypages.ts). A reply to someone's !command is also whispered to them
 * in full when the bot has whisper access (whisper.ts). Returns null — send
 * in chat as usual — when it doesn't apply or the detail page can't be
 * saved; otherwise whether Twitch actually posted the summary. */
async function summarizeLongReply(
  text: string,
  detail: string,
  chatParts: number,
  broadcasterId: string,
  summary?: string,
  names: string[] = [],
): Promise<boolean | null> {
  if (chatParts < LONG_REPLY_PARTS) return null;
  const found = getReplyInitiator();
  const initiator = found?.broadcasterId === broadcasterId ? found : undefined;
  let line = summary
    ? (initiator ? mentionAfterHealth(summary, initiator.display) : summary)
    : replySummary(initiator?.display, text);
  // Keep a link the reply exists to deliver (!guide, !dashboard, map pages…)
  // even when the summary is cut before it.
  const replyLink = text.match(/https?:\/\/[^\s|]+/)?.[0];
  if (replyLink && !line.includes(replyLink)) line += ` 🔗 ${replyLink}`;
  let link: string;
  try {
    // One page per viewer: whoever ran the command, else whoever the reply
    // is addressed to (autohunt reports…), else the channel's shared page.
    const owner = initiator?.login || text.match(/^\W*@([A-Za-z0-9_]{1,25})\b/)?.[1];
    link = await saveReplyPage(broadcasterId, owner, line, detail);
  } catch (err) {
    console.error("saveReplyPage failed", err);
    return null;
  }
  const tail = ` 📜 Full ${summary ? "battle log" : "reply"}: ${link}`;
  const head = line.length + tail.length > CHAT_MAX ? line.slice(0, CHAT_MAX - tail.length - 1).trimEnd() + "…" : line;
  const posted = await sendChatMessage(head + tail, broadcasterId, names, { log: false, whisper: false, ai: false });
  // Bonus copy by whisper; silently skipped until /connect-bot is done. In
  // whisper mode "all" the full reply was already whispered.
  if (initiator && whisperMode() !== "all" && !panelReplies()) await sendWhisperParts(initiator.userId, splitChatMessage(text, WHISPER_MAX).filter((p) => p.trim()));
  return posted;
}

export async function sendSpellSections(sections: string[], display: string, broadcasterId: string) {
  // Flatten sections into a limited stream of chat parts (avoid dropping mid-spell)
  const combined: string[] = [];
  for (const section of sections) {
    combined.push(...prepareParts(`@${display} ${section}`, CHAT_MAX, 3));
  }
  const full = sections.join(" | ");
  if (await whisperReplyInstead(`@${display} ${full}`, broadcasterId)) return;
  if (await summarizeLongReply(full, full, combined.length, broadcasterId)) return;
  const parts = combined.slice(0, MAX_PARTS);
  if (combined.length > MAX_PARTS && parts.length) {
    parts[parts.length - 1] =
      parts[parts.length - 1].slice(0, Math.max(0, CHAT_MAX - 12)).trimEnd() + " …(cut)";
  }
  const seen = new Map<string, number>(); // 2-appearances-per-name cap across all parts
  const guard = [display, ...initiatorNames()];
  logReply(broadcasterId, parts.join(" "), full);
  for (let i = 0; i < parts.length; i++) {
    await sendChatMessage(limitNameAppearances(parts[i], guard, { seen }), broadcasterId, guard, { log: false, whisper: false, ai: false });
    if (i < parts.length - 1) await sleep(PART_DELAY_MS);
  }
}

/** A Twitch user's id from their login, via Helix Get Users (app token). */
export async function getUserIdByLogin(login: string): Promise<string | null> {
  const res = await fetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`, {
    headers: { Authorization: `Bearer ${await getAppToken()}`, "Client-Id": env("TWITCH_CLIENT_ID") },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.data?.[0]?.id ? String(data.data[0].id) : null;
}

export type BanResult = { ok: true } | { ok: false; status: number; message: string };

/** Bans a user via Helix Ban User — permanently, or as a timeout when
 * `durationSeconds` is given (1 s – 2 weeks; see automod.ts).
 * Needs a *user* access token — not the app token used for chat sends —
 * belonging to `moderatorId`, a moderator (or the broadcaster) of the
 * channel, with the moderator:manage:banned_users scope. See autoban.ts. */
export async function banChatUser(
  userAccessToken: string,
  broadcasterId: string,
  moderatorId: string,
  targetUserId: string,
  reason: string,
  durationSeconds?: number,
): Promise<BanResult> {
  try {
    const params = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    const res = await fetch(`https://api.twitch.tv/helix/moderation/bans?${params.toString()}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${userAccessToken}`,
        "Client-Id": env("TWITCH_CLIENT_ID"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        data: { user_id: targetUserId, reason: reason.slice(0, 500), ...(durationSeconds ? { duration: Math.round(durationSeconds) } : {}) },
      }),
    });
    if (res.ok) return { ok: true };
    return { ok: false, status: res.status, message: (await res.text()).slice(0, 200) };
  } catch (err) {
    return { ok: false, status: 0, message: String(err).slice(0, 200) };
  }
}

/** Removes one chat message via Helix Delete Chat Messages. Same token rules
 * as banChatUser, but the scope is moderator:manage:chat_messages. */
export async function deleteChatMessage(
  userAccessToken: string,
  broadcasterId: string,
  moderatorId: string,
  messageId: string,
): Promise<BanResult> {
  try {
    const params = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId, message_id: messageId });
    const res = await fetch(`https://api.twitch.tv/helix/moderation/chat?${params.toString()}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${userAccessToken}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (res.ok) return { ok: true };
    return { ok: false, status: res.status, message: (await res.text()).slice(0, 200) };
  } catch (err) {
    return { ok: false, status: 0, message: String(err).slice(0, 200) };
  }
}

// App access tokens (client_credentials) are valid for ~hours, not one request —
// cache and reuse instead of re-fetching one from Twitch on every chat send.
// The token is also kept in SQLite (app_tokens), so a fresh isolate reads it
// in one query instead of a round-trip to Twitch's OAuth server.
let cachedAppToken: { token: string; expiresAt: number } | null = null;
// A token Twitch just rejected — never handed out again from app_tokens,
// even if another isolate stored it there.
let rejectedAppToken: string | null = null;

export function invalidateAppToken() {
  rejectedAppToken = cachedAppToken?.token ?? rejectedAppToken;
  cachedAppToken = null;
}

export async function getAppToken() {
  if (cachedAppToken && Date.now() < cachedAppToken.expiresAt) {
    return cachedAppToken.token;
  }
  try {
    const res = await sqlite.execute("SELECT token, expires_at FROM app_tokens WHERE id = 1");
    const row = res.rows[0];
    if (row && Date.now() < Number(row.expires_at) && String(row.token) !== rejectedAppToken) {
      cachedAppToken = { token: String(row.token), expiresAt: Number(row.expires_at) };
      return cachedAppToken.token;
    }
  } catch (_) { /* table not ready: fetch from Twitch below */ }
  const body = new URLSearchParams({
    client_id: env("TWITCH_CLIENT_ID"),
    client_secret: env("TWITCH_CLIENT_SECRET"),
    grant_type: "client_credentials",
  });
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`App token failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  const expiresInMs = Number(data.expires_in ?? 0) * 1000;
  // Refresh a minute early so we never send a request with a token that
  // expires mid-flight.
  cachedAppToken = {
    token: data.access_token as string,
    expiresAt: Date.now() + Math.max(0, expiresInMs - 60_000),
  };
  await sqlite.execute(
    "INSERT OR REPLACE INTO app_tokens (id, token, expires_at) VALUES (1, ?, ?)",
    [cachedAppToken.token, cachedAppToken.expiresAt],
  ).catch(() => {});
  return cachedAppToken.token;
}

// Live channel info for custom command/trigger placeholders ({game},
// {title}, {status}, {uptime}). Uses the existing cached app token — no new
// OAuth scope needed since these are public Helix endpoints.
export async function getChannelInfo(broadcasterId: string): Promise<{ gameName: string; title: string } | null> {
  try {
    const token = await getAppToken();
    const res = await fetch(`https://api.twitch.tv/helix/channels?broadcaster_id=${broadcasterId}`, {
      headers: { Authorization: `Bearer ${token}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const row = data?.data?.[0];
    if (!row) return null;
    return { gameName: String(row.game_name ?? ""), title: String(row.title ?? "") };
  } catch (err) {
    console.error("getChannelInfo failed", err);
    return null;
  }
}

/** One-off "is this channel live right now" check against Twitch's Get
 * Streams endpoint. NOT used in the chat hot path (that would mean a Twitch
 * API round-trip on every message — see the stream.online/offline EventSub
 * subscriptions below for the fast path). Only called once, at connect time,
 * to seed broadcasters.is_live before the first future stream.online/offline
 * event arrives to keep it updated. */
export async function fetchIsChannelLiveNow(broadcasterId: string): Promise<boolean> {
  try {
    const token = await getAppToken();
    const res = await fetch(`https://api.twitch.tv/helix/streams?user_id=${broadcasterId}`, {
      headers: { Authorization: `Bearer ${token}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data?.data?.[0]);
  } catch (err) {
    console.error("fetchIsChannelLiveNow failed", err);
    return false;
  }
}

/** What !so shows about another channel (chat_builtin.ts): their profile,
 * channel info and, when live, the current stream. Public Helix data, app
 * token. Null when the login doesn't exist. */
export async function getShoutoutProfile(login: string): Promise<{
  displayName: string;
  broadcasterType: string; // "partner", "affiliate" or ""
  bio: string;
  gameName: string;
  title: string;
  live: { viewers: number; startedAt: string } | null;
} | null> {
  try {
    const headers = { Authorization: `Bearer ${await getAppToken()}`, "Client-Id": env("TWITCH_CLIENT_ID") };
    const userRes = await fetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`, { headers });
    if (!userRes.ok) return null;
    const user = (await userRes.json())?.data?.[0];
    if (!user?.id) return null;
    const [channelRes, streamRes] = await Promise.all([
      fetch(`https://api.twitch.tv/helix/channels?broadcaster_id=${user.id}`, { headers }),
      fetch(`https://api.twitch.tv/helix/streams?user_id=${user.id}`, { headers }),
    ]);
    const channel = channelRes.ok ? (await channelRes.json())?.data?.[0] : null;
    const stream = streamRes.ok ? (await streamRes.json())?.data?.[0] : null;
    return {
      displayName: String(user.display_name || login),
      broadcasterType: String(user.broadcaster_type ?? ""),
      bio: String(user.description ?? "").replace(/\s+/g, " ").trim(),
      gameName: String(stream?.game_name || channel?.game_name || ""),
      title: String(stream?.title || channel?.title || "").trim(),
      live: stream ? { viewers: Number(stream.viewer_count) || 0, startedAt: String(stream.started_at) } : null,
    };
  } catch (err) {
    console.error("getShoutoutProfile failed", err);
    return null;
  }
}

/** Returns a formatted uptime string ("1h 12m"/"12m"), or null if offline. */
export async function getStreamUptime(broadcasterId: string): Promise<string | null> {
  try {
    const token = await getAppToken();
    const res = await fetch(`https://api.twitch.tv/helix/streams?user_id=${broadcasterId}`, {
      headers: { Authorization: `Bearer ${token}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const startedAt = data?.data?.[0]?.started_at;
    if (!startedAt) return null; // offline
    const totalMinutes = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 60_000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  } catch (err) {
    console.error("getStreamUptime failed", err);
    return null;
  }
}

export async function exchangeCode(code: string, redirectUri: string) {
  const body = new URLSearchParams({
    client_id: env("TWITCH_CLIENT_ID"),
    client_secret: env("TWITCH_CLIENT_SECRET"),
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`OAuth exchange failed: ${res.status} ${await res.text()}`);
  return await res.json();
}

export async function refreshUserToken(refreshToken: string) {
  const body = new URLSearchParams({
    client_id: env("TWITCH_CLIENT_ID"),
    client_secret: env("TWITCH_CLIENT_SECRET"),
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`Token refresh failed: ${res.status} ${await res.text()}`);
  return await res.json();
}

export interface AdSchedule {
  snoozeCount: number;
  snoozeRefreshAt: string;
  nextAdAt: string;
  lastAdAt: string;
  durationSeconds: number;
  prerollFreeTime: number;
}

/** Twitch's real ad schedule for a channel (Get Ad Schedule) — requires the
 * broadcaster's own user access token with the channel:read:ads scope
 * (requested during /connect, stored in broadcaster_ad_tokens). Returns
 * null if Twitch has nothing to report (e.g. stream offline / not yet
 * monetized) or the token was rejected (expired/revoked) — callers should
 * treat a rejected token as "needs reconnect", not a hard failure. */
export async function fetchAdSchedule(userAccessToken: string, broadcasterId: string): Promise<AdSchedule | null> {
  const res = await fetch(
    `https://api.twitch.tv/helix/channels/ads?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
    {
      headers: {
        Authorization: `Bearer ${userAccessToken}`,
        "Client-Id": env("TWITCH_CLIENT_ID"),
      },
    },
  );
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`Ad schedule fetch failed: ${res.status} ${await res.text()}`);
  const row = (await res.json()).data?.[0];
  if (!row) return null;
  return {
    snoozeCount: Number(row.snooze_count ?? 0),
    snoozeRefreshAt: String(row.snooze_refresh_at ?? ""),
    nextAdAt: String(row.next_ad_at ?? ""),
    lastAdAt: String(row.last_ad_at ?? ""),
    durationSeconds: Number(row.duration ?? 0),
    prerollFreeTime: Number(row.preroll_free_time ?? 0),
  };
}

export interface AdSnoozeResult {
  /** HTTP status from Twitch: 200 snoozed, 400 not live / no ad scheduled,
   * 401 token missing channel:manage:ads, 429 no snoozes left or another
   * ad/snooze request in progress. 0 when Twitch couldn't be reached. */
  status: number;
  snoozeCount: number;
  snoozeRefreshAt: string;
  nextAdAt: string;
}

/** Twitch's Snooze Next Ad: pushes the next automatic mid-roll back 5
 * minutes. Needs the broadcaster's own token with channel:manage:ads.
 * Never throws; check `status`. */
export async function snoozeNextAd(userAccessToken: string, broadcasterId: string): Promise<AdSnoozeResult> {
  try {
    const res = await fetch(
      `https://api.twitch.tv/helix/channels/ads/schedule/snooze?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${userAccessToken}`,
          "Client-Id": env("TWITCH_CLIENT_ID"),
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    let row: any = null;
    try { row = (await res.json())?.data?.[0] ?? null; } catch (_) { /* no body */ }
    return {
      status: res.status,
      snoozeCount: Number(row?.snooze_count ?? 0),
      snoozeRefreshAt: String(row?.snooze_refresh_at ?? ""),
      nextAdAt: String(row?.next_ad_at ?? ""),
    };
  } catch (_e) {
    return { status: 0, snoozeCount: 0, snoozeRefreshAt: "", nextAdAt: "" };
  }
}

// deno-lint-ignore no-explicit-any
async function createEventSubSubscription(
  type: string,
  version: string,
  condition: Record<string, string>,
  callbackUrl: string,
  retried = false,
): Promise<any> {
  const appToken = await getAppToken();
  const res = await fetch("https://api.twitch.tv/helix/eventsub/subscriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${appToken}`,
      "Client-Id": env("TWITCH_CLIENT_ID"),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type,
      version,
      condition,
      transport: {
        method: "webhook",
        callback: callbackUrl,
        secret: env("EVENTSUB_SECRET"),
      },
    }),
  });
  const text = await res.text();
  if (res.status === 409 && !retried) {
    // Twitch already has a subscription for this type and condition — e.g.
    // our row for it was lost, so a reconnect couldn't delete it first.
    // Twitch allows one per type+condition whatever the callback, so it may
    // deliver somewhere else (another copy of the bot, an old address).
    // Adopt it only when it's healthy and delivers here; otherwise remove it
    // and create it fresh.
    const existing = await findEventSubSubscription(type, version, condition);
    if (existing?.status === "enabled" && existing.transport?.callback === callbackUrl) return existing;
    if (existing) {
      await deleteEventSubSubscription(String(existing.id));
      return createEventSubSubscription(type, version, condition, callbackUrl, true);
    }
  }
  if (!res.ok) throw new Error(`EventSub subscription failed (${type}): ${res.status} ${text}`);
  return JSON.parse(text).data[0];
}

/** The app's existing subscription with this type, version and condition
 * (whatever its callback), or null. */
async function findEventSubSubscription(
  type: string,
  version: string,
  condition: Record<string, string>,
) {
  const userId = condition.broadcaster_user_id ?? condition.to_broadcaster_user_id ?? Object.values(condition)[0];
  const appToken = await getAppToken();
  let cursor = "";
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ user_id: userId, first: "100" });
    if (cursor) qs.set("after", cursor);
    const res = await fetch(`https://api.twitch.tv/helix/eventsub/subscriptions?${qs}`, {
      headers: { Authorization: `Bearer ${appToken}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (!res.ok) return null;
    const json = await res.json();
    // deno-lint-ignore no-explicit-any
    const hit = (json.data ?? []).find((s: any) =>
      s.type === type && String(s.version) === version &&
      Object.entries(condition).every(([k, v]) => String(s.condition?.[k] ?? "") === v)
    );
    if (hit) return hit;
    cursor = String(json.pagination?.cursor ?? "");
    if (!cursor) return null;
  }
  return null;
}

export async function createChatSubscription(broadcasterId: string, callbackUrl: string) {
  return createEventSubSubscription(
    "channel.chat.message",
    "1",
    { broadcaster_user_id: broadcasterId, user_id: env("TWITCH_BOT_ID") },
    callbackUrl,
  );
}

// New subscriptions (channel.subscribe) and renewals shared with a message
// in chat (channel.subscription.message) — used to power the D&D-themed
// !hug-style auto thank-you. Both require the broadcaster to have granted
// the "channel:read:subscriptions" scope during OAuth; older connections
// made before that scope was requested will need to reconnect for these to
// take effect. Best-effort: callers should not fail the whole connect flow
// if these throw (e.g. scope not yet granted).
export async function createSubEventSubscriptions(broadcasterId: string, callbackUrl: string) {
  const [newSub, resub, gift] = await Promise.all([
    createEventSubSubscription("channel.subscribe", "1", { broadcaster_user_id: broadcasterId }, callbackUrl),
    createEventSubSubscription("channel.subscription.message", "1", { broadcaster_user_id: broadcasterId }, callbackUrl),
    createEventSubSubscription("channel.subscription.gift", "1", { broadcaster_user_id: broadcasterId }, callbackUrl),
  ]);
  return { newSub, resub, gift };
}

// Incoming raids — powers the automatic D&D-themed raid thank-you. Unlike
// the subscribe/resub/gift events above, channel.raid with a
// to_broadcaster_user_id condition needs no extra OAuth scope (it's public
// EventSub data), so this should reliably succeed for every connected
// channel. Still created as its own best-effort call in main.ts so a hiccup
// here never blocks the core chat connection.
// Channel-point reward redemptions — powers redemptions.ts (robbery shield /
// "can't use <feature>" rewards). Needs the broadcaster to have granted
// channel:read:redemptions, so channels connected before this existed must
// reconnect once. Best-effort at the call site, like the subscribe events.
export async function createRedemptionEventSubscription(broadcasterId: string, callbackUrl: string) {
  return createEventSubSubscription(
    "channel.channel_points_custom_reward_redemption.add",
    "1",
    { broadcaster_user_id: broadcasterId },
    callbackUrl,
  );
}

// Real ad breaks starting (manual or automatic) — powers adalerts.ts. Needs
// the broadcaster's channel:read:ads grant, the same one !adcheck uses.
export async function createAdBreakEventSubscription(broadcasterId: string, callbackUrl: string) {
  return createEventSubSubscription("channel.ad_break.begin", "1", { broadcaster_user_id: broadcasterId }, callbackUrl);
}

export async function createRaidEventSubscription(broadcasterId: string, callbackUrl: string) {
  return createEventSubSubscription(
    "channel.raid",
    "1",
    { to_broadcaster_user_id: broadcasterId },
    callbackUrl,
  );
}

// New followers — powers follow_thanks.ts. channel.follow v2 needs a
// moderator who granted moderator:read:followers (the same grant !followage
// uses); the broadcaster is their own moderator, so both ids are theirs.
export async function createFollowEventSubscription(broadcasterId: string, callbackUrl: string) {
  return createEventSubSubscription(
    "channel.follow",
    "2",
    { broadcaster_user_id: broadcasterId, moderator_user_id: broadcasterId },
    callbackUrl,
  );
}

// Cheers — powers the on-screen cheer alert (alerts.ts). Needs the
// broadcaster's bits:read grant, so channels connected before it was
// requested pick it up lazily once they reconnect.
export async function createCheerEventSubscription(broadcasterId: string, callbackUrl: string) {
  return createEventSubSubscription("channel.cheer", "1", { broadcaster_user_id: broadcasterId }, callbackUrl);
}

// Stream going live/offline — powers the fast, no-API-call "quiet while
// offline" check (broadcasters.is_live, updated by these notifications; see
// main.ts). Like channel.raid, both need no extra OAuth scope beyond the
// broadcaster_user_id condition, so this should reliably succeed for every
// connected channel. Kept as its own best-effort call in main.ts so a hiccup
// here never blocks the core chat connection.
/** Whispers sent to the bot account (whisper_inbox.ts). Needs the bot's
 * user:manage:whispers grant from /connect-bot. */
export function createBotWhisperSubscription(callbackUrl: string) {
  return createEventSubSubscription("user.whisper.message", "1", { user_id: env("TWITCH_BOT_ID") }, callbackUrl);
}

export async function createStreamStatusEventSubscriptions(broadcasterId: string, callbackUrl: string) {
  const [online, offline] = await Promise.all([
    createEventSubSubscription("stream.online", "1", { broadcaster_user_id: broadcasterId }, callbackUrl),
    createEventSubSubscription("stream.offline", "1", { broadcaster_user_id: broadcasterId }, callbackUrl),
  ]);
  return { online, offline };
}

export interface EventSubSubscription {
  id: string;
  type: string;
  version: string;
  status: string;
  condition: Record<string, string>;
  callback: string;
  createdAt: string;
}

/** Every EventSub subscription this app (TWITCH_CLIENT_ID) has, any status
 * and any callback — what Twitch will actually deliver, and where. */
export async function listAppEventSubSubscriptions(): Promise<EventSubSubscription[]> {
  const appToken = await getAppToken();
  const out: EventSubSubscription[] = [];
  let cursor = "";
  for (let page = 0; page < 50; page++) {
    const qs = new URLSearchParams({ first: "100" });
    if (cursor) qs.set("after", cursor);
    const res = await fetch(`https://api.twitch.tv/helix/eventsub/subscriptions?${qs}`, {
      headers: { Authorization: `Bearer ${appToken}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (!res.ok) throw new Error(`EventSub list failed: ${res.status} ${await res.text()}`);
    const json = await res.json();
    for (const s of json.data ?? []) {
      out.push({
        id: String(s.id),
        type: String(s.type),
        version: String(s.version),
        status: String(s.status),
        condition: s.condition ?? {},
        callback: String(s.transport?.callback ?? ""),
        createdAt: String(s.created_at ?? ""),
      });
    }
    cursor = String(json.pagination?.cursor ?? "");
    if (!cursor) break;
  }
  return out;
}

/** Replaces `sub` with the same subscription delivering to `callbackUrl`
 * (and this server's EVENTSUB_SECRET); returns the new one. */
export async function repointEventSubSubscription(sub: EventSubSubscription, callbackUrl: string) {
  await deleteEventSubSubscription(sub.id);
  return createEventSubSubscription(sub.type, sub.version, sub.condition, callbackUrl, true);
}

export async function deleteEventSubSubscription(subscriptionId: string) {
  if (!subscriptionId) return true;
  const appToken = await getAppToken();
  const res = await fetch(`https://api.twitch.tv/helix/eventsub/subscriptions?id=${encodeURIComponent(subscriptionId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${appToken}`, "Client-Id": env("TWITCH_CLIENT_ID") },
  });
  if (res.status === 404) return true;
  if (!res.ok) throw new Error(`EventSub deletion failed: ${res.status} ${await res.text()}`);
  return true;
}

/** Constant-time string compare — doesn't branch/short-circuit on content,
 * only on length (which isn't secret), so it doesn't leak how many leading
 * characters of the signature matched via response timing. Exported for
 * reuse by dashboard.ts's session cookie verification. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyEventSub(req: Request, rawBody: string) {
  const id = req.headers.get("Twitch-Eventsub-Message-Id") ?? "";
  const timestamp = req.headers.get("Twitch-Eventsub-Message-Timestamp") ?? "";
  const received = req.headers.get("Twitch-Eventsub-Message-Signature") ?? "";
  if (!id || !timestamp || !received) return false;
  const receivedAt = Date.parse(timestamp);
  if (!Number.isFinite(receivedAt) || Math.abs(Date.now() - receivedAt) > 10 * 60 * 1000) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env("EVENTSUB_SECRET")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(id + timestamp + rawBody)),
  );
  const hex = [...signature].map((b) => b.toString(16).padStart(2, "0")).join("");
  const expected = `sha256=${hex}`;
  return timingSafeEqual(expected, received);
}

// ── Dashboard login (viewer-side OAuth, separate from the broadcaster
// connect flow above) — used by dashboard.ts to verify that whoever is
// sitting at the web dashboard is actually a moderator/broadcaster of the
// channel, not just someone who found the link. ──

/** The logged-in viewer's own Twitch identity, from their own access token
 * (no user_id param needed — Helix defaults to the token's owner). */
export async function getViewerIdentity(accessToken: string): Promise<{ id: string; login: string; display_name: string } | null> {
  const res = await fetch("https://api.twitch.tv/helix/users", {
    headers: { Authorization: `Bearer ${accessToken}`, "Client-Id": env("TWITCH_CLIENT_ID") },
  });
  if (!res.ok) return null;
  const data = await res.json();
  const user = data.data?.[0];
  if (!user) return null;
  return { id: String(user.id), login: String(user.login), display_name: String(user.display_name ?? user.login) };
}

// Get Moderated Channels only returns channels the viewer moderates for
// *someone else* — the broadcaster of their own channel is never in this
// list, so callers must check viewerId === broadcasterId separately.
// Requires the viewer's own token with scope user:read:moderated_channels.
const MAX_MODERATED_CHANNELS_PAGES = 10;

/** Every channel id the viewer moderates for someone else (Get Moderated
 * Channels, paginated). Excludes the viewer's own channel — add it yourself. */
export async function listModeratedChannelIds(accessToken: string, viewerId: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_MODERATED_CHANNELS_PAGES; page++) {
    const params = new URLSearchParams({ user_id: viewerId, first: "100" });
    if (cursor) params.set("after", cursor);
    const res = await fetch(`https://api.twitch.tv/helix/moderation/channels?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (!res.ok) break;
    const data = await res.json();
    for (const r of (data.data ?? []) as any[]) ids.push(String(r.broadcaster_id));
    cursor = data.pagination?.cursor;
    if (!cursor) break;
  }
  return ids;
}

export async function isUserModeratorOfChannel(accessToken: string, viewerId: string, broadcasterId: string): Promise<boolean> {
  let cursor: string | undefined;
  for (let page = 0; page < MAX_MODERATED_CHANNELS_PAGES; page++) {
    const params = new URLSearchParams({ user_id: viewerId, first: "100" });
    if (cursor) params.set("after", cursor);
    const res = await fetch(`https://api.twitch.tv/helix/moderation/channels?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}`, "Client-Id": env("TWITCH_CLIENT_ID") },
    });
    if (!res.ok) return false;
    const data = await res.json();
    const rows: any[] = data.data ?? [];
    if (rows.some((r) => String(r.broadcaster_id) === broadcasterId)) return true;
    cursor = data.pagination?.cursor;
    if (!cursor) break;
  }
  return false;
}
