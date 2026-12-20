// GuildScribe — autohunt. `!autohunt [duration]` sends your saved hero out on a
// timed hunting trip: roughly every AUTOHUNT_BOUT_MINUTES (default 5) the hero
// takes on a level-appropriate monster using the exact same dice engine as
// `!dndduel` (simulateMonsterFight in combat.ts), earning the same XP and
// loot per win. Modeled on Hunt & Hoard's !autohunt.
//
//   !autohunt [20m|1h|1hr|2hrs|1h30m|45]   start (bare number = minutes)
//   !autohunt status              or !autohuntstatus — progress so far
//   !autohunt stop                or !autohuntstop   — recall early, with a report
//
// How it runs: a session is just a row with a schedule, and bouts are *settled* — simulated with real
// dice, paid out, and reported in ONE chat message — whenever something looks
// at the session: the autohunt cron (autohunt_cron.ts, every few minutes) or the
// hero's own !autohunt / status / stop. Settling is claimed atomically
// (claimAutohuntBouts), so the cron and a viewer can't both pay the same bout.
//
// Every bout starts at full HP, so a loss costs a bout's XP and loot,
// nothing more.

import { getCharacter } from "./db.ts";
import { recordMonsterOutcome, summonMonster } from "./bestiary.ts";
import { recordBattle } from "./battle_log.ts";
import { simulateMonsterFight } from "./battle.ts";
import { awardMonsterXp } from "./characters.ts";
import { awardMonsterLoot } from "./loot.ts";
import { awardWowDrop, bestDropIn, QUALITY_ICON } from "./wow_loot.ts";
import { formatCoins } from "./coins.ts";
import { claimHunt, getHuntCooldownMs, stampHunt } from "./huntcooldown.ts";
import { sendChatMessages } from "./twitch.ts";
import { saveReplyPage } from "./replypages.ts";
import { getReplyInitiator, sendWhisperParts, WHISPER_MAX } from "./whisper.ts";
import { healthFirst, splitChatMessage } from "./utils.ts";
import { creditBounty } from "./hoard.ts";
import {
  addAutohuntProgress,
  bumpAutohuntReports,
  type AutohuntSession,
  claimAutohuntBouts,
  countAutohuntSessions,
  createAutohuntSession,
  deleteAutohuntSession,
  getAutohuntSession,
  listAutohuntSessions,
} from "./autohunt_db.ts";
import { optNum, optWord } from "./channel_options.ts";

const MIN = 60_000;
const envMinutes = (name: string, fallback: number) => {
  const n = Math.floor(Number(Deno.env.get(name) ?? ""));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const BOUT_INTERVAL_MS = envMinutes("AUTOHUNT_BOUT_MINUTES", 5) * MIN;
export const DEFAULT_DURATION_MS = 15 * MIN;
export const MIN_DURATION_MS = 10 * MIN;
export const MAX_DURATION_MS = 120 * MIN;
/** Hunters allowed at once per channel — bounds both chat noise and cron work.
 * A per-channel option (channel_options.ts: autohunt.max), default AUTOHUNT_MAX_ACTIVE (10). */
const MAX_BOUTS_PER_SETTLE = Math.ceil(MAX_DURATION_MS / BOUT_INTERVAL_MS);
/** Unprompted (cron) reports that @-tag the hunter; later ones use the plain
 * name so a long hunt doesn't ping the same viewer every 15 minutes. Reports
 * the hunter asks for (!autohunt, status, stop) always tag them. */
export const TAGGED_REPORTS = 2;
/** Bouts spelled out individually in a report's one-line chat summary; the
 * full report (reply page and whisper) lists every bout of the trip. */
const MAX_LISTED_BOUTS = 3;

/** "20m", "1h", "1hr", "2hrs", "1.5 hours", "1hr 30min" or a bare number of
 * minutes; empty = default. Spaces are ignored. Returns null if unparseable,
 * otherwise clamps to [MIN, MAX]. */
export function parseDuration(raw: string): number | null {
  const t = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (!t) return DEFAULT_DURATION_MS;
  const clamp = (ms: number) => Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, ms));
  if (/^\d+$/.test(t)) return clamp(parseInt(t, 10) * MIN);
  const m = t.match(/^(?:(\d+(?:\.\d+)?)(?:h|hr|hrs|hour|hours))?(?:(\d+)(?:m|min|mins|minute|minutes))?$/);
  if (!m || (!m[1] && !m[2])) return null;
  const ms = Math.round((parseFloat(m[1] || "0") * 60 + parseInt(m[2] || "0", 10)) * MIN);
  return ms > 0 ? clamp(ms) : null;
}

