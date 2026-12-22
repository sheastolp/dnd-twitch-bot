// Persistence for adventure.ts, split out like autohunt_db.ts. One row per
// (channel, viewer): the running adventure, or — once it ends — the last one,
// kept so !adventure status can show how it went and the cooldown can be
// measured from finished_at. Usernames are stored lowercase.

import { sqlite } from "./sqlite.ts";
import { type Carried, itemById, type Picks, type Slot } from "./adventure_items.ts";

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
  /** Hearts at the start (3, plus any from equipped gear). */
  max_grit: number;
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
  /** 1 = the party also fights a monster from the channel's bestiary every
   * chapter (!adventure hunt on|off), the way !autohunt does. */
  hunt: number;
}

export async function ensureAdventureTables() {
  await sqlite.execute(
    `CREATE TABLE IF NOT EXISTS adventure_sessions (
      broadcaster_id TEXT NOT NULL, username TEXT NOT NULL, display_name TEXT NOT NULL,
      started_at INTEGER NOT NULL, next_at INTEGER NOT NULL,
      chapter INTEGER NOT NULL DEFAULT 0, plan TEXT NOT NULL, pick INTEGER NOT NULL DEFAULT 0,
      grit INTEGER NOT NULL DEFAULT 3, max_grit INTEGER NOT NULL DEFAULT 3, successes INTEGER NOT NULL DEFAULT 0,
      total_xp INTEGER NOT NULL DEFAULT 0, total_copper INTEGER NOT NULL DEFAULT 0,
      levels_gained INTEGER NOT NULL DEFAULT 0, log TEXT NOT NULL DEFAULT '',
      finished_at INTEGER NOT NULL DEFAULT 0, outcome TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (broadcaster_id, username)
    )`,
  );
  // Tables created before hunting along the road existed: those adventures keep going without it.
  try {
    await sqlite.execute("ALTER TABLE adventure_sessions ADD COLUMN hunt INTEGER NOT NULL DEFAULT 0");
  } catch (_) {
    /* column already exists */
  }
  // Party members riding along on someone else's adventure (the leader owns the session row).
  await sqlite.execute(
    `CREATE TABLE IF NOT EXISTS adventure_party (
      broadcaster_id TEXT NOT NULL, username TEXT NOT NULL, display_name TEXT NOT NULL,
      leader TEXT NOT NULL, joined_at INTEGER NOT NULL,
      PRIMARY KEY (broadcaster_id, username)
    )`,
  );
  // Open invitations (!adventure invite @name), one per invitee, until they expire.
  await sqlite.execute(
    `CREATE TABLE IF NOT EXISTS adventure_invites (
      broadcaster_id TEXT NOT NULL, username TEXT NOT NULL, leader TEXT NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY (broadcaster_id, username)
    )`,
  );
  // Adventure gear (adventure_items.ts): one row per carried item.
  await sqlite.execute(
    `CREATE TABLE IF NOT EXISTS adventure_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      broadcaster_id TEXT NOT NULL, username TEXT NOT NULL, item_id TEXT NOT NULL,
      equipped INTEGER NOT NULL DEFAULT 0, got_at INTEGER NOT NULL
    )`,
  );
  await sqlite.execute("CREATE INDEX IF NOT EXISTS adventure_items_owner ON adventure_items (broadcaster_id, username)");
  // What a hero was told to wear, per slot (Picks in adventure_items.ts); no row = the best item.
  await sqlite.execute(
    `CREATE TABLE IF NOT EXISTS adventure_picks (
      broadcaster_id TEXT NOT NULL, username TEXT NOT NULL, slot TEXT NOT NULL, item_key INTEGER NOT NULL,
      PRIMARY KEY (broadcaster_id, username, slot)
    )`,
  );
  // Each hero's lifetime adventure record (for !char and the character page).
  await sqlite.execute(
    `CREATE TABLE IF NOT EXISTS adventure_records (
      broadcaster_id TEXT NOT NULL, username TEXT NOT NULL,
      quests INTEGER NOT NULL DEFAULT 0, won INTEGER NOT NULL DEFAULT 0, fled INTEGER NOT NULL DEFAULT 0,
      fallen INTEGER NOT NULL DEFAULT 0, stopped INTEGER NOT NULL DEFAULT 0,
      checks_passed INTEGER NOT NULL DEFAULT 0, checks INTEGER NOT NULL DEFAULT 0,
      total_xp INTEGER NOT NULL DEFAULT 0, total_copper INTEGER NOT NULL DEFAULT 0,
      last_title TEXT NOT NULL DEFAULT '', last_outcome TEXT NOT NULL DEFAULT '', last_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (broadcaster_id, username)
    )`,
  );
}

