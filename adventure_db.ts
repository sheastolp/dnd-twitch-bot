// Persistence for adventure.ts, split out like autohunt_db.ts. One row per
// (channel, viewer): the running adventure, or — once it ends — the last one,
// kept so !adventure status can show how it went and the cooldown can be
// measured from finished_at. Usernames are stored lowercase.

import { sqlite } from "./sqlite.ts";

export interface AdventureSession {
  broadcaster_id: string;
  username: string;
  display_name: string;
  started_at: number;
  /** When the next chapter resolves. */
  next_at: number;
  /** Chapters resolved so far (0..CHAPTERS). */
  chapter: number;
  /** JSON: { quest, scenes: number[] (CHAPTERS-1 scene indices), finale }. */
  plan: string;
  /** The viewer's pick for the next chapter: 0 = let the hero decide, 1 or 2. */
  pick: number;
  /** Hearts left; a failed check costs one, and none left ends the adventure. */
  grit: number;
  successes: number;
  total_xp: number;
  total_copper: number;
  levels_gained: number;
  /** One line per resolved chapter ("\n"-separated), for the full report. */
  log: string;
  /** 0 while running; when it ended otherwise. */
  finished_at: number;
  /** How it ended: '' (running), 'won', 'fled', 'fallen', 'stopped'. */
  outcome: string;
}

export async function ensureAdventureTables() {
  await sqlite.execute(
    `CREATE TABLE IF NOT EXISTS adventure_sessions (
      broadcaster_id TEXT NOT NULL, username TEXT NOT NULL, display_name TEXT NOT NULL,
      started_at INTEGER NOT NULL, next_at INTEGER NOT NULL,
      chapter INTEGER NOT NULL DEFAULT 0, plan TEXT NOT NULL, pick INTEGER NOT NULL DEFAULT 0,
      grit INTEGER NOT NULL DEFAULT 3, successes INTEGER NOT NULL DEFAULT 0,
      total_xp INTEGER NOT NULL DEFAULT 0, total_copper INTEGER NOT NULL DEFAULT 0,
      levels_gained INTEGER NOT NULL DEFAULT 0, log TEXT NOT NULL DEFAULT '',
      finished_at INTEGER NOT NULL DEFAULT 0, outcome TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (broadcaster_id, username)
    )`,
  );
}

function rowToSession(r: any): AdventureSession {
  return {
    broadcaster_id: String(r.broadcaster_id),
    username: String(r.username),
    display_name: String(r.display_name),
    started_at: Number(r.started_at),
    next_at: Number(r.next_at),
    chapter: Number(r.chapter),
    plan: String(r.plan),
    pick: Number(r.pick),
    grit: Number(r.grit),
    successes: Number(r.successes),
    total_xp: Number(r.total_xp),
    total_copper: Number(r.total_copper),
    levels_gained: Number(r.levels_gained),
    log: String(r.log ?? ""),
    finished_at: Number(r.finished_at ?? 0),
    outcome: String(r.outcome ?? ""),
  };
}

export async function getAdventure(broadcasterId: string, username: string): Promise<AdventureSession | null> {
  const res = await sqlite.execute(
    "SELECT * FROM adventure_sessions WHERE broadcaster_id = ? AND username = ?",
    [broadcasterId, username.toLowerCase()],
  );
  return res.rows.length ? rowToSession(res.rows[0]) : null;
}

export async function countRunningAdventures(broadcasterId: string): Promise<number> {
  const res = await sqlite.execute(
    "SELECT COUNT(*) AS n FROM adventure_sessions WHERE broadcaster_id = ? AND finished_at = 0",
    [broadcasterId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

/** Starts (or replaces a finished) adventure. */
export async function createAdventure(s: AdventureSession) {
  await sqlite.execute(
    `INSERT OR REPLACE INTO adventure_sessions
      (broadcaster_id, username, display_name, started_at, next_at, chapter, plan, pick, grit, successes,
       total_xp, total_copper, levels_gained, log, finished_at, outcome)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      s.broadcaster_id, s.username.toLowerCase(), s.display_name, s.started_at, s.next_at, s.chapter, s.plan, s.pick,
      s.grit, s.successes, s.total_xp, s.total_copper, s.levels_gained, s.log, s.finished_at, s.outcome,
    ],
  );
}

/** Atomically claims the next chapter by moving next_at on, only if it is
 * still `expectedNextAt` and the adventure is running — so the cron and the
 * viewer's own command can never both resolve the same chapter. */
export async function claimAdventureChapter(
  broadcasterId: string,
  username: string,
  expectedNextAt: number,
  newNextAt: number,
): Promise<boolean> {
  const res = await sqlite.execute(
    "UPDATE adventure_sessions SET next_at = ? WHERE broadcaster_id = ? AND username = ? AND next_at = ? AND finished_at = 0",
    [newNextAt, broadcasterId, username.toLowerCase(), expectedNextAt],
  );
  const affected = (res as any).rowsAffected;
  if (typeof affected === "number") return affected > 0;
  const check = await getAdventure(broadcasterId, username);
  return !!check && check.finished_at === 0 && check.next_at === newNextAt;
}

/** Records one resolved chapter (and clears the viewer's pick). */
export async function addAdventureProgress(
  broadcasterId: string,
  username: string,
  d: { success: boolean; gritLost: number; xp: number; copper: number; levels: number; line: string },
) {
  await sqlite.execute(
    `UPDATE adventure_sessions SET chapter = chapter + 1, pick = 0, grit = MAX(0, grit - ?),
       successes = successes + ?, total_xp = total_xp + ?, total_copper = total_copper + ?,
       levels_gained = levels_gained + ?,
       log = CASE WHEN log = '' THEN ? ELSE log || char(10) || ? END
     WHERE broadcaster_id = ? AND username = ?`,
    [d.gritLost, d.success ? 1 : 0, d.xp, d.copper, d.levels, d.line, d.line, broadcasterId, username.toLowerCase()],
  );
}

export async function setAdventurePick(broadcasterId: string, username: string, pick: number) {
  await sqlite.execute(
    "UPDATE adventure_sessions SET pick = ? WHERE broadcaster_id = ? AND username = ? AND finished_at = 0",
    [pick, broadcasterId, username.toLowerCase()],
  );
}

export async function finishAdventure(broadcasterId: string, username: string, outcome: string, at: number) {
  await sqlite.execute(
    "UPDATE adventure_sessions SET finished_at = ?, outcome = ? WHERE broadcaster_id = ? AND username = ? AND finished_at = 0",
    [at, outcome, broadcasterId, username.toLowerCase()],
  );
}

/** Running adventures with a chapter due, in connected channels. */
export async function getDueAdventures(now: number): Promise<Array<AdventureSession & { is_live: number }>> {
  const res = await sqlite.execute(
    `SELECT a.*, b.is_live AS is_live FROM adventure_sessions a
     JOIN broadcasters b ON b.broadcaster_id = a.broadcaster_id AND b.connected = 1
     WHERE a.finished_at = 0 AND a.next_at <= ?
     ORDER BY a.next_at ASC LIMIT 100`,
    [now],
  );
  return res.rows.map((r: any) => ({ ...rowToSession(r), is_live: Number(r.is_live ?? 0) }));
}

/** `!dndbot leave` (purge or not): adventures stop with the bot. */
export async function purgeAdventureData(broadcasterId: string) {
  await sqlite.execute("DELETE FROM adventure_sessions WHERE broadcaster_id = ?", [broadcasterId]);
}