export function formatDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / MIN));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}h${m}m`;
  return h ? `${h}h` : `${m}m`;
}

/** How many bouts are due at `now` for a session whose next bout is `nextAt`. */
export function dueBouts(nextAt: number, endsAt: number, now: number, intervalMs = BOUT_INTERVAL_MS): number {
  const cutoff = Math.min(now, endsAt);
  if (nextAt > cutoff) return 0;
  return Math.min(MAX_BOUTS_PER_SETTLE, Math.floor((cutoff - nextAt) / intervalMs) + 1);
}

const tally = (s: { wins: number; losses: number }) => `${s.wins}W/${s.losses}L`;

/** A settle's report. `text` lists every bout of the trip so far; when that
 * is too long for one chat message, `summary` is posted instead with a link
 * to the full text, which is also whispered to the hunter who asked for it
 * (summarizeLongReply in twitch.ts). */
export interface AutohuntReport {
  text: string;
  summary?: string;
  /** For whispers: one short line (totals, no bout list) — the full report
   * goes on the hunter's reply page, linked at the end of the whisper. */
  brief: string;
  /** The full report for that page, one bout per line. */
  detail: string;
  /** The hunter's login: whose reply page the full report goes on. */
  login: string;
  /** The hunter's whole-trip tally, for a combined report of several
   * hunters (postAutohuntReports). `done`: this settle ended the trip. */
  hunter: { name: string; wins: number; losses: number; done: boolean };
  /** Twitch user ID to whisper unprompted reports to ('' = unknown: chat only). */
  userId: string;
}

/** Where a channel's reports go (channel_options.ts: autohunt.reports):
 * whispered to each hunter (default) or posted in chat. */
async function whisperReports(broadcasterId: string): Promise<boolean> {
  return (await optWord(broadcasterId, "autohunt.reports")) !== "chat";
}

/** Whispers a report to its hunter: one short line with the totals and a
 * link to the full bout-by-bout report on their reply page (replypages.ts).
 * False when it can't be whispered (no user ID, whispers not set up, or
 * refused). */
async function whisperReport(r: AutohuntReport, broadcasterId: string): Promise<boolean> {
  if (!r.userId) return false;
  let body = r.brief;
  try {
    const link = await saveReplyPage(broadcasterId, r.login, r.brief, r.detail);
    body += ` 📜 Full report: ${link}`;
  } catch (err) {
    console.error("autohunt: saveReplyPage failed", err);
  }
  const parts = splitChatMessage(body, WHISPER_MAX).filter((p) => p.trim());
  return sendWhisperParts(r.userId, parts);
}

/** Posts a settle's report in chat (see AutohuntReport). */
export function postAutohuntReport(report: AutohuntReport, broadcasterId: string) {
  return sendChatMessages(report.text, broadcasterId, { summary: report.summary });
}

/** Delivers a report the hunter asked for (!autohunt status/stop). When the
 * channel whispers reports it is whispered only — chat just gets a short
 * pointer (or a note that the whisper couldn't be sent), never the report. */
async function deliverDirectReport(report: AutohuntReport, display: string, broadcasterId: string) {
  if (!(await whisperReports(broadcasterId))) return postAutohuntReport(report, broadcasterId);
  if (!report.userId) report.userId = getReplyInitiator()?.userId ?? "";
  const ok = await whisperReport(report, broadcasterId);
  return sendChatMessages(
    ok
      ? `@${display} 🏹 your autohunt report was whispered to you.`
      : `@${display} 🏹 I couldn't whisper your autohunt report — check that your whispers are open.`,
    broadcasterId,
  );
}

