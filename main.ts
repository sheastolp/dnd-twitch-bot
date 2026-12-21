// GuildScribe — Twitch D&D bot entry point
// Deno HTTP handler (served by server.ts)

import { handleHeadpatCommand, maybeHeadpat } from "./headpats.ts";
import { ensureHydrateTables, onHydrateRedemption, purgeHydrateData } from "./hydrate.ts";
import { ensureTables, isChannelEnabled, setChannelEnabled, recordActivity, getBroadcaster, markBroadcasterDisconnected, disconnectBroadcasterData, purgeChannelData, isChannelBlocked, recordMonitorEvent, checkCommandRateLimit, claimEventSubMessage, queueEventSubCancellation, saveExtraEventSubSubscription, getExtraEventSubSubscriptions, deleteExtraEventSubSubscriptionById, isCommandGroupEnabled, setCommandGroupEnabled, setBroadcasterLiveStatus, markStreamStatusSubscribed, SCHEMA_HELPERS, sqlite } from "./db.ts";
import { ensureSocialTables } from "./social_db.ts";
import { PUBLIC_ORIGIN } from "./config.ts";
import { handleMapCommand } from "./maps.ts";
import { handleMerchantCommand } from "./merchant.ts";
import { handleHaggleCommand } from "./haggle.ts";
import { handleAbilitiesCommand } from "./abilities_cmd.ts";
import { ensureWildShapeTables, handleWildShapeCommand, purgeWildShapeData } from "./wildshape.ts";
import { handleAdCommand, handleSnoozeCommand } from "./ads.ts";
import { disconnectAdToken, ensureAdTables, purgeAdData } from "./ads_db.ts";
import { handleOracleCommand } from "./oracle.ts";
import { handleAskMeCommand } from "./askme.ts";
import { handleChronicleCommand, recordChronicleBotMessage } from "./chronicle.ts";
import { handlePointsCommand, maybeAwardChatPoints } from "./points.ts";
import { handleRobCommand } from "./rob.ts";
import { handleBribeCommand } from "./bribe.ts";
import { gambleWaiting, handleGambleCommand, handleGamblePick } from "./gamble.ts";
import { handleModSilenceCommand, handleSilenceCommand } from "./silence.ts";
import { handlePeddlerAssault } from "./peddler_guard.ts";
import { collectPanelReplies, defer, ensureWhisperTables, runRequestScope, setReplyInitiator, setWhisperReplies } from "./whisper.ts";
import { handleWhisperAllCommand, handleWhisperMeCommand, wantsWhisperReplies } from "./whisperme.ts";
import { ensureWhisperInboxSubscription, ensureWhisperInboxTables, forgetWhisperInboxSubscription, noteViewerChannel, whisperedCommand, whisperOffline } from "./whisper_inbox.ts";
import { ensureReplyPageTables, purgeReplyPages } from "./replypages.ts";
import { handleWhisperTestCommand } from "./whispertest.ts";
import { noteChatMessage } from "./chat_pace.ts";
import { noteChatLine } from "./chat_context.ts";
import { noteActiveChatter } from "./pass_pipe.ts";
import { ensureBattleLogTables } from "./battle_log.ts";
import { ensureSavingThrowTables, purgeSavingThrowData } from "./savingthrows.ts";
import { ensureSwearJarTables, handleJarCommand, maybeChargeSwearJar, purgeSwearJarData } from "./swearjar.ts";
import { checkFeatureLock, handleBoonCommand, handleRedemptionEvent } from "./redemptions.ts";
import { disconnectRedemptionData, ensureRedemptionTables, purgeRedemptionData } from "./redemptions_db.ts";
import { handleAutohuntCommand, normalizeAutohuntSpelling } from "./autohunt.ts";
import { ensureBestiaryTables, getChannelRoster, handleBestiaryCommand, purgeBestiaryData } from "./bestiary.ts";
import { ensureRaidTables, handleRaidCommand, maybeLaunchRaidSafe, purgeRaidData } from "./raid.ts";
import { ensureHuntCooldownTables, handleHuntCooldownCommand, purgeHuntCooldownData } from "./huntcooldown.ts";
import { ensureNickname, ensureViewerNameTables, getChannelNicknames, purgeViewerNames, recordViewerName, resolveNicknameTargets } from "./mentions.ts";
import { handleNickCommand } from "./nick.ts";
import { ensureFirstChatterTables, maybeRemindFirstChatter, purgeFirstChatterData } from "./first_chatter.ts";
import { ensureAutohuntTables, purgeAutohuntData } from "./autohunt_db.ts";
import { handleAdventureCommand } from "./adventure.ts";
import { ensureAdventureTables, purgeAdventureData } from "./adventure_db.ts";
import { disconnectPointsData, ensurePointsTables, isPointsEnabled, migrateToCopper, purgePointsData, setRobPause } from "./points_db.ts";
import { ensureAutoBanTables, handleAutoBanCommand, maybeAutoBan, purgeAutoBanData } from "./autoban.ts";
import { ensureAutoModTables, handleAutoModCommand, maybeAutoMod, purgeAutoModData } from "./automod.ts";
import { ensureBotDetectTables, handleBotCheckCommand, purgeBotDetectData } from "./botdetect.ts";
import { ensureChannelBotTables, isChannelBot, isTrustedChannelBot, purgeChannelBotData } from "./channel_bots.ts";
import { ensureCommandIgnoreTables, handleCommandIgnoreCommand, isIgnoredViewer, purgeCommandIgnoreData } from "./command_ignore.ts";
import { migrateQuietDefaults } from "./quiet_defaults.ts";
import { ensureNowPlayingTables, purgeNowPlayingData } from "./nowplaying.ts";
import { ensureChannelOptionTables, purgeChannelOptions } from "./channel_options.ts";
import { ensureDelveTables, purgeDelveData } from "./idle.ts";
import { handleHoardCommand } from "./hoard.ts";
import { ensureHoardTables, purgeHoardData } from "./hoard_db.ts";
import { ensureAdAlertTables, maybeAdHeadsUp, onAdBreakBegin, purgeAdAlertData } from "./adalerts.ts";
import { ensureFollowThanksTables, onFollow, purgeFollowThanksData } from "./follow_thanks.ts";
import { ensureTipTables, handleTipCommand, purgeTipData } from "./tips.ts";
import { ensureSteamTables, handleSteamCommand, purgeSteamData } from "./steam.ts";
import { ensureSongRequestTables, handleSongRequestCommand, purgeSongRequestData } from "./songrequests.ts";
import { ensureSongListTables, purgeSongListData } from "./songlist.ts";
import { ensureAlertTables, handleAlertCommand, onCheerAlert, onFollowAlert, purgeAlertData, pushAlert } from "./alerts.ts";
import { ensureWatchtimeTables, handleWatchtimeCommand, purgeWatchtimeData, trackWatchtime } from "./watchtime.ts";
import { handleNpcCommand, recordNpcChatterBotMessage } from "./npcs.ts";
import { handleCustomCommandManagement } from "./customcommands.ts";
import { handleTimedMessageCommand } from "./timedmessages.ts";
import { handleDashboardCommand } from "./dashboard.ts";
import { handleFeatureCommand } from "./feature_toggle.ts";
import { handleCreationCommand } from "./characters.ts";
import { handleDuelCommand, handleMonsterDuelCommand, handlePartyCommand, handlePartyDuelCommand, handleInitiativeCommand } from "./combat.ts";
import { env, notifyCommandFailed, sendChatMessage, fetchIsChannelLiveNow, createStreamStatusEventSubscriptions, verifyEventSub, deleteEventSubSubscription } from "./twitch.ts";
import { hasModeratorBadge } from "./utils.ts";
import { isBotAdminLogin } from "./bot_admins.ts";
import { handleAiSwitchCommand } from "./ai_model.ts";
import { rollNewSubThankYou, rollResubThankYou, rollGiftSubThankYou, rollRaidThankYou } from "./flavor_events.ts";
import { groupForMessage } from "./commandgroups.ts";
import { page } from "./pages.ts";
import { handleBg3Command } from "./bg3.ts";
import { handleWowCharCommand } from "./wow_chars.ts";
import { ensureWowTrophyTables, handleWowTrophyCommand, purgeWowTrophyData } from "./wow_trophies.ts";
import { ensureFactionWarTables, handleFactionWarCommand, maybeResolveFactionWarSafe, purgeFactionWarData } from "./wow_factionwar.ts";
import { handleWebRoute } from "./web_routes.ts";
import type { PanelCommand } from "./extension.ts";
import { handleBuiltinChatCommand } from "./chat_builtin.ts";
import { ensureChecklistTables, handleChecklistCommand, purgeChecklistData } from "./checklist.ts";
import { ensureShotTables, handleShotCommand, purgeShotData } from "./shots.ts";
import { ensureSoundByteTables, handleSoundByteCommand, purgeSoundByteData } from "./soundbytes.ts";
import { ensureSoundAlertTables, handleSoundAlertCommand, onSoundAlertCheer, onSoundAlertRedemption, purgeSoundAlertData } from "./soundalerts.ts";
import { handleVoiceCommand } from "./voice_commands.ts";
import { ensurePokeballTables, handlePokeballCommand, maybeAskAboutBall, maybePokeballAdvice, purgePokeballData } from "./pokeball.ts";
import { ensureQuoteTables, handleQuoteCommand, purgeQuoteData } from "./quotes.ts";
import { ensureGameStatsTables, handleGameStatsCommand, purgeGameStatsData } from "./game_stats.ts";
import { ensureSeImportTables, purgeSeImportData } from "./se_import.ts";
import { ensureNightbotImportTables, purgeNightbotImportData } from "./nightbot_import.ts";
import { ensureStreamGuardTables, handleStreamGuardCommand, maybeHateRaid, purgeStreamGuardData } from "./stream_guard.ts";
import { ensureFollowBotTables, handleFollowBotCommand, maybeBlockFollowBot, purgeFollowBotData } from "./followbots.ts";
import { handleClipCommand } from "./clips.ts";
import { ensureClipReviewTables, purgeClipReviewData } from "./clips_review.ts";
import { ensureModLogTables, purgeModLogData } from "./mod_log.ts";
import { ensureMotdTables, purgeMotdData } from "./motd.ts";
import { onStreamOffline, onStreamOnline } from "./stream_status.ts";
import { ensureOffstreamTables, maybeOffstreamInvite } from "./offstream.ts";
import { handleFunCommand, maybeBotBanter } from "./funstuff.ts";

