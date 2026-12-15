// Random active viewer: a web address another chat bot (StreamElements,
// Fossabot, Nightbot …) puts in its own commands through its custom-API
// variable, e.g. StreamElements:
//
//   ${customapi.https://<guildscribe>/randomviewer?channel=${channel}&from=${sender}}
//
//   GET /randomviewer?channel=<login>[&from=<name>]
//     → "<name>"   (one display name, plain text, nothing else)
//
// The pool is everyone who typed in this channel's chat in the last
// PASS_WINDOW_MS (10 minutes, the same list puff puff pass uses, pass_pipe.ts)
// plus the streamer, who is always in it whether they've chatted or not.
// Left out: GuildScribe itself, known bots (bot_accounts.ts), the channel's
// own 🧾 Bot list (channel_bots.ts), ignored viewers and spam the filters
// removed (main.ts notes chatters after moderation), and the sender when
// &from= is given (unless the sender is the streamer). The last name picked
// is skipped when anyone else is in the pool, so it doesn't land on the same
// person twice in a row. With nobody else around, the answer is the streamer.
//
// Off by default, like every switch: "randomviewer" on the dashboard, or
// !feature randomviewer on. A channel on pass_watch.ts's read-only list works
// without the switch, the same way /pass does. While it's off (or the channel
// isn't connected) the reply says so, since the other bot posts whatever
// comes back.

import { isCommandGroupEnabled } from "./db.ts";
import { cleanName, passCandidates } from "./pass_pipe.ts";
import { isWatchedChannel, watchKey } from "./pass_watch.ts";

// broadcasterId → login picked last time.
const lastPicked = new Map<string, string>();

/** One name from the active chatters plus the streamer. `roll` in [0, 1) picks it. */
export async function randomViewer(
  broadcasterId: string,
  broadcasterLogin: string,
  broadcasterDisplay: string,
  fromRaw: string | null | undefined,
  roll = Math.random(),
  now = Date.now(),
): Promise<string> {
  const owner = broadcasterLogin.toLowerCase();
  let pool = await passCandidates(broadcasterId, owner, cleanName(fromRaw), now);
  pool.push({ login: owner, display: cleanName(broadcasterDisplay) || broadcasterLogin });
  const last = lastPicked.get(broadcasterId);
  if (pool.length > 1 && last) pool = pool.filter((c) => c.login !== last);
  const pick = pool[Math.min(pool.length - 1, Math.floor(roll * pool.length))];
  lastPicked.set(broadcasterId, pick.login);
  return pick.display;
}

const TEXT = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };
const PATHS = new Set(["/randomviewer", "/api/randomviewer", "/randomuser", "/api/randomuser"]);

/** GET /randomviewer — see the header. Returns null for any other path. */
export async function handleRandomViewerRoute(
  req: Request,
  url: URL,
  path: string,
  lookup: (login: string) => Promise<any>,
): Promise<Response | null> {
  if (!PATHS.has(path)) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("GET only", { status: 405, headers: TEXT });
  const channel = cleanName(url.searchParams.get("channel"));
  if (!channel) return new Response("Add ?channel=yourtwitchname to the address.", { headers: TEXT });
  let conn: any = null;
  try {
    conn = await lookup(channel);
  } catch (e) {
    console.error("randomviewer: channel lookup failed", e);
  }
  const from = url.searchParams.get("from") ?? url.searchParams.get("user") ?? url.searchParams.get("sender");
  const connected = !!conn && Number(conn.connected) === 1;
  if (!connected && isWatchedChannel(channel)) {
    return new Response(await randomViewer(watchKey(channel), channel.toLowerCase(), channel, from), { headers: TEXT });
  }
  if (!connected) {
    return new Response(`GuildScribe isn't connected to ${channel}'s chat, so it can't see who's around.`, { headers: TEXT });
  }
  const broadcasterId = String(conn.broadcaster_id);
  if (!(await isCommandGroupEnabled(broadcasterId, "randomviewer"))) {
    return new Response("Random viewer is switched off in GuildScribe. Mods: !feature randomviewer on", { headers: TEXT });
  }
  const login = String(conn.login ?? channel);
  return new Response(await randomViewer(broadcasterId, login, String(conn.display_name || login), from), { headers: TEXT });
}

/** Test hook. */
export function clearRandomViewerPicks() {
  lastPicked.clear();
}