/** Delivers unprompted (cron) reports. When the channel whispers reports (the
 * default), nothing is posted in chat and nothing is whispered mid-trip: each
 * hunter gets ONE whisper when their trip ends — the totals and a link to the
 * full report. One that can't be whispered is skipped (!autohunt status still
 * works while the trip runs). Only when the channel posts
 * reports in chat do several hunters' reports become ONE message: every
 * hunter currently out (settled this time or not) with their trip's W/L,
 * plus any whose trip just ended, pointing to !autohunt status for the
 * details. Every hunter is @-tagged, so the roll call shows their real name
 * (not their nickname) and pings them. */
export async function postAutohuntReports(reports: AutohuntReport[], broadcasterId: string) {
  if (await whisperReports(broadcasterId)) {
    let ok = true;
    for (const r of reports) if (r.hunter.done && !(await whisperReport(r, broadcasterId))) ok = false;
    return ok;
  }
  if (reports.length === 1) return postAutohuntReport(reports[0], broadcasterId);
  const hunters = (await listAutohuntSessions(broadcasterId))
    .map((s) => ({ name: s.display_name, wins: s.wins, losses: s.losses, done: false }));
  for (const r of reports) if (r.hunter.done) hunters.push(r.hunter);
  const roll = hunters.map((h) => `@${h.name} ${tally(h)}${h.done ? " (done)" : ""}`).join(" | ");
  return sendChatMessages(
    `🏹 Autohunting (${hunters.length}): ${roll} — use !autohunt status for detailed info.`,
    broadcasterId,
  );
}

/** The trip's bout log, numbered: "1. ✔ beat … · 2. ✘ fell to …". */
const tripLog = (log: string) =>
  log.split("\n").filter((l) => l.trim()).map((l, i) => `${i + 1}. ${l}`).join(" · ");

/** The full report for the reply page (shown under the headline): one
 * numbered line per bout of the trip. */
const fullDetail = (headline: string, log: string) =>
  log.split("\n").filter((l) => l.trim()).map((l, i) => `${i + 1}. ${l}`).join("\n") || headline;

/**
 * Simulates and pays every bout that is due for one session, and returns the
 * report to post (or null when nothing was due or another settler got
 * there first). `forceEnd` closes the session after settling (used by stop).
 * Deletes the session once it has run its full time.
 */