// Public URL for the bot (used for guide links in chat).
// OAuth redirects and character page links still use the request origin dynamically.

// Durable per-channel/user throttling is stored in SQLite so it survives restarts
// and remains consistent if the deployment scales beyond one warm instance.
const COMMAND_COOLDOWN_MS = Math.max(250, Number(Deno.env.get("COMMAND_COOLDOWN_MS") ?? "1200"));

/** One-time, best-effort backfill for a channel that connected before the
 * "quiet while offline" feature existed (stream_status_subscribed = 0), so
 * it doesn't need to disconnect/reconnect to get it. Creates the
 * stream.online/offline subscriptions, seeds is_live with one direct Twitch
 * lookup, and flips stream_status_subscribed so this never runs again for
 * that channel. Called lazily, only the first time a message would
 * otherwise be silenced as "offline" — never on the normal hot path once a
 * channel is caught up. */
async function backfillStreamStatusSubscription(broadcasterId: string, baseUrl: string) {
  try {
    const { online, offline } = await createStreamStatusEventSubscriptions(broadcasterId, baseUrl);
    await saveExtraEventSubSubscription(broadcasterId, "stream_online", online.id);
    await saveExtraEventSubSubscription(broadcasterId, "stream_offline", offline.id);
    await markStreamStatusSubscribed(broadcasterId, await fetchIsChannelLiveNow(broadcasterId));
  } catch (e) {
    await recordMonitorEvent("eventsub_stream_status_backfill_failed", `${broadcasterId}: ${String(e)}`);
    // Leave stream_status_subscribed at 0 so this is retried on the next
    // otherwise-silenced message rather than getting stuck failed forever.
  }
}

/** When was Twitch last asked whether a channel stored as offline is live. */
const lastLiveRecheckAt = new Map<string, number>();
const LIVE_RECHECK_MS = 60_000;

/** broadcasters.is_live only moves on stream.online/offline notifications;
 * if Twitch never delivered one (subscription lapsed, callback moved) it
 * stays 0 while the stream is live and every non-mod message is silenced.
 * Before silencing, ask Twitch directly — at most once a minute per channel
 * — and heal the column when it says live (same heal as merchant_cron.ts). */
async function recheckLiveStatus(broadcasterId: string): Promise<boolean> {
  const now = Date.now();
  if (now - (lastLiveRecheckAt.get(broadcasterId) ?? 0) < LIVE_RECHECK_MS) return false;
  lastLiveRecheckAt.set(broadcasterId, now);
  if (!(await fetchIsChannelLiveNow(broadcasterId))) return false;
  await setBroadcasterLiveStatus(broadcasterId, true);
  await recordMonitorEvent("chat_live_healed", `${broadcasterId}: is_live was 0 but Twitch says live`);
  return true;
}

// Schema setup is ~90 sequential SQLite round-trips (CREATE TABLE IF NOT
// EXISTS, ALTER TABLE probes, migrations). It only needs to run once per
// isolate, not on every request — so memoize the promise. If it fails, clear
// the memo so the next request retries instead of caching the failure.
//
// Even once per isolate is a lot: a cold isolate would make its first chat
// reply wait on all ~90. So the full setup also records a fingerprint of
// the setup code itself in schema_meta, and a later cold isolate whose code
// matches skips straight past it with a single read. Editing any function
// below changes the fingerprint, so the next request reruns the setup.
const SCHEMA_FUNCTIONS: Array<() => Promise<unknown>> = [
  ensureAdTables,
  ensureAutoBanTables,
  ensureAutoModTables,
  ensureBotDetectTables,
  ensureChannelBotTables,
  ensureCommandIgnoreTables,
  ensureNowPlayingTables,
  ensureChannelOptionTables,
  ensureDelveTables,
  ensureAdAlertTables,
  ensureFollowThanksTables,
  ensureAlertTables,
  ensureSongRequestTables,
  ensureSongListTables,
  ensureTipTables,
  ensureSteamTables,
  ensureSocialTables,
  ensurePointsTables,
  ensureSwearJarTables,
  ensureWhisperTables,
  ensureWhisperInboxTables,
  ensureOffstreamTables,
  ensureReplyPageTables,
  ensureAutohuntTables,
  ensureAdventureTables,
  ensureRedemptionTables,
  ensureHuntCooldownTables,
  ensureWildShapeTables,
  ensureRaidTables,
  ensureFactionWarTables,
  ensureViewerNameTables,
  ensureWatchtimeTables,
  ensureBestiaryTables,
  ensureChecklistTables,
  ensureShotTables,
  ensureClipReviewTables,
  ensureHydrateTables,
  ensureSoundByteTables,
  ensureSoundAlertTables,
  ensureHoardTables,
  ensurePokeballTables,
  ensureBattleLogTables,
  ensureSavingThrowTables,
  ensureQuoteTables,
  ensureGameStatsTables,
  ensureSeImportTables,
  ensureNightbotImportTables,
  ensureStreamGuardTables,
  ensureFollowBotTables,
  ensureModLogTables,
  ensureMotdTables,
  ensureFirstChatterTables,
  ensureWowTrophyTables,
];

