// !silence @user — pay SILENCE_COST from your purse to have the bot time
// someone out for SILENCE_SECONDS. The coin is taken up front (atomically,
// so two !silence at once can't overspend) and refunded if Twitch refuses
// the timeout — the target is a mod, already banned, or the channel hasn't
// granted the ban scope (the same token and scope auto-ban uses; see
// autoban.ts getBanToken).
//
// Needs the gold system on (isPointsEnabled); silent no-op otherwise, like
// !bribe and !rob. Dashboard switch: silence ("Silencing (!silence)").
//
// !silence <time> @user (either order) — mods only: a free timeout of any
// length up to Twitch's 2-week cap, e.g. !silence 5m @someone. Works whether
// or not gold or the paid switch is on (handleModSilenceCommand, called from
// main.ts ahead of the command-group gate). A viewer who adds a time gets
// told it's mod-only.

import { getBanToken } from "./autoban.ts";
import { COPPER_PER_GOLD, formatCoins } from "./coins.ts";
import { recordMonitorEvent } from "./db.ts";
import { adjustBalance, getBalance, isPointsEnabled, trySpend } from "./points_db.ts";
import { banChatUser, getUserIdByLogin, sendChatMessage } from "./twitch.ts";
import { pick } from "./utils.ts";

/** Price of one silence, in copper (50 gp). */
export const SILENCE_COST = 50 * COPPER_PER_GOLD;
/** How long the target is timed out. */
export const SILENCE_SECONDS = 5 * 60;

const SILENCE_LINES: Array<(name: string, target: string, cost: string) => string> = [
  (n, t, c) => `🤐 @${n} pays a hedge wizard ${c} to cast Silence on @${t}. Not a peep for 5 minutes.`,
  (n, t, c) => `🤐 @${n} slips the bard ${c} to drown out @${t} with a lute solo. @${t} is muted for 5 minutes.`,
  (n, t, c) => `🤐 For ${c}, the tavern keeper stuffs a rag in @${t}'s mouth on @${n}'s behalf. Back in 5 minutes.`,
  (n, t, c) => `🤐 @${n} hires a mime for ${c}. The mime traps @${t} in an invisible box for 5 minutes.`,
];

/** Twitch's timeout limits (Helix Ban User `duration`). */
export const MOD_SILENCE_MAX_SECONDS = 14 * 24 * 60 * 60;

const UNIT_SECONDS: Record<string, number> = {
  s: 1, sec: 1, secs: 1, second: 1, seconds: 1,
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
  h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
  d: 86400, day: 86400, days: 86400,
  w: 604800, wk: 604800, wks: 604800, week: 604800, weeks: 604800,
};

/** "5m", "30s", "1h30m", "2d", "1w" or a bare number of seconds (like
 * Twitch's own /timeout). Null if it isn't a duration or is zero. Not
 * clamped — the caller rejects anything over MOD_SILENCE_MAX_SECONDS. */
export function parseSilenceDuration(raw: string): number | null {
  const t = raw.trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t) > 0 ? Number(t) : null;
  const re = /(\d+(?:\.\d+)?)([a-z]+)/gy;
  let total = 0;
  let pos = 0;
  for (let m; (m = re.exec(t));) {
    const unit = UNIT_SECONDS[m[2]];
    if (!unit) return null;
    total += parseFloat(m[1]) * unit;
    pos = re.lastIndex;
  }
  if (pos !== t.length || pos === 0) return null;
  const secs = Math.round(total);
  return secs > 0 ? secs : null;
}

/** 300 -> "5m", 5400 -> "1h 30m", 90061 -> "1d 1h 1m 1s". */
export function formatSilenceDuration(secs: number): string {
  const parts: string[] = [];
  for (const [unit, n] of [["w", 604800], ["d", 86400], ["h", 3600], ["m", 60], ["s", 1]] as const) {
    if (secs >= n) {
      parts.push(`${Math.floor(secs / n)}${unit}`);
      secs %= n;
    }
  }
  return parts.join(" ") || "0s";
}

/** The mod form's arguments: a duration and an @user, in either order.
 * Null unless the message is !silence with exactly those two arguments and
 * one of them parses as a duration. `seconds` is null for an unparseable
 * time only when the other argument is clearly the @user. */
export function parseModSilence(chatMessage: string): { target: string; seconds: number | null; rawTime: string } | null {
  const m = chatMessage.trim().match(/^!silence\s+(\S+)\s+(\S+)\s*$/i);
  if (!m) return null;
  const [a, b] = [m[1], m[2]];
  const da = parseSilenceDuration(a);
  const db = parseSilenceDuration(b);
  let timeArg: string;
  let userArg: string;
  if (da !== null && db === null) [timeArg, userArg] = [a, b];
  else if (db !== null && da === null) [timeArg, userArg] = [b, a];
  else if (b.startsWith("@") && !a.startsWith("@")) [timeArg, userArg] = [a, b];
  else if (a.startsWith("@") && !b.startsWith("@")) [timeArg, userArg] = [b, a];
  else return null;
  return { target: userArg.replace(/^@/, "").toLowerCase(), seconds: parseSilenceDuration(timeArg), rawTime: timeArg };
}