export async function settleAutohunt(
  session: AutohuntSession,
  opts: { forceEnd?: boolean; now?: number; direct?: boolean } = {},
): Promise<AutohuntReport | null> {
  const { broadcaster_id: bid, username } = session;
  const now = opts.now ?? Date.now();
  // Bouts are spaced by the bout interval or the channel's hunting cooldown,
  // whichever is longer, so a long cooldown slows an autohunt down.
  const intervalMs = Math.max(BOUT_INTERVAL_MS, await getHuntCooldownMs(bid));
  const count = dueBouts(session.next_at, session.ends_at, now, intervalMs);
  const expired = now >= session.ends_at;
  const closing = expired || !!opts.forceEnd;
  if (count === 0 && !closing) return null;

  // Claim the due bouts before paying anything. When closing with nothing
  // due there is nothing to claim; the delete below is idempotent.
  if (count > 0) {
    const claimed = await claimAutohuntBouts(bid, username, session.next_at, session.next_at + count * intervalMs);
    if (!claimed) return null;
  }

  // Tag the hunter when they asked for this report, or for the first
  // TAGGED_REPORTS unprompted ones. Read the live count: the caller's copy of
  // the session may be stale.
  const sent = (await getAutohuntSession(bid, username))?.reports_sent ?? session.reports_sent;
  const tag = opts.direct || sent < TAGGED_REPORTS ? "@" : "";
  if (!opts.direct) await bumpAutohuntReports(bid, username);

  const lines: string[] = [];
  let wins = 0;
  let losses = 0;
  let xp = 0;
  let copper = 0;
  let levels = 0;
  let lastLevel: number | undefined;
  let missing = false;
  /** The hero's health after the latest bout (each bout starts fresh), for the front of the report. */
  let health = "";

  for (let i = 0; i < count; i++) {
    // Re-read every bout: a level-up mid-trip changes what the hero fights.
    const c = await getCharacter(username, bid);
    if (!c) {
      missing = true;
      break;
    }
    // From the channel's live bestiary, level-scaled then adapted (bestiary.ts).
    const monster = (await summonMonster(bid, c.level, null, { azeroth: !!c.wow }))!;
    const fight = simulateMonsterFight(c, session.display_name, monster);
    await recordMonsterOutcome(bid, monster.name, fight.won, c.level);
    await recordBattle(bid, { kind: "autohunt", side: String(session.display_name), foe: monster.name, outcome: fight.won ? "win" : "loss" });
    if (fight.won) {
      wins++;
      const gained = await awardMonsterXp(username, monster.cr, bid);
      if (gained) {
        xp += gained.gained;
        if (gained.leveledTo) {
          levels++;
          lastLevel = gained.leveledTo;
        }
      }
      const paid = await awardMonsterLoot([username], monster.cr, bid);
      copper += paid?.[0]?.copper ?? 0;
      // A WoW hero's kill drops an item too (wow_loot.ts); gray junk is sold on the spot.
      let drop = "";
      if (c.wow) {
        const w = await awardWowDrop(bid, username, monster.name, monster.cr, monster.crValue);
        copper += w.copper;
        drop = ` 🎁 ${QUALITY_ICON[w.drop.quality]} [${w.drop.item}]${w.tag}${w.copper ? " (sold)" : ""}`;
      }
      // Hunt and Hoard bounties count autohunt kills too (no-op with monster hunts off).
      const bounty = await creditBounty(bid, username, monster.name);
      health = `❤️ ${Math.max(0, fight.playerHp)}/${c.hpMax} HP`;
      lines.push(`✔ beat ${monster.name} in ${fight.rounds} rd${fight.rounds === 1 ? "" : "s"} (you ${fight.playerHp}/${c.hpMax} HP)${drop}${bounty}`);
    } else {
      losses++;
      health = `❤️ 0/${c.hpMax} HP`;
      lines.push(`✘ fell to ${monster.name} (it kept ${fight.monsterHp}/${monster.hp} HP)`);
    }
  }

  if (wins + losses > 0) {
    // Manual hunts respect the cooldown from the hero's latest bout.
    await stampHunt(bid, [username], now);
    await addAutohuntProgress(bid, username, { bouts: wins + losses, wins, losses, xp, copper, levels, lines });
  }

  const name = session.display_name;
  if (missing) {
    await deleteAutohuntSession(bid, username);
    const brief = "🏹 your hero is no longer on the roster, so the autohunt is called off.";
    const text = `${tag}${name} your hero is no longer on the roster, so the autohunt is called off.`;
    return { text, brief, detail: brief, login: username, userId: session.user_id, hunter: { name, wins: session.wins + wins, losses: session.losses + losses, done: true } };
  }
  // A summary sent for a viewer's own command gets their @ prepended by
  // summarizeLongReply; an unprompted one names the hunter itself.
  const lead = opts.direct ? "" : `${tag}${name} `;

  const shown = lines.slice(0, MAX_LISTED_BOUTS).join(" · ") +
    (lines.length > MAX_LISTED_BOUTS ? ` · …and ${lines.length - MAX_LISTED_BOUTS} more` : "");
  const best = bestDropIn(lines.join("\n"));
  const gains = `+${xp} XP${copper > 0 ? `, 🪙 +${formatCoins(copper)}` : ""}${best ? `, 🎁 best drop ${best}` : ""}`;
  const levelNote = levels > 0 ? ` 🎉 Leveled up to ${lastLevel}!` : "";

  // Re-read for the whole trip's tally and bout log, this settle included.
  const fresh = (await getAutohuntSession(bid, username)) ?? session;
  const all = tripLog(fresh.log);

  if (closing) {
    await deleteAutohuntSession(bid, username);
    const why = opts.forceEnd && !expired ? "recalled early" : "time's up";
    const total = `${fresh.bouts} bout${fresh.bouts === 1 ? "" : "s"} (${tally(fresh)}), +${fresh.total_xp} XP` +
      (fresh.total_copper > 0 ? `, 🪙 +${formatCoins(fresh.total_copper)}` : "");
    const recent = lines.length ? `Latest: ${shown}. ` : "";
    const battles = all ? `Battles: ${all}. ` : "";
    const lv = fresh.levels_gained > 0 ? ` 🎉 Leveled up ${fresh.levels_gained} time${fresh.levels_gained === 1 ? "" : "s"}!` : "";
    const tripBest = bestDropIn(fresh.log);
    // Measure to the scheduled end, not to now: an offline channel's session is
    // only settled once the stream returns, possibly hours after it finished.
    const ran = Math.min(now, fresh.ends_at) - fresh.started_at;
    const head = `🏹 autohunt over after ${formatDuration(ran)} (${why}): `;
    const tail = `Trip total: ${total}.${tripBest ? ` 🎁 Best drop: ${tripBest}.` : ""}${lv}`;
    return {
      text: healthFirst(health, `${tag}${name} ${head}${battles}${tail}`),
      summary: healthFirst(health, `${lead}${head}${recent}${tail}`),
      brief: healthFirst(health, `${head}${tail}`),
      detail: fullDetail(`${head}${tail}`, fresh.log),
      login: username,
      hunter: { name, wins: fresh.wins, losses: fresh.losses, done: true },
      userId: session.user_id,
    };
  }

  const left = formatDuration(session.ends_at - now);
  // The count and W/L cover the whole trip so far, not just this settle.
  const head = `🏹 autohunt report — ${fresh.bouts} bout${fresh.bouts === 1 ? "" : "s"} (${tally(fresh)})`;
  const tail = `${gains}${levelNote} | ${left} left.`;
  return {
    text: healthFirst(health, `${tag}${name} ${head} | ${tail} Trip so far: ${all}.`),
    summary: healthFirst(health, `${lead}${head}: ${shown} | ${tail}`),
    brief: healthFirst(health, `${head} | ${tail}`),
    detail: fullDetail(`${head} | ${tail}`, fresh.log),
    login: username,
    hunter: { name, wins: fresh.wins, losses: fresh.losses, done: false },
    userId: session.user_id,
  };
}