export interface AdventureRecord {
  quests: number;
  won: number;
  fled: number;
  fallen: number;
  stopped: number;
  checks_passed: number;
  checks: number;
  total_xp: number;
  total_copper: number;
  last_title: string;
  last_outcome: string;
  last_at: number;
}

/** Adds one finished adventure to the hero's record. */
export async function recordAdventureResult(broadcasterId: string, username: string, s: AdventureSession, outcome: string, title: string, at: number) {
  const col = ["won", "fled", "fallen", "stopped"].includes(outcome) ? outcome : "stopped";
  await sqlite.execute(
    `INSERT INTO adventure_records (broadcaster_id, username, quests, ${col}, checks_passed, checks, total_xp, total_copper, last_title, last_outcome, last_at)
     VALUES (?,?,1,1,?,?,?,?,?,?,?)
     ON CONFLICT(broadcaster_id, username) DO UPDATE SET quests = quests + 1, ${col} = ${col} + 1,
       checks_passed = checks_passed + excluded.checks_passed, checks = checks + excluded.checks,
       total_xp = total_xp + excluded.total_xp, total_copper = total_copper + excluded.total_copper,
       last_title = excluded.last_title, last_outcome = excluded.last_outcome, last_at = excluded.last_at`,
    [broadcasterId, username.toLowerCase(), s.successes, s.chapter, s.total_xp, s.total_copper, title, outcome, at],
  );
}

