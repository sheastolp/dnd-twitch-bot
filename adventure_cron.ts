// GuildScribe — adventure chapters (adventure.ts). Run every
// ADVENTURE_CRON_MINUTES (default 1) by server.ts: resolves each chapter that
// has come due and posts its update in chat. Offline channels are skipped
// (their adventures pause until the stream is back), and so are channels
// that switched the Adventures switch off mid-adventure. A viewer's own
// !adventure command also resolves due chapters, and claims are atomic, so a
// chapter never resolves twice.

import { isCommandGroupEnabled, recordMonitorEvent } from "./db.ts";
import { ensureAdventureTables, getDueAdventures } from "./adventure_db.ts";
import { postAdventureReport, settleAdventure } from "./adventure.ts";

export default async function () {
  await ensureAdventureTables();
  const now = Date.now();
  const due = await getDueAdventures(now);
  const switchedOn = new Map<string, boolean>();
  let posted = 0;
  for (const { is_live, ...session } of due) {
    if (!is_live) continue;
    const bid = session.broadcaster_id;
    if (!switchedOn.has(bid)) switchedOn.set(bid, await isCommandGroupEnabled(bid, "adventure"));
    if (!switchedOn.get(bid)) continue;
    try {
      const report = await settleAdventure(session, { now });
      if (report) {
        await postAdventureReport(report, bid);
        posted++;
      }
    } catch (e) {
      await recordMonitorEvent("adventure_settle_error", `${bid}#${session.username}: ${String(e)}`);
    }
  }
  if (due.length) console.log(`GuildScribe adventure cron: ${posted} update(s) from ${due.length} due adventure(s)`);
}