/** Settles every bout already due for the channel's hunters (or just
 * `username`'s) and posts the reports, as the cron would. For callers that
 * read balances and must count loot from bouts fought since the last cron
 * run (!gold today). Never throws: an unsettled bout just stays for the cron. */
export async function settleDueAutohunts(broadcasterId: string, username?: string): Promise<void> {
  try {
    const now = Date.now();
    const sessions = (await listAutohuntSessions(broadcasterId))
      .filter((s) => !username || s.username === username.toLowerCase());
    const reports: AutohuntReport[] = [];
    for (const session of sessions) {
      const report = await settleAutohunt(session, { now });
      if (report) reports.push(report);
    }
    if (reports.length) await postAutohuntReports(reports, broadcasterId);
  } catch (e) {
    console.error("settleDueAutohunts failed", e);
  }
}

/** Handles !autohunt, !autohunt status|stop, !autohuntstatus, !autohuntstop. */
/** "!auto hunt 1h" / "!auto-hunt" / "!auto_hunt status" → "!autohunt …", so
 * the spaced spelling works everywhere !autohunt does (main.ts rewrites the
 * message before the switch, lock and handler checks). Also the split
 * status/stop words: "!auto hunt stop" → "!autohunt stop". */
export function normalizeAutohuntSpelling(message: string): string {
  return message.replace(/^!auto[\s_-]+hunt(?=\s|$|status\b|stop\b)/i, "!autohunt");
}

