// The Twitch Extension's Adventure tab (extension/panel.js): what the viewer's
// hero is up to — adventure, gear, autohunt, duels — and the buttons that change it.
//
// A button never carries command text: the panel names one of the actions
// below and this file turns it into the !command it stands for, which main.ts
// then runs exactly like that viewer typing it (dashboard switches, cooldowns,
// the ignore list and the offline rule all apply). See extension.ts for the
// routes.

import { sqlite } from "./sqlite.ts";
import { getCommandGroupToggles, getDuel, isChannelEnabled } from "./db.ts";
import { adventurePanel, gearPanel } from "./adventure.ts";
import { itemById } from "./adventure_items.ts";
import { getAutohuntSession } from "./autohunt_db.ts";
import { huntWaitMs } from "./huntcooldown.ts";
import { DUEL_ACCEPT_TIMEOUT_MS, isDuelIdle } from "./combat_shared.ts";
import { formatCoins } from "./coins.ts";
import { lookupViewerNames } from "./mentions.ts";

/** Autohunt trip lengths the panel offers, in minutes. */
const TRIPS = new Set([15, 30, 60, 120]);
const LOGIN_RE = /^@?([A-Za-z0-9_]{1,25})$/;

const FIXED: Record<string, string> = {
  "adventure-start": "!adventure start",
  "adventure-1": "!adventure 1",
  "adventure-2": "!adventure 2",
  "adventure-stop": "!adventure stop", // a party member just leaves the party
  "adventure-hunt-on": "!adventure hunt on",
  "adventure-hunt-off": "!adventure hunt off",
  "gear-best": "!adventure wear best",
  "autohunt-stop": "!autohunt stop",
  "duel-monster": "!dndduel",
  "duel-accept": "!dndduel accept",
  "duel-decline": "!dndduel decline",
  "duel-attack": "!dndduel attack",
  "duel-end": "!dndduel end",
};

/** Actions on one carried item, named by its key in the pack. */
const ON_ITEM: Record<string, string> = { "gear-wear": "wear", "gear-remove": "remove", "gear-sell": "sell", "gear-drop": "drop" };

/** The !command a panel button stands for, or what's wrong with the request. */
export function panelCommand(body: any): { command: string } | { error: string } {
  const action = String(body?.action ?? "");
  if (Object.hasOwn(FIXED, action)) return { command: FIXED[action] };
  if (Object.hasOwn(ON_ITEM, action)) {
    const key = body?.item;
    return Number.isSafeInteger(key) && key > 0 ? { command: `!adventure ${ON_ITEM[action]} =${key}` } : { error: "Pick an item first." };
  }
  if (action === "shop-buy") {
    const item = itemById(String(body?.item ?? ""));
    return item ? { command: `!adventure buy =${item.id}` } : { error: "The shop doesn't know that item." };
  }
  if (action === "autohunt-start") {
    const minutes = Number(body?.minutes);
    return TRIPS.has(minutes) ? { command: `!autohunt ${minutes}m` } : { error: "Pick one of the trip lengths." };
  }
  if (action === "duel-challenge") {
    const target = String(body?.target ?? "").trim().match(LOGIN_RE)?.[1];
    if (!target) return { error: "Type the Twitch name of who you want to duel." };
    return { command: body?.classic === true ? `!dndduel classic @${target}` : `!dndduel @${target}` };
  }
  return { error: "Unknown action." };
}

/** Which parts of the Adventure tab this channel has switched on; null = none of them. */
export async function loadPlayFeatures(channelId: string) {
  const [on, toggles] = await Promise.all([isChannelEnabled(channelId), getCommandGroupToggles(channelId)]);
  const features = { adventure: toggles.adventure, autohunt: toggles.autohunt, hunts: toggles.hunts, duels: toggles.duels };
  return on && Object.values(features).some(Boolean) ? features : null;
}

/** What this viewer's hero is doing. Read-only: nothing is resolved by looking. */
export async function loadPlay(channelId: string, login: string) {
  const now = Date.now();
  const [adventure, gear, hunt, huntWait, duel, challenges] = await Promise.all([
    adventurePanel(channelId, login),
    gearPanel(channelId, login),
    getAutohuntSession(channelId, login),
    huntWaitMs(channelId, login, now),
    getDuel(channelId),
    sqlite.execute(
      `SELECT challenger, defender, mode FROM duel_challenges
        WHERE broadcaster_id = ? AND (challenger = ? OR defender = ?) AND created_at >= ? ORDER BY created_at DESC`,
      [channelId, login, login, now - DUEL_ACCEPT_TIMEOUT_MS],
    ),
  ]);
  const d: any = duel && !isDuelIdle((duel as any).updated_at) ? duel : null;
  const rows = challenges.rows as any[];
  // The newest one, which is the one !dndduel accept answers.
  const incoming = rows.find((r) => String(r.defender) === login);
  const outgoing = rows.find((r) => String(r.challenger) === login);
  const mine = d && [String(d.challenger), String(d.defender)].includes(login);
  const iChallenged = mine && String(d.challenger) === login;
  const foe = mine ? String(iChallenged ? d.defender : d.challenger) : "";

  const logins = [incoming?.challenger, outgoing?.defender, foe].filter(Boolean).map(String);
  const names = logins.length ? await lookupViewerNames(channelId, logins).catch(() => new Map<string, string>()) : new Map<string, string>();
  const nameOf = (l: unknown) => names.get(String(l)) ?? String(l);
  const isClassic = (r: any) => String(r.mode ?? "auto").toLowerCase() === "classic";

  return {
    adventure,
    gear,
    autohunt: hunt
      ? {
        bouts: hunt.bouts,
        wins: hunt.wins,
        losses: hunt.losses,
        xp: hunt.total_xp,
        gold: hunt.total_copper > 0 ? formatCoins(hunt.total_copper) : null,
        nextInMs: Math.max(0, hunt.next_at - now),
        endsInMs: Math.max(0, hunt.ends_at - now),
      }
      : null,
    huntWaitMs: huntWait,
    duel: {
      incoming: incoming ? { from: nameOf(incoming.challenger), classic: isClassic(incoming) } : null,
      outgoing: outgoing ? { to: nameOf(outgoing.defender), classic: isClassic(outgoing) } : null,
      active: mine
        ? {
          foe: nameOf(foe),
          yourTurn: String(d.current_turn) === login,
          hp: Math.max(0, Number(iChallenged ? d.challenger_hp : d.defender_hp)),
          foeHp: Math.max(0, Number(iChallenged ? d.defender_hp : d.challenger_hp)),
        }
        : null,
    },
  };
}
