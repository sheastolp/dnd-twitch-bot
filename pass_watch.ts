// Puff puff pass for channels that don't run GuildScribe (pass_pipe.ts).
//
// A friend's channel uses its own bot's !pass (StreamElements, …) and calls
// GuildScribe's /pass address for the name. GuildScribe isn't connected
// there, so it can't see that chat through EventSub. Instead it joins the
// channel's chat the way a logged-out viewer does: Twitch's IRC websocket as
// an anonymous "justinfan" guest (the same read-only guest the overlays use,
// overlay_theme.ts). An anonymous guest can't send anything, so GuildScribe
// never posts, moderates or runs any command there — it only notes who typed.
//
// Which channels: WATCH_CHANNELS below plus PASS_WATCH_CHANNELS in
// /etc/tavernworks/guildscribe.env (comma-separated Twitch logins). A channel
// that IS connected to GuildScribe doesn't need to be listed; it's skipped.
//
// Chatters are kept the same way as connected channels (in memory, last 10
// minutes, bots left out when the name is picked). A viewer who gets timed
// out or banned there is forgotten at once.

import { forgetActiveChatter, noteActiveChatter } from "./pass_pipe.ts";

// ─── Channels to watch ───────────────────────────────────────────────────
// Twitch login names (the name in the channel URL), lowercase, in quotes with
// a comma after each.
export const WATCH_CHANNELS: string[] = [
  "luminous_valerie",
];
// ─────────────────────────────────────────────────────────────────────────

const IRC_URL = "wss://irc-ws.chat.twitch.tv:443";
const LOGIN_RE = /^[a-z0-9_]{2,25}$/;

/** Every channel to watch (the list above plus PASS_WATCH_CHANNELS), lowercase. */
export function watchedChannels(): string[] {
  const fromEnv = (Deno.env.get("PASS_WATCH_CHANNELS") ?? "").split(",");
  return [...new Set([...WATCH_CHANNELS, ...fromEnv].map((x) => x.trim().toLowerCase().replace(/^[@#]/, "")).filter((x) => LOGIN_RE.test(x)))];
}

export function isWatchedChannel(login: string): boolean {
  return watchedChannels().includes(String(login ?? "").toLowerCase());
}

/** The key a watched channel's chatters are kept under in pass_pipe.ts. */
export const watchKey = (login: string) => `watch:${login.toLowerCase()}`;

/** One IRC line from the guest connection → what it means for the list. Exported for tests. */
export function handleIrcLine(line: string, now = Date.now()): "privmsg" | "clear" | "ping" | null {
  if (line.startsWith("PING")) return "ping";
  let tags = "";
  let rest = line;
  if (rest.startsWith("@")) {
    const sp = rest.indexOf(" ");
    if (sp < 0) return null;
    tags = rest.slice(1, sp);
    rest = rest.slice(sp + 1);
  }
  const m = rest.match(/^:(\S+) (PRIVMSG|CLEARCHAT) #([a-z0-9_]+)(?: :(.*))?$/);
  if (!m) return null;
  const channel = m[3];
  if (m[2] === "PRIVMSG") {
    const login = m[1].split("!")[0].toLowerCase();
    if (!LOGIN_RE.test(login)) return null;
    const display = tags.split(";").find((t) => t.startsWith("display-name="))?.slice("display-name=".length) || login;
    noteActiveChatter(watchKey(channel), login, display.replace(/\\s/g, " ").trim() || login, now);
    return "privmsg";
  }
  // CLEARCHAT with a user = that user timed out or banned; without = chat cleared.
  const target = (m[4] ?? "").trim().toLowerCase();
  if (LOGIN_RE.test(target)) forgetActiveChatter(watchKey(channel), target);
  return "clear";
}

let started = false;

/** Joins every watched channel's chat as an anonymous guest and keeps the
 * connection up. Called once from server.ts. */
export function startPassWatch(isConnected: (login: string) => Promise<boolean>) {
  if (started) return;
  started = true;
  let backoff = 2000;
  const connect = async () => {
    const channels: string[] = [];
    for (const c of watchedChannels()) {
      try {
        if (!(await isConnected(c))) channels.push(c);
      } catch {
        channels.push(c);
      }
    }
    if (!channels.length) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(IRC_URL);
    } catch (e) {
      console.error("pass_watch: connect failed", e);
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 300_000);
      return;
    }
    ws.onopen = () => {
      backoff = 2000;
      ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      ws.send("PASS SCHMOOPIIE");
      ws.send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
      for (const c of channels) ws.send(`JOIN #${c}`);
      console.log(`pass_watch: reading chat in ${channels.join(", ")} (read-only)`);
    };
    ws.onmessage = (ev) => {
      for (const line of String(ev.data).split("\r\n")) {
        if (!line) continue;
        if (handleIrcLine(line) === "ping") ws.send(`PONG ${line.slice(5)}`);
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 300_000);
    };
  };
  connect();
}
