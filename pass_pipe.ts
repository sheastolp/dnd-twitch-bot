// Puff puff pass: a web address another chat bot (StreamElements, Fossabot,
// Nightbot …) calls from its own !pass command, so the pipe goes to someone
// who is really in chat. That bot's own random-user variable picks lurkers
// and bots, and picks a new name each time it appears in a reply, so the
// line named two different people. GuildScribe picks one name and sends back
// the whole line, so both spots match.
//
//   GET /pass?channel=<login>&from=<name>
//     → "<from> passes the pipe to <name>. Puff puff, <name>!"   (plain text)
//
// <name> is one viewer who typed in this channel's chat in the last
// PASS_WINDOW_MS (10 minutes), or the streamer, who is always in the pool
// whether they've chatted or not (unless they're the one passing). Never the
// sender, GuildScribe itself, a known bot (bot_accounts.ts: StreamElements,
// Nightbot, Streamlabs, Moobot, Fossabot, RosinHost, any login ending in
// "bot", BOT_USERNAMES) or a name on the channel's own 🧾 Bot list
// (channel_bots.ts). Viewers on the
// ignore list (!ignore) and messages the spam filters removed never get this
// far (main.ts notes chatters after moderation). The last person picked is
// skipped when anyone else is around, so the pipe keeps moving.
//
// Kept in memory, like chat_context.ts: the always-on process sees every chat
// message, and after a restart the list simply fills up again.
//
// Off by default, like every switch: "passpipe" on the dashboard, or
// !feature pass on. While it's off (or the channel isn't connected) the reply
// says so, since the other bot posts whatever comes back.
//
// A channel that doesn't run GuildScribe at all works too, read-only, once
// it's on pass_watch.ts's list: GuildScribe reads that chat as a logged-out
// guest and never posts there. Being on that list is the switch.

import { isCommandGroupEnabled } from "./db.ts";
import { isBotAccount } from "./bot_accounts.ts";
import { getChannelBotLogins } from "./channel_bots.ts";
import { isWatchedChannel, watchKey } from "./pass_watch.ts";

export const PASS_WINDOW_MS = 10 * 60_000;
const MAX_KEPT = 200; // chatters per channel

type Seen = { display: string; at: number };

// broadcasterId → login → last time they typed.
const seen = new Map<string, Map<string, Seen>>();
// broadcasterId → login picked last time.
const lastPicked = new Map<string, string>();

/** Notes that a viewer typed in this channel's chat (commands count too). */
export function noteActiveChatter(broadcasterId: string, login: string, display: string, now = Date.now()) {
  const l = String(login ?? "").toLowerCase();
  if (!broadcasterId || !l) return;
  const list = seen.get(broadcasterId) ?? new Map<string, Seen>();
  list.delete(l); // re-insert so the map stays oldest-first
  list.set(l, { display: display || login, at: now });
  if (list.size > MAX_KEPT) {
    for (const k of list.keys()) {
      list.delete(k);
      if (list.size <= MAX_KEPT) break;
    }
  }
  seen.set(broadcasterId, list);
}

/** Drops a viewer from the list (timed out or banned). */
export function forgetActiveChatter(broadcasterId: string, login: string) {
  seen.get(broadcasterId)?.delete(String(login ?? "").toLowerCase());
}

/** Name as the other bot sends it: "@Dr_Dactyl" → "Dr_Dactyl". Letters,
 * numbers and _ only (Twitch names), at most 25, so the reply can't start
 * with a chat command or carry anything else. */
export function cleanName(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/^[@\s]+/, "").match(/^[\p{L}\p{N}_]{1,25}/u)?.[0] ?? "";
}

/** Display names of everyone who could get the pipe: active chatters, most
 * recent first, then the streamer (always, unless they're the sender). */