async function schemaFingerprint(): Promise<string> {
  const source = [ensureTables, ...SCHEMA_HELPERS, migrateToCopper, ...SCHEMA_FUNCTIONS, migrateQuietDefaults].map((f) => f.toString()).join("\n");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

let schemaReady: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const fingerprint = await schemaFingerprint();
      try {
        const res = await sqlite.execute("SELECT fingerprint FROM schema_meta WHERE id = 1");
        if (String(res.rows[0]?.fingerprint ?? "") === fingerprint) return;
      } catch (_) { /* no schema_meta yet: run the full setup */ }
      // db.ts first (other files' tables don't depend on it, but its
      // migrations are the slow/ordered part); the rest are independent.
      await ensureTables();
      await Promise.all(SCHEMA_FUNCTIONS.map((ensure) => ensure()));
      // Needs command_toggles, points_settings and channel_bot_settings to exist.
      await migrateQuietDefaults();
      await sqlite.execute(
        "CREATE TABLE IF NOT EXISTS schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), fingerprint TEXT NOT NULL, updated_at INTEGER)",
      );
      await sqlite.execute("INSERT OR REPLACE INTO schema_meta (id, fingerprint, updated_at) VALUES (1, ?, ?)", [fingerprint, Date.now()]);
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

/** A request failed on a missing table/column: the schema is behind the
 * code somehow (e.g. a table dropped by hand). Forget the fingerprint so the
 * next request runs the full setup instead of trusting it. */
async function invalidateSchemaOnMissingTable(e: unknown) {
  if (!/no such (?:table|column)/i.test(String(e))) return;
  schemaReady = null;
  await sqlite.execute("DELETE FROM schema_meta").catch(() => {});
}

async function handleRequest(req: Request): Promise<Response> {
  await ensureSchema();
  const url = new URL(req.url);
  const path = url.pathname;

  const routed = await handleWebRoute(req, url, path, runPanelCommand);
  if (routed) return routed;

  if (req.method !== "POST") return new Response("OK");

  // ── EventSub webhook ──
  const rawBody = await req.text();
  if (!(await verifyEventSub(req, rawBody))) return new Response("Invalid signature", { status: 403 });
  const messageId = req.headers.get("Twitch-Eventsub-Message-Id") ?? "";
  if (!(await claimEventSubMessage(messageId))) return new Response("OK");
  const messageType = req.headers.get("Twitch-Eventsub-Message-Type");
  const body = JSON.parse(rawBody);

  if (messageType === "webhook_callback_verification") {
    return new Response(body.challenge, { headers: { "Content-Type": "text/plain" } });
  }

  if (messageType === "notification") {
    // Answer Twitch right away and run the command afterwards. Replies queue
    // per channel (waitForChatSlot in twitch.ts), so in a burst of commands
    // the response used to wait seconds for earlier replies to post; Twitch
    // wants a 2xx within a few seconds and revokes subscriptions that keep
    // missing it. The message is already claimed above, so a Twitch retry
    // would be dropped anyway — nothing is lost by not waiting.
    runInBackground(() => handleNotification(body));
    return new Response("OK");
  }

  if (messageType === "revocation") {
    const broadcasterId = String(
      body.subscription?.condition?.broadcaster_user_id ??
        body.subscription?.condition?.to_broadcaster_user_id ??
        "",
    );
    const subscriptionId = String(body.subscription?.id ?? "");
    const subscriptionType = String(body.subscription?.type ?? "");
    if (subscriptionType === "user.whisper.message") {
      await forgetWhisperInboxSubscription();
      await recordMonitorEvent("eventsub_revocation", `bot:${subscriptionType}:${subscriptionId}`);
    }
    if (broadcasterId) {
      if (subscriptionType === "channel.chat.message") {
        await markBroadcasterDisconnected(broadcasterId, String(body.subscription?.status ?? "revoked"), subscriptionId);
      } else {
        // A revoked extra subscription (sub/raid/ad break/…) only disables
        // that one feature — the rest of the bot keeps working. Forget just
        // that subscription: wiping every row would hide the still-active
        // ones from the status card and from the next reconnect's cleanup.
        await deleteExtraEventSubSubscriptionById(subscriptionId);
      }
      await recordMonitorEvent("eventsub_revocation", `${broadcasterId}:${subscriptionType}:${subscriptionId}`);
    }
  }
  return new Response("OK");
}

/** One EventSub notification: subs, raids, stream status, ad breaks,
 * redemptions, and chat messages (commands). Runs after the webhook has been
 * answered (see handleRequest); returned responses are ignored. */
async function handleNotification(body: any): Promise<Response | void> {
  const subscriptionType = String(body.subscription?.type ?? "");

  if (
    subscriptionType === "channel.subscribe" ||
    subscriptionType === "channel.subscription.message" ||
    subscriptionType === "channel.subscription.gift"
  ) {
    const subBroadcasterId: string = body.event?.broadcaster_user_id ?? "";
    const subUserLogin: string = body.event?.user_login ?? "";
    const subDisplay: string = body.event?.user_name ?? subUserLogin;
    const tier: string | undefined = body.event?.tier;
    const isAnonymousGifter = subscriptionType === "channel.subscription.gift" && Boolean(body.event?.is_anonymous);
    if (!subBroadcasterId || (!isAnonymousGifter && (await isChannelBot(subBroadcasterId, subUserLogin, body.event?.user_id ?? "", env("TWITCH_BOT_ID")) || await isIgnoredViewer(subBroadcasterId, subUserLogin)))) {
      return new Response("OK");
    }
    const subConnection = await getBroadcaster(subBroadcasterId);
    if (!subConnection || Number(subConnection.connected) !== 1) return new Response("OK");
    if (await isChannelBlocked(subBroadcasterId)) return new Response("OK");
    if (!(await isChannelEnabled(subBroadcasterId))) return new Response("OK");
    // The on-screen alert (alerts.ts) has its own switch and doesn't wait
    // for the stream to be live. A gift batch is one alert, like the
    // thank-you below: the per-recipient channel.subscribe events are skipped.
    if (!(subscriptionType === "channel.subscribe" && body.event?.is_gift)) {
      try {
        await pushAlert(subBroadcasterId, subscriptionType === "channel.subscribe"
          ? { kind: "sub", name: subDisplay, detail: tier }
          : subscriptionType === "channel.subscription.gift"
            ? { kind: "gift", name: isAnonymousGifter ? "" : subDisplay, amount: Number(body.event?.total ?? 1), detail: tier }
            : { kind: "resub", name: subDisplay, amount: Number(body.event?.cumulative_months ?? 1), detail: tier, message: String(body.event?.message?.text ?? "") });
      } catch (e) { await recordMonitorEvent("alert_error", String(e)); }
    }
    // Subs/resubs/gifts can land while the channel is offline — stay quiet
    // rather than thanking someone into an empty, offline chat. is_live is
    // kept current by the stream.online/offline notifications below, so
    // this reuses the connection row already fetched above (no extra call).
    if (Number(subConnection.is_live) !== 1) return new Response("OK");

    // A gift batch fires ONE channel.subscription.gift (with the total)
    // plus one channel.subscribe (is_gift=true) per recipient. Only the
    // batch event gets a thank-you, so a 10-gift bomb is one message
    // instead of eleven.
    if (subscriptionType === "channel.subscribe" && body.event?.is_gift) return new Response("OK");
    if (!(await isCommandGroupEnabled(subBroadcasterId, "subthanks"))) return new Response("OK");

    const thankYou =
      subscriptionType === "channel.subscribe"
        ? rollNewSubThankYou(subDisplay, tier)
        : subscriptionType === "channel.subscription.gift"
          ? rollGiftSubThankYou(isAnonymousGifter ? null : subDisplay, Number(body.event?.total ?? 1), tier)
          : rollResubThankYou(subDisplay, Number(body.event?.cumulative_months ?? 1), tier);
    if (thankYou) await sendChatMessage(thankYou, subBroadcasterId, [], { keepNames: true }); // usernames, not nicknames
    return new Response("OK");
  }

  if (subscriptionType === "channel.raid") {
    // channel.raid fires on the *receiving* channel's condition
    // (to_broadcaster_user_id), so the "from" fields identify the raider.
    const raidBroadcasterId: string = body.event?.to_broadcaster_user_id ?? "";
    const raiderLogin: string = body.event?.from_broadcaster_user_login ?? "";
    const raiderId: string = body.event?.from_broadcaster_user_id ?? "";
    const raiderDisplay: string = body.event?.from_broadcaster_user_name ?? raiderLogin;
    const viewers = Number(body.event?.viewers ?? 0);
    if (!raidBroadcasterId || await isChannelBot(raidBroadcasterId, raiderLogin, raiderId, env("TWITCH_BOT_ID")) || await isIgnoredViewer(raidBroadcasterId, raiderLogin)) {
      return new Response("OK");
    }
    const raidConnection = await getBroadcaster(raidBroadcasterId);
    if (!raidConnection || Number(raidConnection.connected) !== 1) return new Response("OK");
    if (await isChannelBlocked(raidBroadcasterId)) return new Response("OK");
    if (!(await isChannelEnabled(raidBroadcasterId))) return new Response("OK");
    try { await pushAlert(raidBroadcasterId, { kind: "raid", name: raiderDisplay, amount: viewers }); } catch (e) { await recordMonitorEvent("alert_error", String(e)); }
    // Stay quiet rather than thanking a raider into an offline channel
    // (reuses raidConnection.is_live already fetched above).
    if (Number(raidConnection.is_live) !== 1) return new Response("OK");
    if (!(await isCommandGroupEnabled(raidBroadcasterId, "raidthanks"))) return new Response("OK");
    await sendChatMessage(rollRaidThankYou(raiderDisplay, viewers), raidBroadcasterId, [], { keepNames: true });
    return new Response("OK");
  }

  // New follower: a short thank-you in chat (follow_thanks.ts).
  if (subscriptionType === "channel.follow") {
    // Follow bots (followbots.ts) are blocked first and get no thank-you.
    try {
      if (!(await maybeBlockFollowBot(body.event))) {
        await onFollow(body.event);
        await onFollowAlert(body.event);
      }
    } catch (e) { await recordMonitorEvent("follow_event_error", String(e)); }
    return new Response("OK");
  }

  // Cheers: an on-screen alert (alerts.ts) and any sound alert the bits pay for; there's no chat thank-you.
  if (subscriptionType === "channel.cheer") {
    try { await onCheerAlert(body.event); } catch (e) { await recordMonitorEvent("alert_error", String(e)); }
    try { await onSoundAlertCheer(body.event); } catch (e) { await recordMonitorEvent("sound_alert_error", String(e)); }
    return new Response("OK");
  }

  // Stream going live/offline (stream_status.ts). Keeps broadcasters.is_live
  // current so every other check above/below (and the merchant/timed-message
  // crons) can read it as a plain column instead of calling Twitch on every
  // message, and runs the start/end-of-stream hooks. A drop that comes back
  // within 5 minutes counts as the same stream and resets nothing.
  if (subscriptionType === "stream.online" || subscriptionType === "stream.offline") {
    const liveBroadcasterId: string = body.event?.broadcaster_user_id ?? "";
    if (liveBroadcasterId) {
      if (subscriptionType === "stream.online") await onStreamOnline(liveBroadcasterId, body.event?.started_at);
      else await onStreamOffline(liveBroadcasterId);
    }
    return new Response("OK");
  }

  // A real Twitch ad break just started (adalerts.ts): log it and tell chat.
  if (subscriptionType === "channel.ad_break.begin") {
    try { await onAdBreakBegin(body.event); } catch (e) { await recordMonitorEvent("ad_break_event_error", String(e)); }
    return new Response("OK");
  }

  if (subscriptionType === "channel.channel_points_custom_reward_redemption.add") {
    try { await handleRedemptionEvent(body.event); } catch (e) { await recordMonitorEvent("redemption_error", String(e)); }
    try { await onSoundAlertRedemption(body.event); } catch (e) { await recordMonitorEvent("sound_alert_error", String(e)); }
    // A "Hydrate" reward restarts the shot counter's hydration reminder timer (hydrate.ts).
    try { await onHydrateRedemption(body.event); } catch (e) { await recordMonitorEvent("hydrate_redeem_error", String(e)); }
    return new Response("OK");
  }

  // A command whispered to the bot (whisper_inbox.ts): run it as a chat
  // message from that viewer in their channel, with every reply whispered.
  if (subscriptionType === "user.whisper.message") {
    const cmd = await whisperedCommand(body.event);
    if (!cmd) return new Response("OK");
    return handleNotification({
      subscription: { type: "channel.chat.message" },
      viaWhisper: true,
      event: {
        broadcaster_user_id: cmd.broadcasterId,
        chatter_user_id: cmd.userId,
        chatter_user_login: cmd.login,
        chatter_user_name: cmd.display,
        message_id: `whisper:${String(body.event?.whisper_id ?? crypto.randomUUID())}`,
        message: { text: cmd.text, fragments: [{ type: "text", text: cmd.text }] },
        badges: [],
      },
    });
  }
  const viaWhisper = body.viaWhisper === true;
  // A button on the Twitch panel (runPanelCommand): like a whispered command,
  // it never reaches chat, so what's about chat messages skips it.
  const viaPanel = Array.isArray(body.panelReplies);
  const notInChat = viaWhisper || viaPanel;

  // Chatterino / 7TV append an invisible character (U+E0000) to get past
  // Twitch's duplicate-message check, and some clients add zero-width
  // spaces; either one makes "!importchar" fail the handlers' exact matches.
  let chatMessage: string = String(body.event?.message?.text ?? "").replace(/[\u{E0000}͏​-‍⁠﻿]/gu, "").trim();
  // "!auto hunt" means "!autohunt" (autohunt.ts).
  chatMessage = normalizeAutohuntSpelling(chatMessage);
  const chatter: string = body.event?.chatter_user_login ?? "";
  const display: string = body.event?.chatter_user_name ?? chatter;
  const chatterId: string = body.event?.chatter_user_id ?? "";
  const moderatorId: string = body.event?.moderator_user_id ?? "";
  const eventBroadcasterId: string = body.event?.broadcaster_user_id ?? "";
  const broadcasterId: string = eventBroadcasterId;
  const isModerator =
    chatterId === broadcasterId ||
    chatterId === eventBroadcasterId ||
    chatterId === moderatorId ||
    hasModeratorBadge(body.event) ||
    isBotAdminLogin(chatter);
  const baseUrl = PUBLIC_ORIGIN;
  // What the spam filters (automod.ts) need beyond the plain text.
  const modEvent = {
    message: chatMessage,
    messageId: String(body.event?.message_id ?? ""),
    fragments: body.event?.message?.fragments ?? [],
    badges: body.event?.badges ?? [],
  };

  if (await isChannelBot(broadcasterId, chatter, chatterId, env("TWITCH_BOT_ID"))) {
    // Accounts that are only *suspected* bots (flagged by !botcheck, or a
    // name ending in "bot") still face auto-ban: the viewer-bot accounts
    // that drop spam are exactly what !botcheck flags, and skipping them here
    // is how one bot of a pair got banned while the other walked free.
    if (!(await isTrustedChannelBot(broadcasterId, chatter, chatterId, env("TWITCH_BOT_ID")))) {
      const conn = await getBroadcaster(broadcasterId);
      if (
        conn && Number(conn.connected) === 1 && !(await isChannelBlocked(broadcasterId)) &&
        (await maybeAutoBan(chatMessage, display, chatter, chatterId, broadcasterId, isModerator, Number(conn.is_live) === 1, baseUrl) ||
          await maybeAutoMod(modEvent, display, chatter, chatterId, broadcasterId, isModerator, Number(conn.is_live) === 1))
      ) return new Response("OK");
    }
    // Bot messages (Nightbot, StreamElements, GuildScribe itself, etc.)
    // never get processed as commands, quoted by the chronicle, or replied
    // to by random NPC chatter, but they still count as chat activity
    // toward each feature's own minimum-messages gate.
    // PokemonCommunityGame spawns get a ball suggestion (pokeball.ts, off by default).
    await Promise.all([
      recordChronicleBotMessage(broadcasterId),
      recordNpcChatterBotMessage(broadcasterId),
      maybePokeballAdvice(broadcasterId, chatter, chatMessage),
    ]);
    return new Response("OK");
  }

  // Only process events for an actively connected broadcaster. This makes a
  // stale EventSub subscription harmless after disconnect/offboarding.
  // The connection row and the operator blocklist are independent reads —
  // fetch them concurrently instead of back-to-back.
  // channelOn is only needed further down, but fetching it here in the
  // same round-trip batch saves a sequential query on every message.
  const [connection, blocked, channelOn] = await Promise.all([
    getBroadcaster(broadcasterId),
    isChannelBlocked(broadcasterId),
    isChannelEnabled(broadcasterId),
  ]);
  if (!connection || Number(connection.connected) !== 1) return new Response("OK");

  // Operator blocklist always wins.
  if (blocked) return new Response("OK");

  // Whispered commands run in the channel the viewer last chatted in
  // (whisper_inbox.ts); the bot's whisper subscription is (re)made lazily.
  if (!notInChat) {
    defer(noteViewerChannel(chatterId, broadcasterId));
    noteChatMessage(broadcasterId); // chat pace for auto bot replies (chat_pace.ts)
  }
  defer(ensureWhisperInboxSubscription().catch(() => false));

  // A whispered command or panel button never reaches chat, so the spam filters below skip it.

  // Auto-ban "ai viewers" spam (see autoban.ts). Runs before the
  // offline-quiet gate below so spammers are banned even when the stream
  // is offline; the announcement itself stays quiet while offline. Off by
  // default per channel (!autoban on). Mods/broadcaster are exempt.
  if (
    !notInChat && await maybeAutoBan(chatMessage, display, chatter, chatterId, broadcasterId, isModerator, Number(connection.is_live) === 1, baseUrl)
  ) return new Response("OK");

  // Spam filters (automod.ts): links, caps, symbol walls, emote floods,
  // repetition, very long messages — delete/warn, then timeouts on a strike
  // ladder. Off by default (!automod on); mods, VIPs and ignored users exempt.
  if (
    !notInChat && await maybeAutoMod(modEvent, display, chatter, chatterId, broadcasterId, isModerator, Number(connection.is_live) === 1)
  ) return new Response("OK");

  // Hate-raid shield (stream_guard.ts): many new accounts posting the same
  // thing at once get banned and Shield Mode goes on. Off by default.
  if (
    !notInChat && await maybeHateRaid(modEvent, display, chatter, chatterId, broadcasterId, isModerator, Number(connection.is_live) === 1)
  ) return new Response("OK");

  // A mod put this viewer on the ignore list (!ignore @user, command_ignore.ts):
  // after moderation above, nothing else sees the message — no commands,
  // replies to mentions, triggers, swear jar, chat gold or watch time.
  // Mods and the broadcaster are never ignored.
  if (!isModerator && await isIgnoredViewer(broadcasterId, chatter)) return new Response("OK");

  // What chat is talking about, for the @-mention babushka (chat_context.ts).
  // After moderation, so spam and ignored viewers never become her context.
  if (!notInChat) noteChatLine(broadcasterId, chatter, display, chatMessage);
  // Who's around, for puff puff pass (pass_pipe.ts); commands count too.
  if (!notInChat) noteActiveChatter(broadcasterId, chatter, display);

  // Stay quiet in chat while the channel is offline — but let mod+ (the
  // broadcaster, lead moderators and moderators; see hasModeratorBadge in
  // utils.ts) keep using every command normally so they can test
  // GuildScribe without going live. Ambient/scheduled sends that don't come
  // from a specific chat message (sub/raid thank-yous above, merchant ads
  // and timed messages in their own cron files) are gated the same way,
  // with no mod exception since there's no "requesting user" for those.
  // connection.is_live is a plain column already fetched above — kept
  // current by the stream.online/offline notifications below, so this
  // check costs nothing extra (no Twitch API call in this hot path) for a
  // channel that's already caught up.
  // Exception: !roster / !bestiary / !gear list / !gold list / !treasury / !quotes / !commands only post a read-only link to their web
  // page, so they answer anyone even while offline (viewers browse between streams).
  const offlineExempt = /^!(?:roster|bestiary|quotes|commands|treasury|(?:gear|gold)\s+(?:list|all|page))$/i.test(chatMessage);
  if (!isModerator && !offlineExempt && Number(connection.is_live) !== 1) {
    // Channel connected before this feature existed — one-time backfill,
    // then re-check; every later message for this channel skips straight
    // to the column read above.
    let live = true;
    if (Number(connection.stream_status_subscribed) !== 1) {
      await backfillStreamStatusSubscription(broadcasterId, PUBLIC_ORIGIN);
      const refreshed = await getBroadcaster(broadcasterId);
      live = !!refreshed && Number(refreshed.is_live) === 1;
    } else {
      live = await recheckLiveStatus(broadcasterId);
    }
    if (!live) {
      if (viaWhisper) await whisperOffline(chatterId, broadcasterId);
      // Once ever per viewer: keep playing off stream in Wake in Verrowen (offstream.ts).
      if (!viaPanel && chatMessage.trim().startsWith("!")) await maybeOffstreamInvite(chatterId, chatter, broadcasterId);
      return new Response("OK");
    }
  }

  // A "!command" reply long enough to need 3+ chat messages is whispered
  // to this chatter instead, with a one-line summary in chat (whisper.ts).
  // Plain chat (triggers, chronicle, NPC chatter) always replies in chat.
  // Whisper mode (!whisperme, or the channel's replies.mode — by default
  // "auto": only while chat is quiet or busy; whisperme.ts) whispers every reply
  // addressed to this chatter instead.
  if (chatMessage.trim().startsWith("!")) {
    setReplyInitiator({ userId: chatterId, login: chatter, display, broadcasterId, command: chatMessage.trim().split(/\s+/)[0].toLowerCase() });
    if (viaPanel) collectPanelReplies(body.panelReplies);
    if (viaWhisper) setWhisperReplies("all");
    // A duel from the panel always answers in chat: the opponent never saw it typed.
    else if (viaPanel && /^!dndduel\b/i.test(chatMessage)) setWhisperReplies(false);
    else {
      const w = await wantsWhisperReplies(broadcasterId, chatterId);
      setWhisperReplies(w.on, { intro: w.intro });
    }
  }

  // Broadcaster-only disconnect/offboarding. `purge` additionally deletes channel data.
  const leaveMatch = chatMessage.trim().match(/^!dndbot\s+leave(?:\s+(purge))?$/i);
  if (leaveMatch) {
    if (chatterId !== broadcasterId && chatterId !== eventBroadcasterId) {
      await sendChatMessage(`@${display} only the broadcaster can disconnect GuildScribe.`, broadcasterId);
      return new Response("OK");
    }
    const purge = Boolean(leaveMatch[1]);
    const connection = await getBroadcaster(broadcasterId);
    try {
      if (connection?.subscription_id) await deleteEventSubSubscription(String(connection.subscription_id));
    } catch (e) {
      await queueEventSubCancellation(String(connection.subscription_id), broadcasterId, String(e));
      await recordMonitorEvent("eventsub_delete_error", `${broadcasterId}: cancellation queued for retry`);
    }
    for (const extra of await getExtraEventSubSubscriptions(broadcasterId)) {
      try {
        await deleteEventSubSubscription(extra.subscription_id);
      } catch (e) {
        await queueEventSubCancellation(extra.subscription_id, broadcasterId, String(e));
        await recordMonitorEvent("eventsub_delete_error", `${broadcasterId}: ${extra.kind} cancellation queued for retry`);
      }
    }
    await sendChatMessage(`@${display} GuildScribe is disconnecting from this channel${purge ? " and purging its stored guild data" : ""}.`, broadcasterId);
    await purgeAutohuntData(broadcasterId); // hunts stop with the bot, purge or not
    await purgeAdventureData(broadcasterId, purge); // and so do adventures (gear only goes with a purge)
    await purgeHuntCooldownData(broadcasterId, purge);
    await purgeWildShapeData(broadcasterId);
    await purgeRaidData(broadcasterId, purge);
    await purgeFactionWarData(broadcasterId);
    await purgeViewerNames(broadcasterId);
    await purgeReplyPages(broadcasterId);
    await purgeSeImportData(broadcasterId);
    await purgeNightbotImportData(broadcasterId);
    await purgeMotdData(broadcasterId);
    await purgeStreamGuardData(broadcasterId); // the offline lock acts on the channel, so it goes with the bot
    await purgeNowPlayingData(broadcasterId); // Spotify tokens go with the bot, purge or not
    if (purge) {
      await purgeChannelData(broadcasterId);
      await purgeWowTrophyData(broadcasterId);
      await purgeAdData(broadcasterId);
      await purgeAutoBanData(broadcasterId);
      await purgeAutoModData(broadcasterId);
      await purgeBotDetectData(broadcasterId);
      await purgeChannelBotData(broadcasterId);
      await purgeCommandIgnoreData(broadcasterId);
      await purgeChannelOptions(broadcasterId);
      await purgeDelveData(broadcasterId);
      await purgeAdAlertData(broadcasterId);
      await purgeFollowThanksData(broadcasterId);
      await purgeAlertData(broadcasterId);
      await purgeSongRequestData(broadcasterId);
      await purgeSongListData(broadcasterId);
      await purgeTipData(broadcasterId);
      await purgeSteamData(broadcasterId);
      await purgeFollowBotData(broadcasterId);
      await purgeModLogData(broadcasterId);
      await purgePointsData(broadcasterId);
      await purgeSwearJarData(broadcasterId);
      await purgeRedemptionData(broadcasterId);
      await purgeWatchtimeData(broadcasterId);
      await purgeBestiaryData(broadcasterId);
      await purgeChecklistData(broadcasterId);
      await purgeShotData(broadcasterId);
      await purgeClipReviewData(broadcasterId);
      await purgeHydrateData(broadcasterId);
      await purgeSoundByteData(broadcasterId);
      await purgeSoundAlertData(broadcasterId);
      await purgeHoardData(broadcasterId);
      await purgePokeballData(broadcasterId);
      await purgeSavingThrowData(broadcasterId);
      await purgeQuoteData(broadcasterId);
      await purgeGameStatsData(broadcasterId);
      await purgeFirstChatterData(broadcasterId);
    } else {
      await disconnectBroadcasterData(broadcasterId, false);
      await disconnectPointsData(broadcasterId);
      await disconnectRedemptionData(broadcasterId);
      await disconnectAdToken(broadcasterId);
    }
    return new Response("OK");
  }

  // Public channel list on tavernworks.dev (the "showcase" command group,
  // also on the dashboard). Matched before the group check so it can't be
  // swallowed by the "customcmds" switch that shares the !dndbot word.
  const showcaseToggle = chatMessage.trim().match(/^!dndbot\s+showcase(?:\s+(on|off|status))?$/i);
  if (showcaseToggle) {
    const action = (showcaseToggle[1] ?? "status").toLowerCase();
    if (action === "status") {
      const listed = await isCommandGroupEnabled(broadcasterId, "showcase");
      await sendChatMessage(`@${display} This channel is ${listed ? "listed" : "not listed"} on tavernworks.dev.`, broadcasterId);
    } else if (!isModerator) {
      await sendChatMessage(`@${display} only the broadcaster or a moderator can change that setting.`, broadcasterId);
    } else {
      const on = action === "on";
      await setCommandGroupEnabled(broadcasterId, "showcase", on);
      await sendChatMessage(
        `@${display} ${on ? "This channel is now listed on tavernworks.dev." : "This channel is no longer listed on tavernworks.dev."} (The site refreshes within a few minutes.)`,
        broadcasterId,
      );
    }
    return new Response("OK");
  }

  // !rob off pauses robbing for 15 minutes (rob.ts checks it); !rob on
  // lifts the pause early and also turns the dashboard's "rob" switch back
  // on. Matched before the group check so !rob on works while that's off.
  // No "status": that's a valid Twitch name someone could be robbing.
  const robToggle = chatMessage.trim().match(/^!rob\s+(on|off)$/i);
  if (robToggle) {
    if (!isModerator) {
      await sendChatMessage(`@${display} only the broadcaster or a moderator can turn robbing on or off.`, broadcasterId);
    } else if (robToggle[1].toLowerCase() === "off") {
      await setRobPause(broadcasterId, Date.now() + 15 * 60_000);
      await sendChatMessage(`@${display} Robbing is off for the next 15 minutes. Purses are safe. (!rob on to end it early.)`, broadcasterId);
    } else {
      await setRobPause(broadcasterId, 0);
      await setCommandGroupEnabled(broadcasterId, "rob", true);
      const goldOff = !(await isPointsEnabled(broadcasterId));
      await sendChatMessage(
        `@${display} Robbing is back on — !rob @player to try your luck.${goldOff ? " (Gold is off, so !rob stays quiet until !gold on.)" : ""}`,
        broadcasterId,
      );
    }
    return new Response("OK");
  }

  // Channel enable/disable toggle
  const botToggle = chatMessage.trim().match(/^!dndbot\s+(on|off|status)$/i);
  if (botToggle) {
    if (!isModerator) {
      await sendChatMessage(
        `@${display} only the broadcaster or a moderator can change the bot setting.`,
        broadcasterId,
      );
    } else if (botToggle[1].toLowerCase() === "status") {
      await sendChatMessage(
        `@${display} The guild hall is currently ${(await isChannelEnabled(broadcasterId)) ? "open" : "closed"} in this channel.`,
        broadcasterId,
      );
    } else {
      const enabled = botToggle[1].toLowerCase() === "on";
      await setChannelEnabled(broadcasterId, enabled);
      await sendChatMessage(
        `@${display} The guild hall is now ${enabled ? "open" : "closed"} in this channel. ${enabled ? "Adventurers may petition the scribes." : "The doors are barred until a steward reopens them."}`,
        broadcasterId,
      );
    }
    return new Response("OK");
  }

  // !feature <name> on|off|status — every dashboard switch from chat (feature_toggle.ts).
  if (await handleFeatureCommand(chatMessage, display, broadcasterId, isModerator, channelOn)) return new Response("OK");

  if (!channelOn) return new Response("OK");

  // !ai [on|off] — the bot-wide AI switch (ai_model.ts).
  if (await handleAiSwitchCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");

  // Every viewer gets a fantasy nickname the first time they chat (unless one
  // is already set) — chat replies use it in place of their name (mentions.ts).
  // Awaited so even their first reply uses it; cached, so usually no query.
  try { await ensureNickname(broadcasterId, chatter); } catch (e) { console.error("ensureNickname failed", e); }

  // A viewer can be targeted by nickname as well as by name ("!duel @Ironquill"):
  // nicknames in a command's arguments become the real login before any
  // handler sees them. !nick's own new-nickname argument is left alone.
  if (chatMessage.startsWith("!")) {
    try {
      chatMessage = resolveNicknameTargets(chatMessage, await getChannelNicknames(broadcasterId), !/^!nick\s/i.test(chatMessage));
    } catch (e) { console.error("resolveNicknameTargets failed", e); }
  }

  // Bookkeeping the reply doesn't depend on runs alongside it (defer —
  // awaited before the response is returned) instead of in front of it.
  defer(maybeLaunchRaidSafe(broadcasterId)); // due raid musters launch on any chat message
  defer(maybeResolveFactionWarSafe(broadcasterId)); // and due faction wars are fought
  // Watch-time clock (see watchtime.ts): every message while live, commands included.
  if (Number(connection.is_live) === 1) defer(trackWatchtime(broadcasterId, chatter, display));
  // Ad-break heads-up (adalerts.ts): at most one schedule check a minute per channel.
  if (Number(connection.is_live) === 1) defer(maybeAdHeadsUp(broadcasterId, baseUrl));
  // Pokéball advisor (pokeball.ts): a viewer's !pokecatch with a ball it doesn't know gets asked about.
  if (/^!pokecatch\s/i.test(chatMessage)) defer(maybeAskAboutBall(broadcasterId, chatter, chatMessage));

  // First-time chatter asking to play or for help gets a "chat first"
  // reminder instead of any other plain-chat reply (first_chatter.ts).
  try {
    if (
      !notInChat &&
      await maybeRemindFirstChatter({
        chatMessage, messageType: String(body.event?.message_type ?? ""), chatter, display, broadcasterId, isModerator,
        enabled: () => isCommandGroupEnabled(broadcasterId, "firstchat"),
      })
    ) return new Response("OK");
  } catch (e) { await recordMonitorEvent("first_chatter_error", String(e)); }

  // !silence <time> @user — a mod's free timeout (silence.ts). Ahead of the
  // command-group gate so it works with gold and the paid !silence switched off.
  if (await handleModSilenceCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");

  if (chatMessage.startsWith("!")) {
    // Throttle non-mod command spam before it reaches any handler or the DB.
    // !jar / !fine (swear jar) are deliberately exempt: no cooldown on their trigger.
    // The rate limit, the dashboard group switch and channel-point hexes
    // are independent lookups — run them together, then apply them in order.
    // Dashboard-controlled feature groups (see COMMAND_GROUPS in
    // utils.ts) are a silent no-op when disabled, same as the master
    // isChannelEnabled check just above — features with their own
    // dedicated toggle (market/chronicle/npc) and !dashboard itself are
    // deliberately excluded from COMMAND_GROUPS so they're unaffected.
    const group = groupForMessage(chatMessage, /^!dndduel\s/i.test(chatMessage) ? await getChannelRoster(broadcasterId) : undefined);
    const rateLimited = !isModerator && !/^!(?:jar|fine)(?:\s|$)/i.test(chatMessage);
    const [allowed, groupOn, hexNotice] = await Promise.all([
      rateLimited ? checkCommandRateLimit(broadcasterId, chatter, COMMAND_COOLDOWN_MS) : true,
      group ? isCommandGroupEnabled(broadcasterId, group) : true,
      checkFeatureLock(chatMessage, chatter, broadcasterId), // channel-point "can't use <feature>" hexes
    ]);
    // Throttle non-mod command spam before it reaches any handler.
    // !jar / !fine (swear jar) are deliberately exempt: no cooldown on their trigger.
    if (!allowed) return new Response("OK");
    const commandWord = chatMessage.split(/\s+/)[0].toLowerCase();
    defer(recordActivity(chatter, broadcasterId, commandWord, chatMessage));
    defer(recordViewerName(broadcasterId, chatter, display)); // for battle-log short names
    if (!groupOn) {
      await tellGroupOff(group!, commandWord, display, chatter, broadcasterId, isModerator);
      return new Response("OK");
    }
    if (hexNotice) {
      await sendChatMessage(`@${display} ${hexNotice}`, broadcasterId);
      return new Response("OK");
    }
  } else if (Number(connection.is_live) === 1) {
    // Copper for chatting (see points.ts): plain messages only, live only,
    // and a silent no-op unless the channel turned gold on (!gold on).
    // Silent bookkeeping, so it runs alongside the reply (see defer above).
    defer((async () => {
      if (await isCommandGroupEnabled(broadcasterId, "chatgold")) await maybeAwardChatPoints(chatMessage, chatter, display, broadcasterId);
    })());
  }

  // Dragon's Dice (gamble.ts): a plain "d6" from someone whose !gamble wager
  // is waiting for its die throws it.
  if (!chatMessage.startsWith("!") && gambleWaiting(broadcasterId, chatter) && (await isCommandGroupEnabled(broadcasterId, "gamble"))) {
    if (await handleGamblePick(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  }

  // Swear jar (see swearjar.ts): plain chat only. Takes 2 cp of gold per
  // swear word and announces it; never consumes the message, so the rest of
  // the chat handling (triggers, goodnight, etc.) still runs. Failures here
  // must never break normal chat handling.
  // Runs alongside the trigger/goodnight/chronicle handling below rather
  // than in front of it (see defer above).
  if (!chatMessage.startsWith("!")) {
    defer((async () => {
      if (!(await isCommandGroupEnabled(broadcasterId, "jar"))) return;
      try { await maybeChargeSwearJar(chatMessage, chatter, display, broadcasterId); }
      catch (e) { await recordMonitorEvent("swearjar_error", String(e)); }
    })());
  }

  // Command handlers (return true if handled)
  if (await handleCreationCommand(chatter, display, broadcasterId, chatMessage)) return new Response("OK");
  if (await handleBg3Command(chatter, display, broadcasterId, chatMessage, baseUrl)) return new Response("OK");
  if (await handleWowCharCommand(chatter, display, broadcasterId, chatMessage, baseUrl)) return new Response("OK");
  if (await handleWowTrophyCommand(chatMessage, chatter, display, broadcasterId, baseUrl)) return new Response("OK");
  if (await handleFactionWarCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleInitiativeCommand(chatMessage, broadcasterId, display, isModerator, chatter)) return new Response("OK");
  if (await handlePartyCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handlePartyDuelCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  // The peddler can't be attacked or robbed: !rob peddler, !stall rob,
  // !dndduel merchant, !attack the stall ... all fail with a mocking line.
  if (await handlePeddlerAssault(chatMessage, display, broadcasterId)) return new Response("OK");
  // Monster first: only claims exact "!dndduel" / "!dndduel attack" / "!dndduel monster …"
  // so player-vs-player "!dndduel @user" still falls through to handleDuelCommand.
  if (await handleMonsterDuelCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleDuelCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleMapCommand(chatMessage, chatter, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleCustomCommandManagement(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleTimedMessageCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleDashboardCommand(chatMessage, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleChecklistCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleShotCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleMerchantCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleHaggleCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleChronicleCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handlePointsCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleJarCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleRobCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleBribeCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleGambleCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleSilenceCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleAbilitiesCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleWildShapeCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleWatchtimeCommand(chatMessage, chatter, chatterId, display, broadcasterId, baseUrl)) return new Response("OK");
  if (await handleNickCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleBoonCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleAutohuntCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleAdventureCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  // Hunt and Hoard (hoard.ts), under "Monster hunts": its words fall through when
  // it's off or the channel has its own custom command of the same name.
  if (await handleHoardCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  // Voice !join / !rally / Pokéball throws (voice_commands.ts): !voice [join|rally|ball on|off].
  if (await handleVoiceCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  // Pokéball advisor toggle (pokeball.ts): !ball on/off/status.
  if (await handlePokeballCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleBestiaryCommand(chatMessage, chatter, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleHuntCooldownCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleRaidCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleAutoBanCommand(chatMessage, display, isModerator, broadcasterId, baseUrl)) return new Response("OK");
  if (await handleAutoModCommand(chatMessage, display, isModerator, broadcasterId, baseUrl)) return new Response("OK");
  if (await handleBotCheckCommand(chatMessage, display, isModerator, broadcasterId, baseUrl)) return new Response("OK");
  if (await handleCommandIgnoreCommand(chatMessage, chatter, display, isModerator, broadcasterId)) return new Response("OK");
  // Sery_Bot-style tools: !hateraid, !shield, !offlinelock, !onlinenotif, !onlinecheck,
  // !followbots, !removebots, !checkforbots, !clip, and the fun commands.
  if (await handleStreamGuardCommand(chatMessage, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleFollowBotCommand(chatMessage, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleClipCommand(chatMessage, chatter, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleFunCommand(chatMessage, display, broadcasterId)) return new Response("OK");
  if (!chatMessage.startsWith("!") && await isCommandGroupEnabled(broadcasterId, "funstuff") && await maybeBotBanter(chatMessage, broadcasterId)) return new Response("OK");
  // Headpats (headpats.ts): !headpat, !avatar, and now and then a headpat for one mentioned in chat.
  if (await handleHeadpatCommand(chatMessage, display, broadcasterId, String(connection.display_name || connection.login || "the streamer"), isModerator)) return new Response("OK");
  if (await maybeHeadpat(chatMessage, display, broadcasterId, String(connection.display_name || connection.login || "the streamer"))) return new Response("OK");
  if (await handleWhisperTestCommand(chatMessage, chatterId, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleWhisperMeCommand(chatMessage, chatterId, display, broadcasterId)) return new Response("OK");
  if (await handleWhisperAllCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (
    await handleNpcCommand(chatMessage, chatter, display, broadcasterId, isModerator)
  ) return new Response("OK");
  if (
    await handleAdCommand(chatMessage, display, broadcasterId, isModerator, baseUrl)
  ) return new Response("OK");
  if (await handleSnoozeCommand(chatMessage, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  if (await handleOracleCommand(chatMessage, chatter, display, broadcasterId)) return new Response("OK");
  if (await handleAskMeCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleSoundAlertCommand(chatMessage, chatter, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleSoundByteCommand(chatMessage, display, broadcasterId, isModerator)) return new Response("OK");
  if (await handleSongRequestCommand(chatMessage, chatter, display, broadcasterId, String(connection.login || broadcasterId), isModerator, modEvent.badges)) return new Response("OK");
  if (await handleTipCommand(chatMessage, display, broadcasterId, String(connection.login || broadcasterId), String(connection.display_name || connection.login || "this channel"))) return new Response("OK");
  if (await handleSteamCommand(chatMessage, display, broadcasterId, String(connection.display_name || connection.login || "this channel"), isModerator)) return new Response("OK");
  if (await handleAlertCommand(chatMessage, display, broadcasterId, String(connection.login || broadcasterId), isModerator)) return new Response("OK");
  if (await handleQuoteCommand(chatMessage, display, broadcasterId, isModerator, baseUrl)) return new Response("OK");
  // !stats (game_stats.ts): the game the dashboard picked, Warframe by default.
  if (await handleGameStatsCommand(chatMessage, display, broadcasterId)) return new Response("OK");

  await handleBuiltinChatCommand({ chatMessage, chatter, display, broadcasterId, isModerator, baseUrl });
}

// TWITCH_BOT_ID must be the numeric Twitch user ID belonging to TWITCH_BOT_TOKEN.

/** Logs a failed request or background job the same way: monitor event,
 * console, and a schema re-check if a table went missing. */
async function reportFailure(e: unknown) {
  await invalidateSchemaOnMissingTable(e);
  try { await recordMonitorEvent("unhandled_error", String(e)); } catch (_) { /* best effort */ }
  console.error("GuildScribe request failed", e);
}

/** Runs `work` after the response has gone out, in its own request scope
 * (reply initiator, deferred bookkeeping), so errors are reported instead of
 * becoming an unhandled rejection that would stop the process. */
function runInBackground(work: () => Promise<unknown>) {
  runRequestScope(work).catch(reportFailure);
}

/** Runs a button press from the Twitch panel (extension.ts) as if that viewer
 * had typed the command, and returns what the bot said. Answers as soon as the
 * command is done; its deferred bookkeeping finishes in the background. */
function runPanelCommand(cmd: PanelCommand): Promise<string[]> {
  const replies: string[] = [];
  return new Promise((resolve, reject) => {
    runInBackground(async () => {
      try {
        await handleNotification({
          subscription: { type: "channel.chat.message" },
          panelReplies: replies,
          event: {
            broadcaster_user_id: cmd.broadcasterId,
            chatter_user_id: cmd.userId,
            chatter_user_login: cmd.login,
            chatter_user_name: cmd.display,
            message_id: `panel:${crypto.randomUUID()}`,
            message: { text: cmd.text, fragments: [{ type: "text", text: cmd.text }] },
            badges: cmd.isModerator ? [{ set_id: "moderator" }] : [],
          },
        });
        resolve(replies);
      } catch (e) {
        reject(e);
        throw e; // reported by runInBackground
      }
    });
  });
}

// Switches whose words other chat bots (Nightbot, StreamElements…) commonly
// answer too: while one is off, viewers' commands stay silent rather than
// GuildScribe saying "switched off" next to the other bot's reply. This
// applies to mods too — the other bot answers them just the same.
const SILENT_WHEN_OFF = new Set(["lurk", "hug", "clips", "funstuff", "streamstats", "d20", "diceroll", "rollfate", "rollchecks", "logs", "connections"]);
const GROUP_OFF_NOTICE_MS = 10 * 60_000;
const groupOffNoticed = new Map<string, number>();

/** A !command whose dashboard switch is off: say so (once per viewer and
 * switch every 10 minutes) instead of ignoring it. */
async function tellGroupOff(group: string, commandWord: string, display: string, chatter: string, broadcasterId: string, isModerator: boolean) {
  if (SILENT_WHEN_OFF.has(group)) return;
  const key = `${broadcasterId}:${chatter}:${group}`;
  const now = Date.now();
  if (now - (groupOffNoticed.get(key) ?? 0) < GROUP_OFF_NOTICE_MS) return;
  groupOffNoticed.set(key, now);
  if (groupOffNoticed.size > 5000) groupOffNoticed.delete(groupOffNoticed.keys().next().value!);
  await sendChatMessage(
    isModerator
      ? `@${display} ${commandWord} is switched off in this channel. Turn it on with !feature ${group} on (or on the dashboard).`
      : `@${display} ${commandWord} is switched off in this channel — a mod can turn it on with !feature ${group} on.`,
    broadcasterId,
  );
}

export default async function (req: Request): Promise<Response> {
  try {
    return await runRequestScope(async () => {
      try {
        return await handleRequest(req);
      } catch (e) {
        await notifyCommandFailed(); // a !command that crashed gets a reply instead of silence
        throw e;
      }
    });
  } catch (e) {
    await reportFailure(e);
    // An OBS browser source keeps whatever page it first loaded, so a
    // transient failure on /overlay would stick until someone refreshes it.
    // Send a blank, transparent page that reloads itself instead.
    if (req.method === "GET" && new URL(req.url).pathname === "/overlay") {
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>GuildScribe overlay</title><style>html,body{background:transparent;margin:0}</style></head><body></body></html>`,
        { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "5" } },
      );
    }
    return new Response("Internal server error", { status: 500 });
  }
}
