// Real Twitch commercial-break ("ad") detection + reminders — distinct
// from the D&D-flavored open-stall merchant "ads" in merchant.ts, which
// are flavor text only. This talks to Twitch's actual Get Ad Schedule API
// using the broadcaster's own OAuth token (channel:read:ads scope,
// requested during /connect and stored in broadcaster_ad_tokens).
//
// !adcheck reports live status from that API when available, falling back
// to a manually logged timestamp (!adslogged) for channels that haven't
// (re)granted the scope yet, or whenever Twitch has nothing to report.

import {
  getAdTracking,
  getBroadcasterAdToken,
  recordManualAdTrigger,
  saveBroadcasterAdToken,
} from "./ads_db.ts";
import { getBroadcaster, getCustomCommand } from "./db.ts";
import { type AdSchedule, type AdSnoozeResult, fetchAdSchedule, refreshUserToken, sendChatMessage, snoozeNextAd } from "./twitch.ts";

const AD_REMINDER_MINUTES = Math.max(1, Number(Deno.env.get("AD_REMINDER_MINUTES") ?? "20"));

/** Scope for !snooze (Snooze Next Ad). Optional on /connect: channels
 * without it just get a reconnect hint when someone types !snooze. */
export const ADS_MANAGE_SCOPE = "channel:manage:ads";

/** Twitch documents last_ad_at/next_ad_at as RFC3339 but sends Unix
 * seconds (and Snooze Next Ad always does); accepts both. 0 when empty or
 * unparseable. */
export function parseTwitchTime(value: string): number {
  if (!value) return 0;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return n < 1e12 ? n * 1000 : n;
  }
  return Date.parse(value) || 0;
}

function minutesSince(msOrIso: number | string): number | null {
  const ts = typeof msOrIso === "number" ? msOrIso : parseTwitchTime(msOrIso);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return Math.max(0, Math.round((Date.now() - ts) / 60_000));
}

function minutesUntil(iso: string): number | null {
  const ts = parseTwitchTime(iso);
  if (!ts) return null;
  return Math.round((ts - Date.now()) / 60_000);
}

/** A valid broadcaster ad-schedule token, refreshing (and persisting the
 * refresh) if the stored one is expiring soon. Returns null if this
 * channel has never granted channel:read:ads, or the refresh itself fails
 * (revoked) — either way the mod needs to (re)visit /connect. */
export async function getValidAdToken(broadcasterId: string): Promise<string | null> {
  const row = await getBroadcasterAdToken(broadcasterId);
  if (!row) return null;
  if (Date.now() < Number(row.expires_at) - 60_000) {
    return String(row.access_token);
  }
  try {
    const refreshed = await refreshUserToken(String(row.refresh_token));
    const expiresAt = Date.now() + Math.max(0, Number(refreshed.expires_in ?? 0) * 1000 - 60_000);
    const scope = Array.isArray(refreshed.scope) ? refreshed.scope.join(" ") : String(row.scope ?? "");
    await saveBroadcasterAdToken(
      broadcasterId,
      refreshed.access_token,
      refreshed.refresh_token ?? String(row.refresh_token),
      scope,
      expiresAt,
    );
    return String(refreshed.access_token);
  } catch (_e) {
    return null;
  }
}

/** Handles !adcheck (status) and !adslogged (manual mark). Both mod/
 * broadcaster only. Returns true if the message matched. */