export async function handleAutohuntCommand(
  chatMessage: string,
  chatter: string,
  display: string,
  broadcasterId: string,
): Promise<boolean> {
  const m = chatMessage.trim().match(/^!autohunt(status|stop)?(?:\s+(.*))?$/i);
  if (!m) return false;
  const user = chatter.toLowerCase();
  const arg = (m[2] ?? "").trim();
  let sub = (m[1] ?? "").toLowerCase();
  if (!sub && /^(status|stop)$/i.test(arg)) sub = arg.toLowerCase();

  const say = (text: string) => sendChatMessages(text, broadcasterId);
  const existing = await getAutohuntSession(broadcasterId, user);

  if (sub === "status") {
    if (!existing) {
      await say(`@${display} no autohunt is running for you. Start one with !autohunt [20m|1h].`);
      return true;
    }
    // Pay anything already due so the numbers below are current.
    const report = await settleAutohunt(existing, { direct: true });
    if (report) await deliverDirectReport(report, display, broadcasterId);
    const s = await getAutohuntSession(broadcasterId, user);
    if (!s) return true; // that settle ended the session
    if (!report) {
      await say(
        `@${display} 🏹 autohunt in progress: ${s.bouts} bout${s.bouts === 1 ? "" : "s"} so far (${tally(s)}), +${s.total_xp} XP` +
          `${s.total_copper > 0 ? `, 🪙 +${formatCoins(s.total_copper)}` : ""}. Next bout in ~${
            formatDuration(Math.max(0, s.next_at - Date.now()))
          }, ${formatDuration(s.ends_at - Date.now())} left. !autohunt stop recalls your hero.`,
      );
    }
    return true;
  }

  if (sub === "stop") {
    if (!existing) {
      await say(`@${display} no autohunt is running for you.`);
      return true;
    }
    const report = await settleAutohunt(existing, { forceEnd: true, direct: true });
    // null means the cron settled it in the same instant; the session is gone either way.
    if (report) await deliverDirectReport(report, display, broadcasterId);
    else await say(`@${display} 🏹 your autohunt has already wrapped up.`);
    return true;
  }

  // Start
  const char = await getCharacter(user, broadcasterId);
  if (!char) {
    await say(`@${display} you need a saved character to send out hunting — try !createchar first.`);
    return true;
  }
  if (existing && Date.now() >= existing.ends_at) {
    // Finished but not yet settled (the cron skips offline channels): wrap it up now.
    const report = await settleAutohunt(existing, { direct: true });
    if (report) await deliverDirectReport(report, display, broadcasterId);
    else await say(`@${display} 🏹 your autohunt has already wrapped up.`);
    return true;
  }
  if (existing) {
    await say(
      `@${display} your hero is already out hunting (${formatDuration(existing.ends_at - Date.now())} left). ` +
        `!autohunt status to check in, !autohunt stop to recall.`,
    );
    return true;
  }
  const duration = parseDuration(arg);
  if (duration === null) {
    await say(
      `@${display} I couldn't read that duration. Try !autohunt 20m, !autohunt 1hr, !autohunt 1h30m or just !autohunt (${
        formatDuration(DEFAULT_DURATION_MS)
      }). Allowed: ${formatDuration(MIN_DURATION_MS)}–${formatDuration(MAX_DURATION_MS)}.`,
    );
    return true;
  }
  const maxActive = await optNum(broadcasterId, "autohunt.max");
  if (await countAutohuntSessions(broadcasterId) >= maxActive) {
    await say(`@${display} the hunting grounds are crowded (${maxActive} heroes out already) — try again shortly.`);
    return true;
  }
  // Starting a hunt is subject to the same cooldown as every other hunt.
  if (!(await claimHunt(broadcasterId, [user], display, { self: user }))) return true;
  const firstBoutIn = Math.max(BOUT_INTERVAL_MS, await getHuntCooldownMs(broadcasterId));
  const now = Date.now();
  await createAutohuntSession({
    broadcaster_id: broadcasterId,
    username: user,
    display_name: display,
    user_id: getReplyInitiator()?.userId ?? "",
    started_at: now,
    ends_at: now + duration,
    next_at: now + firstBoutIn, // first bout one interval (or cooldown) in, so a quick !autohunt stop can't be abused
    bouts: 0,
    wins: 0,
    losses: 0,
    total_xp: 0,
    total_copper: 0,
    levels_gained: 0,
    reports_sent: 0,
    log: "",
  });
  await say(
    `@${display} 🏹 your hero heads into the wilds for ${formatDuration(duration)}. ` +
      `A monster every ~${formatDuration(firstBoutIn)} at your level, same dice as !dndduel, with a report ${
        await whisperReports(broadcasterId) ? "link whispered to you when the trip ends" : "in chat as bouts are settled"
      }. ` +
      `!autohunt status to check in, !autohunt stop to recall.`,
  );
  return true;
}