export async function getAdventureRecord(broadcasterId: string, username: string): Promise<AdventureRecord | null> {
  const res = await sqlite.execute("SELECT * FROM adventure_records WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username.toLowerCase()]);
  const r = res.rows[0] as any;
  if (!r) return null;
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    quests: n("quests"), won: n("won"), fled: n("fled"), fallen: n("fallen"), stopped: n("stopped"),
    checks_passed: n("checks_passed"), checks: n("checks"), total_xp: n("total_xp"), total_copper: n("total_copper"),
    last_title: String(r.last_title ?? ""), last_outcome: String(r.last_outcome ?? ""), last_at: n("last_at"),
  };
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
    max_grit: Number(r.max_grit ?? 3),
    successes: Number(r.successes),
    total_xp: Number(r.total_xp),
    total_copper: Number(r.total_copper),
    levels_gained: Number(r.levels_gained),
    log: String(r.log ?? ""),
    finished_at: Number(r.finished_at ?? 0),
    outcome: String(r.outcome ?? ""),
    hunt: Number(r.hunt ?? 0),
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
      (broadcaster_id, username, display_name, started_at, next_at, chapter, plan, pick, grit, max_grit, successes,
       total_xp, total_copper, levels_gained, log, finished_at, outcome, hunt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      s.broadcaster_id, s.username.toLowerCase(), s.display_name, s.started_at, s.next_at, s.chapter, s.plan, s.pick,
      s.grit, s.max_grit, s.successes, s.total_xp, s.total_copper, s.levels_gained, s.log, s.finished_at, s.outcome, s.hunt ? 1 : 0,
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

export async function setAdventureHunt(broadcasterId: string, username: string, on: boolean) {
  await sqlite.execute(
    "UPDATE adventure_sessions SET hunt = ? WHERE broadcaster_id = ? AND username = ? AND finished_at = 0",
    [on ? 1 : 0, broadcasterId, username.toLowerCase()],
  );
}

/** Adds (or, negative, takes away) hearts: a party member joining or leaving.
 * Never takes the last heart. */
export async function adjustAdventureHearts(broadcasterId: string, leader: string, delta: number) {
  await sqlite.execute(
    `UPDATE adventure_sessions SET max_grit = MAX(1, max_grit + ?), grit = MAX(1, MIN(max_grit + ?, grit + ?))
     WHERE broadcaster_id = ? AND username = ? AND finished_at = 0`,
    [delta, delta, delta, broadcasterId, leader.toLowerCase()],
  );
}

// ── Party ──

export interface PartyMember {
  username: string;
  display_name: string;
  leader: string;
  joined_at: number;
}

/** The members riding along on `leader`'s adventure (not the leader), first to join first. */
export async function getParty(broadcasterId: string, leader: string): Promise<PartyMember[]> {
  const res = await sqlite.execute(
    "SELECT username, display_name, leader, joined_at FROM adventure_party WHERE broadcaster_id = ? AND leader = ? ORDER BY joined_at ASC, username ASC",
    [broadcasterId, leader.toLowerCase()],
  );
  return (res.rows as any[]).map((r) => ({ username: String(r.username), display_name: String(r.display_name), leader: String(r.leader), joined_at: Number(r.joined_at) }));
}

/** Whose adventure this viewer is riding along on, if any. */
export async function getMembership(broadcasterId: string, username: string): Promise<PartyMember | null> {
  const res = await sqlite.execute(
    "SELECT username, display_name, leader, joined_at FROM adventure_party WHERE broadcaster_id = ? AND username = ?",
    [broadcasterId, username.toLowerCase()],
  );
  const r = res.rows[0] as any;
  return r ? { username: String(r.username), display_name: String(r.display_name), leader: String(r.leader), joined_at: Number(r.joined_at) } : null;
}

export async function addPartyMember(broadcasterId: string, leader: string, username: string, display: string, at: number) {
  await sqlite.execute(
    "INSERT OR REPLACE INTO adventure_party (broadcaster_id, username, display_name, leader, joined_at) VALUES (?,?,?,?,?)",
    [broadcasterId, username.toLowerCase(), display, leader.toLowerCase(), at],
  );
}

/** Removes one member; false if they weren't in a party. */
export async function removePartyMember(broadcasterId: string, username: string): Promise<boolean> {
  const res = await sqlite.execute("DELETE FROM adventure_party WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username.toLowerCase()]);
  const affected = (res as any).rowsAffected;
  return typeof affected === "number" ? affected > 0 : true;
}

/** The adventure is over: everyone goes home, and its open invitations lapse. */
export async function disbandParty(broadcasterId: string, leader: string) {
  await sqlite.execute("DELETE FROM adventure_party WHERE broadcaster_id = ? AND leader = ?", [broadcasterId, leader.toLowerCase()]);
  await sqlite.execute("DELETE FROM adventure_invites WHERE broadcaster_id = ? AND leader = ?", [broadcasterId, leader.toLowerCase()]);
}

export async function createInvite(broadcasterId: string, leader: string, username: string, expiresAt: number) {
  await sqlite.execute(
    "INSERT OR REPLACE INTO adventure_invites (broadcaster_id, username, leader, expires_at) VALUES (?,?,?,?)",
    [broadcasterId, username.toLowerCase(), leader.toLowerCase(), expiresAt],
  );
}

/** Takes this viewer's open invitation (once): the leader's name, or null. */
export async function takeInvite(broadcasterId: string, username: string, now: number): Promise<string | null> {
  const res = await sqlite.execute("SELECT leader, expires_at FROM adventure_invites WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username.toLowerCase()]);
  const r = res.rows[0] as any;
  if (!r) return null;
  await sqlite.execute("DELETE FROM adventure_invites WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username.toLowerCase()]);
  return Number(r.expires_at) > now ? String(r.leader) : null;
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

// ── Gear ──

/** Everything a hero carries, oldest first (items no longer in the catalog are skipped). */
export async function getPack(broadcasterId: string, username: string): Promise<Carried[]> {
  const res = await sqlite.execute(
    "SELECT id, item_id, equipped FROM adventure_items WHERE broadcaster_id = ? AND username = ? ORDER BY id ASC",
    [broadcasterId, username.toLowerCase()],
  );
  const out: Carried[] = [];
  for (const r of res.rows as any[]) {
    const item = itemById(String(r.item_id));
    if (item) out.push({ key: Number(r.id), item, equipped: Number(r.equipped) === 1 });
  }
  return out;
}

/** Adds an item (unequipped); returns its row key. */
export async function addToPack(broadcasterId: string, username: string, itemId: string, at = Date.now()): Promise<number> {
  await sqlite.execute(
    "INSERT INTO adventure_items (broadcaster_id, username, item_id, equipped, got_at) VALUES (?,?,?,0,?)",
    [broadcasterId, username.toLowerCase(), itemId, at],
  );
  const res = await sqlite.execute(
    "SELECT MAX(id) AS id FROM adventure_items WHERE broadcaster_id = ? AND username = ?",
    [broadcasterId, username.toLowerCase()],
  );
  return Number(res.rows[0]?.id ?? 0);
}

/** Removes one carried item; false if it was already gone (so it can't be sold twice). */
export async function removeFromPack(broadcasterId: string, username: string, key: number): Promise<boolean> {
  const res = await sqlite.execute(
    "DELETE FROM adventure_items WHERE id = ? AND broadcaster_id = ? AND username = ?",
    [key, broadcasterId, username.toLowerCase()],
  );
  const affected = (res as any).rowsAffected;
  return typeof affected === "number" ? affected > 0 : true;
}

/** Marks exactly `keys` as equipped. */
export async function setEquipped(broadcasterId: string, username: string, keys: Set<number>) {
  const ids = [...keys];
  await sqlite.execute(
    `UPDATE adventure_items SET equipped = CASE WHEN id IN (${ids.map(() => "?").join(",") || "NULL"}) THEN 1 ELSE 0 END
     WHERE broadcaster_id = ? AND username = ?`,
    [...ids, broadcasterId, username.toLowerCase()],
  );
}

/** The player's own choice of what to wear. */
export async function getPicks(broadcasterId: string, username: string): Promise<Picks> {
  const res = await sqlite.execute("SELECT slot, item_key FROM adventure_picks WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username.toLowerCase()]);
  return Object.fromEntries((res.rows as any[]).map((r) => [String(r.slot), Number(r.item_key)]));
}

/** Wear this item in its slot from now on (0 = keep the slot empty). */
export async function setPick(broadcasterId: string, username: string, slot: Slot, key: number) {
  await sqlite.execute("INSERT OR REPLACE INTO adventure_picks (broadcaster_id, username, slot, item_key) VALUES (?,?,?,?)", [broadcasterId, username.toLowerCase(), slot, key]);
}

/** Back to wearing the best item in every slot. */
export async function clearPicks(broadcasterId: string, username: string) {
  await sqlite.execute("DELETE FROM adventure_picks WHERE broadcaster_id = ? AND username = ?", [broadcasterId, username.toLowerCase()]);
}

/** `!dndbot leave`: adventures stop with the bot; gear is kept unless it's a purge. */
export async function purgeAdventureData(broadcasterId: string, purge = false) {
  await sqlite.execute("DELETE FROM adventure_sessions WHERE broadcaster_id = ?", [broadcasterId]);
  await sqlite.execute("DELETE FROM adventure_party WHERE broadcaster_id = ?", [broadcasterId]);
  await sqlite.execute("DELETE FROM adventure_invites WHERE broadcaster_id = ?", [broadcasterId]);
  if (purge) {
    await sqlite.execute("DELETE FROM adventure_items WHERE broadcaster_id = ?", [broadcasterId]);
    await sqlite.execute("DELETE FROM adventure_picks WHERE broadcaster_id = ?", [broadcasterId]);
    await sqlite.execute("DELETE FROM adventure_records WHERE broadcaster_id = ?", [broadcasterId]);
  }
}