export async function handleAdCommand(
  chatMessage: string,
  display: string,
  broadcasterId: string,
  isModerator: boolean,
  baseUrl: string,
): Promise<boolean> {
  const trimmed = chatMessage.trim();
  const isCheck = /^!adcheck$/i.test(trimmed);
  const isLog = /^!adslogged$/i.test(trimmed);
  if (!isCheck && !isLog) return false;

  if (!isModerator) {
    await sendChatMessage(
      `@${display} only the broadcaster or a moderator can use ${isCheck ? "!adcheck" : "!adslogged"}.`,
      broadcasterId,
    );
    return true;
  }

  if (isLog) {
    await recordManualAdTrigger(broadcasterId, display);
    await sendChatMessage(
      `@${display} 📺 Logged — ad break marked as just run. !adcheck will flag it again in ~${AD_REMINDER_MINUTES} min if nothing else rolls first.`,
      broadcasterId,
    );
    return true;
  }

  // !adcheck
  const tracking = await getAdTracking(broadcasterId);
  const manualAgo = tracking?.last_ad_at ? minutesSince(Number(tracking.last_ad_at)) : null;

  const token = await getValidAdToken(broadcasterId);
  if (!token) {
    const bits = [
      `@${display} 📺 Can't read Twitch's ad schedule yet — reconnect at ${baseUrl}/connect to grant ad-read access.`,
      `Last ad: ${manualAgo !== null ? `~${manualAgo} min ago (manually logged)` : "not logged yet — run !adslogged right after you roll one"}.`,
      `Next ad: unknown until reconnected.`,
    ];
    if (manualAgo !== null && manualAgo >= AD_REMINDER_MINUTES) {
      bits.push(`⚠️ that's over ${AD_REMINDER_MINUTES} min — might be time to roll ads.`);
    }
    await sendChatMessage(bits.join(" "), broadcasterId);
    return true;
  }

  let schedule;
  try {
    schedule = await fetchAdSchedule(token, broadcasterId);
  } catch (_e) {
    await sendChatMessage(`@${display} 📺 Twitch's ad schedule API didn't respond — try again shortly.`, broadcasterId);
    return true;
  }

  if (!schedule || (!schedule.nextAdAt && !schedule.lastAdAt)) {
    const bits = [
      `@${display} 📺 No ad schedule data right now (stream may be offline or not yet monetized).`,
      `Last ad: ${manualAgo !== null ? `~${manualAgo} min ago (manually logged)` : "not logged"}.`,
      `Next ad: not scheduled.`,
    ];
    await sendChatMessage(bits.join(" "), broadcasterId);
    return true;
  }

  const apiAgo = schedule.lastAdAt ? minutesSince(schedule.lastAdAt) : null;
  const untilNext = schedule.nextAdAt ? minutesUntil(schedule.nextAdAt) : null;
  const mostRecentAgo = [apiAgo, manualAgo]
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b)[0] ?? null;

  // Lead with the two things asked for at a glance — how long ago the last
  // ad ran, and when the next one can run — then duration/snoozes/warning.
  const bits: string[] = [];
  bits.push(`Last ad: ${mostRecentAgo !== null ? `~${mostRecentAgo} min ago` : "unknown"}`);
  bits.push(
    untilNext === null
      ? "Next ad: not scheduled"
      : untilNext <= 0
        ? "⚠️ Next ad: due now"
        : `Next ad: in ~${untilNext} min`,
  );
  bits.push(`${schedule.durationSeconds || "?"}s long`);
  bits.push(`${schedule.snoozeCount} snooze${schedule.snoozeCount === 1 ? "" : "s"} left`);
  if (mostRecentAgo !== null && mostRecentAgo >= AD_REMINDER_MINUTES && (untilNext === null || untilNext > 2)) {
    bits.push(`⚠️ over ${AD_REMINDER_MINUTES} min since the last ad`);
  }

  await sendChatMessage(`@${display} 📺 Ad status: ${bits.join(" | ")}.`, broadcasterId);
  return true;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "in ~N min" (or "now") for a Twitch time; null when there isn't one. */
function inMinutes(value: string, now: number): string | null {
  const at = parseTwitchTime(value);
  if (!at) return null;
  const min = Math.round((at - now) / 60_000);
  return min <= 0 ? "now" : `in ~${min} min`;
}

/** The chat line for a Snooze Next Ad result. `schedule` is a fresh Get Ad
 * Schedule read, used on a 429 to tell "no snoozes left" from "Twitch is
 * busy". Pure, so it's tested on its own. */
