// GuildScribe — the always-on process on the Yoga laptop.
//
// Serves main.ts's HTTP handler (EventSub webhooks, OAuth, dashboard, overlays,
// guide) on 127.0.0.1:PORT, where the Cloudflare Tunnel delivers
// guildscribe.tavernworks.dev, and runs the scheduled jobs.
//
//   deno task start    (see deno.json; the systemd unit runs the same thing)

import handler from "./main.ts";
import runMerchant from "./merchant_cron.ts";
import runTimedMessages from "./timedmessages_cron.ts";
import runAutohunt from "./autohunt_cron.ts";
import runAdventures from "./adventure_cron.ts";
import runWatchtime from "./watchtime_cron.ts";
import runOfflineLock from "./stream_guard.ts";
import { runStreamOfflineGrace } from "./stream_status.ts";
import { PUBLIC_ORIGIN } from "./config.ts";
import { warmFivetools } from "./fivetools.ts";
import { syncStreamListening } from "./stream_listen.ts";
import { runHydrationReminders } from "./hydrate.ts";
import { runShotTitleCheck } from "./shots_auto.ts";
import { loadAiSettings } from "./ai_model.ts";
import { startPassWatch } from "./pass_watch.ts";
import { getBroadcasterByLogin } from "./db.ts";

const PORT = Number(Deno.env.get("PORT") || 8801);
const HOST = Deno.env.get("HOST") || "127.0.0.1";

/** Runs `job` every `minutes`, never two at once; a failure is logged and the next tick tries again. */
function every(name: string, minutes: number, job: () => Promise<unknown>) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await job();
    } catch (e) {
      console.error(`${name} failed:`, e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 30_000); // first run shortly after start-up
  setInterval(tick, minutes * 60_000);
}

const cronMinutes = (name: string, fallback: number) => Number(Deno.env.get(name) || fallback);
every("merchant_cron", cronMinutes("MERCHANT_CRON_MINUTES", 5), () => runMerchant());
every("timedmessages_cron", cronMinutes("TIMEDMESSAGES_CRON_MINUTES", 5), () => runTimedMessages());
every("autohunt_cron", cronMinutes("AUTOHUNT_CRON_MINUTES", 5), () => runAutohunt());
// !adventure chapters (adventure.ts) resolve every few minutes, so they are checked every minute.
every("adventure_cron", cronMinutes("ADVENTURE_CRON_MINUTES", 1), () => runAdventures());
every("watchtime_cron", cronMinutes("WATCHTIME_CRON_MINUTES", 5), () => runWatchtime());
// Offline lock (stream_guard.ts) turns on 5 minutes after a stream ends, so it is checked every minute.
every("offlinelock_cron", 1, () => runOfflineLock());
// A dropped stream is only treated as ended once its 5-minute reconnect grace runs out (stream_status.ts).
every("stream_offline_cron", 1, () => runStreamOfflineGrace());
// Shot counter hydration reminders (hydrate.ts), each channel on its own shots.hydrate interval.
every("hydrate_cron", 1, () => runHydrationReminders());
// The shot counter follows the stream title ("drunk …" turns it on; shots_auto.ts).
every("shots_title_cron", 2, () => runShotTitleCheck());

// Hearing the streamer for the shot counter (stream_listen.ts): start/stop
// audio captures as channels go live or switch it on/off.
setInterval(() => syncStreamListening().catch((e) => console.error("stream_listen failed:", e)), 30_000);

// Puff puff pass in friends' channels that don't run GuildScribe (pass_watch.ts):
// read their chat as a logged-out guest, never posting there.
startPassWatch(async (login) => Number((await getBroadcasterByLogin(login))?.connected) === 1);

// The AI address and model picked on /admin/ai (ai_model.ts); AI replies wait for it.
loadAiSettings();

// Download the 5e.tools archive (fivetools.ts) in the background so the first
// !monster / !spell lookup that needs it doesn't wait on GitHub.
warmFivetools();

Deno.serve({ port: PORT, hostname: HOST }, (req) => {
  // The tunnel hands requests over as plain http://127.0.0.1; give the handler
  // the public https URL the visitor actually used.
  const url = new URL(req.url);
  const publicUrl = new URL(url.pathname + url.search, PUBLIC_ORIGIN);
  return handler(new Request(publicUrl, req));
});