/** Handles the mod-only !silence <time> @user. Returns true if the message
 * was the timed form from a mod (handled, whatever the outcome). Anything
 * else — a viewer, or plain !silence @user — falls through to
 * handleSilenceCommand. */
export async function handleModSilenceCommand(
  chatMessage: string,
  chatter: string,
  display: string,
  broadcasterId: string,
  isModerator: boolean,
): Promise<boolean> {
  if (!isModerator) return false;
  const parsed = parseModSilence(chatMessage);
  if (!parsed) return false;
  const say = (text: string) => sendChatMessage(`@${display} ${text}`, broadcasterId);
  const usage = "usage: !silence <time> @user — e.g. !silence 5m @someone (s/m/h/d/w, up to 2 weeks).";

  const { target, seconds, rawTime } = parsed;
  if (!/^[a-z0-9_]{1,25}$/.test(target)) {
    await say(usage);
    return true;
  }
  if (seconds === null) {
    await say(`I can't read "${rawTime}" as a time. ${usage}`);
    return true;
  }
  if (seconds > MOD_SILENCE_MAX_SECONDS) {
    await say("Twitch caps a timeout at 2 weeks — use a shorter time (or a ban).");
    return true;
  }
  if (target === chatter.toLowerCase()) {
    await say("silencing yourself? Just step away from the keyboard.");
    return true;
  }

  const targetId = await getUserIdByLogin(target);
  if (!targetId) {
    await say(`I can't find anyone called ${target}.`);
    return true;
  }
  if (targetId === broadcasterId) {
    await say("nobody silences the streamer. Nice try.");
    return true;
  }

  const auth = await getBanToken(broadcasterId);
  if ("problem" in auth) {
    await say("I'm not allowed to time people out here yet — the broadcaster needs to reconnect the bot and grant ban permission.");
    return true;
  }

  const length = formatSilenceDuration(seconds);
  const result = await banChatUser(auth.token, broadcasterId, broadcasterId, targetId, `Silenced by ${display} for ${length} (!silence)`, seconds);
  if (!result.ok) {
    await recordMonitorEvent("silence_failed", `${broadcasterId}: mod ${chatter} -> ${target} ${seconds}s — ${result.status} ${result.message}`);
    await say(`the spell fizzled — @${target} can't be silenced (mods and the already-banned are immune).`);
    return true;
  }
  await sendChatMessage(`🤐 @${display} casts Silence on @${target}. Not a peep for ${length}.`, broadcasterId);
  return true;
}

/** Handles !silence @user. Returns true if the message matched. */
export async function handleSilenceCommand(
  chatMessage: string,
  chatter: string,
  display: string,
  broadcasterId: string,
): Promise<boolean> {
  const m = chatMessage.trim().match(/^!silence(?:\s+@?(\S+))?/i);
  if (!m) return false;
  if (!(await isPointsEnabled(broadcasterId))) return true;
  const say = (text: string) => sendChatMessage(`@${display} ${text}`, broadcasterId);
  const cost = formatCoins(SILENCE_COST);

  if (parseModSilence(chatMessage)) {
    await say(`only mods can pick the length. !silence @user costs ${cost} for a 5-minute timeout.`);
    return true;
  }

  const target = (m[1] ?? "").toLowerCase();
  if (!/^[a-z0-9_]{1,25}$/.test(target)) {
    await say(`usage: !silence @user — pay ${cost} to time someone out for 5 minutes.`);
    return true;
  }
  if (target === chatter.toLowerCase()) {
    await say("you can just stop typing, you know. No charge.");
    return true;
  }

  const balance = (await getBalance(broadcasterId, chatter))?.balance ?? 0;
  if (balance < SILENCE_COST) {
    await say(`a silence costs ${cost} — you only have ${formatCoins(balance)}.`);
    return true;
  }

  const targetId = await getUserIdByLogin(target);
  if (!targetId) {
    await say(`I can't find anyone called ${target}.`);
    return true;
  }
  if (targetId === broadcasterId) {
    await say("nobody silences the streamer. Nice try.");
    return true;
  }

  const auth = await getBanToken(broadcasterId);
  if ("problem" in auth) {
    await say("I'm not allowed to time people out here yet — the broadcaster needs to reconnect the bot and grant ban permission. No coin taken.");
    return true;
  }

  if (!(await trySpend(broadcasterId, chatter, SILENCE_COST))) {
    await say(`a silence costs ${cost} and your purse is short.`);
    return true;
  }

  const result = await banChatUser(auth.token, broadcasterId, broadcasterId, targetId, `Silenced by ${display} for ${cost} (!silence)`, SILENCE_SECONDS);
  if (!result.ok) {
    await adjustBalance(broadcasterId, chatter, display, SILENCE_COST);
    await recordMonitorEvent("silence_failed", `${broadcasterId}: ${target} — ${result.status} ${result.message}`);
    await say(`the spell fizzled — @${target} can't be silenced (mods and the already-banned are immune). Your ${cost} is refunded.`);
    return true;
  }

  const left = (await getBalance(broadcasterId, chatter))?.balance ?? 0;
  await sendChatMessage(`${pick(SILENCE_LINES)(display, target, cost)} (${formatCoins(left)} left)`, broadcasterId);
  return true;
}