export async function passCandidates(
  broadcasterId: string,
  broadcasterLogin: string,
  from: string,
  now = Date.now(),
  broadcasterDisplay = "",
): Promise<Array<{ login: string; display: string }>> {
  const list = seen.get(broadcasterId) ?? new Map<string, Seen>();
  const sender = from.toLowerCase();
  const owner = broadcasterLogin.toLowerCase();
  const botId = Deno.env.get("TWITCH_BOT_ID") ?? "";
  let channelBots = new Set<string>();
  try {
    channelBots = await getChannelBotLogins(broadcasterId);
  } catch (e) {
    console.error("pass: channel bot list lookup failed", e);
  }
  const out: Array<{ login: string; display: string }> = [];
  for (const [login, s] of list) {
    if (now - s.at > PASS_WINDOW_MS || s.at > now) continue;
    if (login === sender || s.display.toLowerCase() === sender) continue;
    if (login === owner) continue;
    if (isBotAccount(login, "", botId) || channelBots.has(login)) continue;
    out.push({ login, display: s.display });
  }
  out.reverse();
  const ownerDisplay = cleanName(broadcasterDisplay) || list.get(owner)?.display || broadcasterLogin;
  if (owner && owner !== sender && ownerDisplay.toLowerCase() !== sender) out.push({ login: owner, display: ownerDisplay });
  return out;
}

/** The line the other bot posts. `roll` in [0, 1) picks the name. */
export async function passLine(
  broadcasterId: string,
  broadcasterLogin: string,
  fromRaw: string | null | undefined,
  roll = Math.random(),
  now = Date.now(),
  broadcasterDisplay = "",
): Promise<string> {
  const from = cleanName(fromRaw) || "Someone";
  let pool = await passCandidates(broadcasterId, broadcasterLogin, from, now, broadcasterDisplay);
  const last = lastPicked.get(broadcasterId);
  if (pool.length > 1 && last) pool = pool.filter((c) => c.login !== last);
  if (pool.length === 0) {
    return `${from} looks around for someone to pass to, but chat's quiet. Puff puff, ${from}, keep it lit!`;
  }
  const pick = pool[Math.min(pool.length - 1, Math.floor(roll * pool.length))];
  lastPicked.set(broadcasterId, pick.login);
  return `${from} passes the pipe to ${pick.display}. Puff puff, ${pick.display}!`;
}

const TEXT = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };

/** GET /pass — see the header. Returns null for any other path. */
export async function handlePassRoute(
  req: Request,
  url: URL,
  path: string,
  lookup: (login: string) => Promise<any>,
): Promise<Response | null> {
  if (path !== "/pass" && path !== "/api/pass") return null;
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("GET only", { status: 405, headers: TEXT });
  const channel = cleanName(url.searchParams.get("channel"));
  if (!channel) return new Response("Add ?channel=yourtwitchname to the address.", { headers: TEXT });
  let conn: any = null;
  try {
    conn = await lookup(channel);
  } catch (e) {
    console.error("pass: channel lookup failed", e);
  }
  const from = url.searchParams.get("from") ?? url.searchParams.get("user") ?? url.searchParams.get("sender");
  if ((!conn || Number(conn.connected) !== 1) && isWatchedChannel(channel)) {
    return new Response(await passLine(watchKey(channel), channel.toLowerCase(), from), { headers: TEXT });
  }
  if (!conn || Number(conn.connected) !== 1) {
    return new Response(`GuildScribe isn't connected to ${channel}'s chat, so it can't see who's around.`, { headers: TEXT });
  }
  const broadcasterId = String(conn.broadcaster_id);
  if (!(await isCommandGroupEnabled(broadcasterId, "passpipe"))) {
    return new Response("Puff puff pass is switched off in GuildScribe. Mods: !feature pass on", { headers: TEXT });
  }
  const login = String(conn.login ?? channel);
  return new Response(await passLine(broadcasterId, login, from, Math.random(), Date.now(), String(conn.display_name || login)), { headers: TEXT });
}

/** Test hook. */
export function clearActiveChatters() {
  seen.clear();
  lastPicked.clear();
}