export function snoozeReply(
  display: string,
  result: AdSnoozeResult,
  schedule: AdSchedule | null,
  reconnect: string,
  now = Date.now(),
): string {
  const who = `@${display} 📺`;
  if (result.status === 200) {
    const next = inMinutes(result.nextAdAt, now);
    const bits = [`${who} Ad snoozed 5 min.`, next ? `Next ad ${next}.` : ""];
    if (result.snoozeCount > 0) {
      bits.push(`${plural(result.snoozeCount, "snooze")} left.`);
    } else {
      const refill = inMinutes(result.snoozeRefreshAt, now);
      bits.push(`That was the last snooze${refill && refill !== "now" ? ` — another one comes ${refill}` : ""}.`);
    }
    return bits.filter(Boolean).join(" ");
  }
  if (result.status === 400) return `${who} No ad is scheduled right now, so there's nothing to snooze.`;
  if (result.status === 401 || result.status === 403) return `${who} I can't snooze ads yet — ${reconnect}.`;
  if (result.status === 429) {
    if (schedule && schedule.snoozeCount === 0) {
      const next = inMinutes(schedule.nextAdAt, now);
      const refill = inMinutes(schedule.snoozeRefreshAt, now);
      return [
        `${who} No snoozes left.`,
        next ? `Next ad ${next}.` : "",
        refill && refill !== "now" ? `Another snooze comes ${refill}.` : "",
      ].filter(Boolean).join(" ");
    }
    return `${who} Twitch is still busy with another ad or snooze — try !snooze again in a few seconds.`;
  }
  return `${who} Twitch didn't snooze the ad${result.status ? ` (error ${result.status})` : ""} — try again shortly.`;
}

export interface SnoozeDeps {
  send: (text: string, broadcasterId: string) => Promise<unknown>;
  hasCustomCommand: (broadcasterId: string, name: string) => Promise<boolean>;
  isLive: (broadcasterId: string) => Promise<boolean>;
  /** Broadcaster token that holds channel:manage:ads, or null. */
  token: (broadcasterId: string) => Promise<string | null>;
  snooze: (token: string, broadcasterId: string) => Promise<AdSnoozeResult>;
  schedule: (token: string, broadcasterId: string) => Promise<AdSchedule | null>;
}

/** A valid broadcaster token, but only if it was granted channel:manage:ads. */
export async function getAdManageToken(broadcasterId: string): Promise<string | null> {
  const token = await getValidAdToken(broadcasterId);
  if (!token) return null;
  const row = await getBroadcasterAdToken(broadcasterId);
  return String(row?.scope ?? "").split(/\s+/).includes(ADS_MANAGE_SCOPE) ? token : null;
}

const defaultSnoozeDeps: SnoozeDeps = {
  send: (text, id) => sendChatMessage(text, id),
  hasCustomCommand: async (id, name) => Boolean(await getCustomCommand(id, name)),
  isLive: async (id) => Number((await getBroadcaster(id))?.is_live) === 1,
  token: getAdManageToken,
  snooze: snoozeNextAd,
  schedule: async (token, id) => {
    try {
      return await fetchAdSchedule(token, id);
    } catch (_e) {
      return null;
    }
  },
};

/** !snooze — broadcaster/mods push Twitch's next scheduled ad back 5 min
 * (Snooze Next Ad). Returns true if the message matched. A channel's own
 * custom !snooze wins. */
export async function handleSnoozeCommand(
  chatMessage: string,
  display: string,
  broadcasterId: string,
  isModerator: boolean,
  baseUrl: string,
  deps: SnoozeDeps = defaultSnoozeDeps,
): Promise<boolean> {
  if (!/^!snooze$/i.test(chatMessage.trim())) return false;
  if (await deps.hasCustomCommand(broadcasterId, "snooze")) return false;
  if (!isModerator) {
    await deps.send(`@${display} only the broadcaster or a moderator can use !snooze.`, broadcasterId);
    return true;
  }
  const reconnect = `the broadcaster needs to reconnect at ${baseUrl}/connect and approve the new permissions`;
  if (!(await deps.isLive(broadcasterId))) {
    await deps.send(`@${display} 📺 The stream isn't live, so there's no ad to snooze.`, broadcasterId);
    return true;
  }
  const token = await deps.token(broadcasterId);
  if (!token) {
    await deps.send(`@${display} 📺 I can't snooze ads yet — ${reconnect}.`, broadcasterId);
    return true;
  }
  const result = await deps.snooze(token, broadcasterId);
  const schedule = result.status === 429 ? await deps.schedule(token, broadcasterId) : null;
  await deps.send(snoozeReply(display, result, schedule, reconnect), broadcasterId);
  return true;
}
