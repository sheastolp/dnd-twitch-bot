// Dashboard feature groups (COMMAND_GROUPS) and which group a chat command
// belongs to (groupForMessage).
// Split out of utils.ts to keep files a manageable size.

import { resolveCheckWithDc } from "./utils.ts";
import { findMonsterByName, type SoloMonster } from "./data.ts";

// ── Dashboard feature groups ──────────────────────────────────────────────
// Per-channel command toggles surfaced on the web dashboard
// (see dashboard.ts / pages.ts renderFeaturesSection). Each group's
// `commands` are the exact lowercased first-word tokens (without "!") that
// belong to it, matched against the first word of an incoming chat message.
//
// Deliberately NOT in any group here — they already have their own
// dedicated on/off switch (isChannelEnabled, isMerchantEnabled,
// isChronicleEnabled, isNpcEnabled in db.ts), or must always keep working:
//   - !dndbot on/off/status — the dashboard's master bot switch.
//   - !market on/off/status — merchant flavor ads, own dashboard toggle.
//   - !haggle <message> — bargains over the merchant's current listing;
//     gated by the same !market toggle rather than its own, so it's excluded
//     here too (see haggle.ts / isMerchantEnabled in db.ts). It also spends
//     and charges coin for agreed prices when coin is on (points_db.ts),
//     which has no effect on this exclusion.
//   - !stall — read-only view of the current listing and the asker's haggle
//     attempts left; gated by the same !market toggle as !haggle (haggle.ts).
//   - !chronicle on/off/status — passive quote-back, own dashboard toggle.
//   - !autoban on/off/status — "ai viewers" spam auto-ban (autoban.ts), own
//     per-channel toggle; broadcaster-only so it isn't a dashboard group.
//   - !npc ... — AI NPC chatter, own dashboard toggle.
//   - !checklist ... — the streamer's start-of-stream checklist
//     (checklist.ts), mod/broadcaster only with its own on/off.
//   - The gold system as a whole (isPointsEnabled in points_db.ts, off by
//     default) is its own switch; !gold on/off/status and the mod balance
//     tools (!gold add/remove/set) are never grouped so they stay reachable.
//     The individual gold cards (purse, gifting, leaderboard, giveaways,
//     swear jar, boons, chat earnings) each have a group below on top of it.
//   - !dashboard [reset] — must stay reachable even with "custom" off, or a
//     steward could lock themselves out of the page that turns things back on.
//   - !help, !start, !guide, !link, !commands, !dndbothelp — always available so players can
//     see why other commands aren't responding.
// !dndbot's *management* subcommands (add/edit/remove/list/cooldown) share
// the "dndbot" word with the master switch, but only reach the "customcmds"
// group check below because on/off/status are matched and returned first.
//
// Every group starts OFF in a channel until a steward switches it on (from
// the dashboard or chat), so the bot stays quiet when it first joins —
// except the few marked `defaultOn` (harmless, ask-only commands).
//
// One group per Guild Codex card (pages.ts renderGuidePage), so every card
// links to exactly one switch (#toggle-<key> on the dashboard, reached from
// the guide via /dashboard/go). `section` only sets the dashboard heading.
// `parent` is the older, coarser group a key was split out of: until a new
// group is switched for the first time it inherits the parent's saved state
// (db.ts isCommandGroupEnabled), so a channel that had e.g. "combat" off
// keeps duels, hunts, rob etc. off after the split.
// Commands that share one first word across several cards (!roll, !dndduel,
// !gold, !jar, !boon, !map, !party) are told apart by groupForMessage below.
export interface CommandGroup {
  label: string;
  section: string;
  commands: string[];
  parent?: string;
  /** Starts ON in a channel that has never switched it (the rest start off). */
  defaultOn?: boolean;
}

/** Groups in this section are shown with the dedicated switches, not as a folder. */
export const FEATURE_SECTION = "Bot & feature switches";

export const COMMAND_GROUPS: Record<string, CommandGroup> = {
  // Adventurer's parchment
  charfun: { section: "Adventurer's parchment", label: "For fun (!shmash)", commands: ["shmash"] },
  charprogress: { section: "Adventurer's parchment", label: "Manage progress (!levelup, !hp)", commands: ["levelup", "hp"], parent: "character" },
  charsaves: { section: "Adventurer's parchment", label: "Save and restore (!savechar, !loadchar, !resetchar, !transferchar)", commands: ["savechar", "loadchar", "resetchar", "transferchar"], parent: "character" },
  charimport: { section: "Adventurer's parchment", label: "Import from another channel (!importchar)", commands: ["importchar"], parent: "character" },
  charcreate: { section: "Adventurer's parchment", label: "Create and view (!newchar, !createchar, !char, !abilities, !wildshape, !roster)", commands: ["newchar", "createchar", "char", "abilities", "wildshape", "roster"], parent: "character" },
  streamstats: { section: "Adventurer's parchment", label: "Stream stats (!watchtime, !followage, !nick)", commands: ["watchtime", "followage", "nick"], parent: "misc" },
  gamestats: { section: "Adventurer's parchment", label: "Game stats (!stats — Warframe by default, game picked on the dashboard's Game stats page)", commands: ["stats"], parent: "misc" },
  // Fate's dice
  d20: { section: "Fate's dice", label: "D20 of Fate (!d20, bare !roll / !r, !save +mods)", commands: ["d20", "save"], parent: "dice" },
  diceroll: { section: "Fate's dice", label: "Dice expressions (!roll NdS, !roll @user)", commands: [], parent: "dice" },
  rollchecks: { section: "Fate's dice", label: "Saves & skill checks (!save dex, !roll stealth, !saves tally)", commands: ["saves"], parent: "dice" },
  rollfate: { section: "Fate's dice", label: "Ask fate (!roll <question>?)", commands: [], parent: "dice" },
  rollcall: { section: "Fate's dice", label: "Roll call (!rollcall)", commands: ["rollcall"], parent: "misc" },
  // Baldur's Gate 3
  bg3char: { section: "Baldur's Gate 3", label: "Roll a character, saved (!bg3)", commands: ["bg3"], parent: "character" },
  bg3roll: { section: "Baldur's Gate 3", label: "Roll a character, flavor only (!bg3roll)", commands: ["bg3roll"], parent: "bg3flavor" },
  bg3companion: { section: "Baldur's Gate 3", label: "Companion & origin (!bg3companion, !bg3origin)", commands: ["bg3companion", "bg3origin"], parent: "bg3flavor" },
  bg3loot: { section: "Baldur's Gate 3", label: "Loot & camp (!bg3loot, !bg3camp)", commands: ["bg3loot", "bg3camp"], parent: "bg3flavor" },
  bg3lookup: { section: "Baldur's Gate 3", label: "Knowledgebase (!bg3lookup)", commands: ["bg3lookup"], parent: "bg3flavor" },
  // The Division 2 (division2.ts).
  div2build: { section: "The Division 2", label: "Random agent build (!div2build)", commands: ["div2build"] },
  div2loot: { section: "The Division 2", label: "Loot drop & tonight's op (!div2loot, !div2mission)", commands: ["div2loot", "div2mission"] },
  div2lookup: { section: "The Division 2", label: "Knowledgebase (!div2lookup, !div2)", commands: ["div2lookup", "div2"] },
  // World of Warcraft (wow_forever.ts, wow_chars.ts).
  wowmonsters: { section: "World of Warcraft", label: "Azeroth bestiary: Classic and Forever monsters and dungeon bosses to hunt (!azeroth)", commands: ["azeroth"], defaultOn: true },
  wowfactionwar: { section: "World of Warcraft", label: "Faction wars: Alliance vs Horde battles, D&D heroes as sellswords (!factionwar)", commands: ["factionwar"], defaultOn: true },
  wowchar: { section: "World of Warcraft", label: "Make a WoW Classic/Forever hero who plays the game (!wowchar)", commands: ["wowchar"], parent: "character" },
  wowtrophies: { section: "World of Warcraft", label: "WoW trophies: view the items your kills drop and hold them in your hands for stats (!trophies, !equip)", commands: ["trophies", "trophy", "equip", "unequip"], parent: "wowchar" },
  wowforever: { section: "World of Warcraft", label: "WoW Forever launch countdown (!wow:forever)", commands: ["wow:forever", "wowforever"], defaultOn: true },
  // Guild archives
  rules: { section: "Guild archives", label: "Spells, classes & rules (!rules, !spell, !class, !feat, !monster)", commands: ["rules", "rule", "spell", "class", "feat", "monster"], parent: "archives" },
  items: { section: "Guild archives", label: "Equipment and abilities (!item, !ability)", commands: ["item", "ability"], parent: "archives" },
  races: { section: "Guild archives", label: "Races (!race, !subrace)", commands: ["race", "subrace"], parent: "archives" },
  // Arena, wilds & the company
  turn: { section: "Arena, wilds & the company", label: "Initiative tracker (!turn)", commands: ["turn"], parent: "combat" },
  party: { section: "Arena, wilds & the company", label: "Parties (!party)", commands: ["party"], parent: "combat" },
  duels: { section: "Arena, wilds & the company", label: "Player duels (!dndduel @user)", commands: [], parent: "combat" },
  // Also switches the Wandering Clerk's words (hoard.ts: !hunt, !ledger,
  // !bounties, !shop, !buy, !inv, !sell, !purse). They're deliberately
  // not listed under `commands`: hoard.ts checks this switch itself so that,
  // when it's off, !shop/!buy/... fall through to a channel's own custom
  // commands instead of being silently swallowed.
  hunts: { section: "Arena, wilds & the company", label: "Monster hunts (!dndduel [monster], !hunt, !bounties, !shop)", commands: [], parent: "combat" },
  partyduels: { section: "Arena, wilds & the company", label: "Party duels (!dndduel party)", commands: [], parent: "combat" },
  partyhunts: { section: "Arena, wilds & the company", label: "Party hunts (!dndduel party hunt)", commands: [], parent: "combat" },
  autohunt: { section: "Arena, wilds & the company", label: "Autohunt (!autohunt)", commands: ["autohunt", "autohuntstatus", "autohuntstop"], parent: "combat" },
  huntcooldown: { section: "Arena, wilds & the company", label: "Hunting cooldown (!huntcooldown)", commands: ["huntcooldown", "huntcd"], parent: "combat" },
  raid: { section: "Arena, wilds & the company", label: "Raid quest (!rally)", commands: ["raid"], parent: "combat" },
  bestiary: { section: "Arena, wilds & the company", label: "Bestiary (!bestiary — huntable monsters & what they've learned)", commands: ["bestiary"], parent: "combat" },
  // Chronicle, oracle & NPCs (chronicle and NPCs have their own switches)
  oracle: { section: "Chronicle, oracle & NPCs", label: "Oracle (!oracle)", commands: ["oracle"], parent: "dice" },
  // Gold, leaderboard & giveaways (needs the gold switch on as well)
  chatgold: { section: "Gold, leaderboard & giveaways", label: "Earning gold (copper for chatting)", commands: [] },
  goldcheck: { section: "Gold, leaderboard & giveaways", label: "Your purse (!gold, !gold @user)", commands: [] },
  goldgive: { section: "Gold, leaderboard & giveaways", label: "Gifting (!gold give)", commands: [] },
  leaderboard: { section: "Gold, leaderboard & giveaways", label: "Leaderboard (!gold top, !goldboard, !treasury)", commands: ["goldboard", "treasury"] },
  giveaways: { section: "Gold, leaderboard & giveaways", label: "Giveaways (!giveaway)", commands: ["giveaway"] },
  rob: { section: "Gold, leaderboard & giveaways", label: "Robbing (!rob)", commands: ["rob"], parent: "combat" },
  bribe: { section: "Gold, leaderboard & giveaways", label: "Bribing (!bribe — always fails, costs most of your purse)", commands: ["bribe"] },
  gamble: { section: "Gold, leaderboard & giveaways", label: "Dragon's Dice (!gamble <amount> — pick a die and roll against the dragon for gold)", commands: ["gamble"] },
  silence: { section: "Gold, leaderboard & giveaways", label: "Silencing (!silence @user — 50 gp for a 5-minute timeout)", commands: ["silence"] },
  jar: { section: "Gold, leaderboard & giveaways", label: "Swear jar (!jar, auto-fines for swearing)", commands: [] },
  jarfine: { section: "Gold, leaderboard & giveaways", label: "Fine the streamer (!fine)", commands: ["fine"] },
  jarwords: { section: "Gold, leaderboard & giveaways", label: "Jar vocabulary (!jar words, !jar forget)", commands: [] },
  jargiveaway: { section: "Gold, leaderboard & giveaways", label: "Jar giveaway (!jar giveaway [@user])", commands: [] },
  boonsetup: { section: "Gold, leaderboard & giveaways", label: "Link channel-point rewards (!boon add/remove/clear)", commands: [] },
  boonstatus: { section: "Gold, leaderboard & giveaways", label: "Reward status (!boon list, !boon status)", commands: [] },
  // Custom commands & triggers
  customcmds: { section: "Custom commands & triggers", label: "Custom commands (!dndbot add/edit/remove/cooldown/list)", commands: ["dndbot"], parent: "custom" },
  triggers: { section: "Custom commands & triggers", label: "Chat triggers (!trigger, passive keyword triggers)", commands: ["trigger"], parent: "custom" },
  vars: { section: "Custom commands & triggers", label: "Variables (!var)", commands: ["var"], parent: "custom" },
  timedmsgs: { section: "Custom commands & triggers", label: "Timed messages (!timedmsg)", commands: ["timedmsg"], parent: "custom" },
  // Quotes (quotes.ts) check this switch themselves, so a channel's own !quote
  // custom command still works when it's off (same as Sound Bytes below).
  quotes: { section: "Custom commands & triggers", label: "Quotes (!quote, !quotes, !quote add)", commands: [] },
  // Battle maps
  maps: { section: "Battle maps", label: "Create & view maps (!map create/list/view/delete)", commands: ["map"] },
  maptemplates: { section: "Battle maps", label: "Map templates (!map templates)", commands: [], parent: "maps" },
  mapterrain: { section: "Battle maps", label: "Edit the terrain (!map terrains/fill/paint)", commands: [], parent: "maps" },
  maptokens: { section: "Battle maps", label: "Place & move characters (!map addchar/move/removechar)", commands: [], parent: "maps" },
  // Onboarding and support
  botcheck: { section: "Onboarding and support", label: "Bot viewer check (!botcheck)", commands: ["botcheck"] },
  ads: { section: "Onboarding and support", label: "Ad-break tracking (!adcheck, !adslogged, !snooze)", commands: ["adcheck", "adslogged", "snooze"], parent: "misc" },
  adalerts: { section: "Onboarding and support", label: "Ad-break alerts (heads-up before ads, notice when they start)", commands: [] },
  // Automatic replies to Twitch events and plain chat. FEATURE_SECTION puts
  // them in the dashboard's "Bot & feature switches" square instead of a
  // Command groups folder. main.ts / chat_builtin.ts / follow_thanks.ts
  // check these themselves (no command word).
  followthanks: { section: FEATURE_SECTION, label: "Thank new followers in chat", commands: [] },
  subthanks: { section: FEATURE_SECTION, label: "Sub thank-yous (new subs, resubs and gift subs)", commands: [] },
  raidthanks: { section: FEATURE_SECTION, label: "Raid thank-yous (welcomes an incoming raid)", commands: [] },
  goodnight: { section: FEATURE_SECTION, label: "Goodnight send-offs (replies when chat says goodnight)", commands: [] },
  firstchat: { section: FEATURE_SECTION, label: "First-chatter manners (reminds a first-time chatter who asks to play or for help to chat first)", commands: [] },
  // Stream protection (stream_guard.ts / followbots.ts).
  hateraid: { section: FEATURE_SECTION, label: "Hate-raid shield (bans waves of new accounts posting the same thing, turns on Shield Mode; !hateraid)", commands: [] },
  followbots: { section: FEATURE_SECTION, label: "Block follow bots (removes bot-looking new followers; !followbots, !removebots)", commands: [] },
  golive: { section: FEATURE_SECTION, label: "Going-live announcement (title, game, and a warning if chat is locked down; !onlinenotif)", commands: [] },
  // Not a chat feature: whether this channel appears on tavernworks.dev's
  // public channel list (GET /api/channels in web_routes.ts). Off by default;
  // also switched from chat with !dndbot showcase on/off (main.ts).
  showcase: { section: "Onboarding and support", label: "Listed on tavernworks.dev (public channel list)", commands: [] },
  // Stream overlays. Sound Bytes' words (!sound, !sounds) aren't listed:
  // soundbytes.ts checks its switch itself, so a channel's own !sound custom
  // command still works (same as the hunting words above).
  delve: { section: "Stream overlays", label: "The Endless Delve (idle game overlay, on its own or in the theme; !delve)", commands: ["delve"] },
  soundbytes: { section: "Stream overlays", label: "Sound Bytes (!sound — tavern sound effects on stream)", commands: [] },
  // soundalerts.ts checks this switch itself (!sfx, its overlay, and main.ts's redemption and cheer handlers).
  soundalerts: { section: "Stream overlays", label: "Sound alerts (your own sound clips on stream — by !sfx, channel points or bits; own overlay)", commands: [] },
  // Chat Reader (chat_reader.ts): reads chat aloud to the streamer on their
  // phone/PC, for console streams. !chatreader (mods) posts
  // the link and says when it's off, so it isn't listed under `commands`.
  chatreader: { section: "Stream overlays", label: "Chat Reader (reads chat aloud to you — for console streams; !chatreader)", commands: [] },
  // shots.ts checks this switch itself: its words follow the shots.word
  // option (dashboard only), so they can't be listed here.
  // alerts.ts checks this switch itself (main.ts's EventSub handlers and
  // !alert), so a channel's own !alert custom command still works.
  alerts: { section: "Stream overlays", label: "On-screen alerts (follows, subs, gift subs, raids, cheers and tips on stream; !alerts)", commands: [] },
  // songrequests.ts checks this switch itself; !sr, !song and !skip yield to a channel's own custom command.
  songrequests: { section: "Stream overlays", label: "Song requests (!sr <song> adds it to your Spotify queue, or YouTube/other links to the mods' request list; !song, !queue, !skip)", commands: [] },
  // tips.ts: !tip / !donate post the channel's tip page; checks its switch itself.
  tips: { section: "Stream overlays", label: "Tip page (!tip — your tip/donation links on one GuildScribe page)", commands: [] },
  // steam.ts: !steam rolls a random game from the streamer's Steam library; checks its switch itself.
  steam: { section: "Stream overlays", label: "Steam picker (!steam — a random game from your Steam library; !steam with <profile> — one you both own; mods: !steam link <profile>)", commands: [] },
  shots: { section: "Stream overlays", label: "Shot counter (!shot — mods add one, !shots shows the count; Shots taken overlay)", commands: [] },
  // Everything else
  hug: { section: "Other", label: "Hugs (!hug)", commands: ["hug"], parent: "misc" },
  // headpats.ts checks this switch itself (plain-chat headpats too) and yields to custom commands.
  headpats: { section: "Other", label: "Headpats (\"headpat\" in chat sometimes gets one; !headpat [@user]; mods: !avatar on/off pauses them while the avatar's on stream)", commands: [] },
  // pass_pipe.ts checks this switch itself; it's a web address another bot's !pass calls, not a GuildScribe chat command.
  passpipe: { section: "Other", label: "Puff puff pass (another bot's !pass gets one active chatter from GuildScribe: /pass?channel=you&from=name)", commands: [] },
  // random_viewer.ts checks this switch itself; it's a web address another bot's custom-API variable calls.
  randomviewer: { section: "Other", label: "Random viewer (another bot's custom API gets one active chatter or the streamer from GuildScribe: /randomviewer?channel=you&from=name)", commands: [] },
  clips: { section: "Other", label: "Clips (!clip [title], !clip45, !clip60)", commands: ["clip", "clip15", "clip20", "clip30", "clip45", "clip60"] },
  // funstuff.ts FUN_WORDS; "good bot" / "bad bot" replies check this switch too.
  funstuff: { section: "Other", label: "Fun stuff (!coinflip, !flip, !jumble, !tempc/!tempf, !dadjoke, !catfact, !dogpic, …)", commands: ["coinflip",  "flip",  "angryflip",  "unflip",  "jumble",  "tempc",  "tempf",  "dadjoke",  "animalfact",  "catfact",  "dogfact",  "otterfact",  "penguinfact",  "slothfact",  "owlfact",  "sharkfact",  "frogfact",  "cowfact",  "duckfact",  "foxfact",  "pandafact",  "capybarafact",  "axolotlfact",  "beefact",  "dolphinfact",  "wolffact",  "raccoonfact",  "octopusfact",  "kittyfact",  "puppyfact",  "doggofact",  "seaotterfact",  "capyfact",  "beesfact",  "honeybeefact",  "redfoxfact",  "catpic",  "dogpic",  "foxpic",  "duckpic",  "capybarapic",  "kittypic",  "puppypic",  "doggopic",  "capypic",  "redfoxpic"] },
  lurk: { section: "Other", label: "Lurk (!lurk)", commands: ["lurk"] },
  // chat_builtin.ts checks this switch itself and yields to a channel's own
  // !so custom command (often imported from Nightbot/StreamElements).
  shoutout: { section: "Other", label: "Shoutouts (!so @user — mods)", commands: [] },
  logs: { section: "Other", label: "Activity log (!logs)", commands: ["logs"], parent: "misc" },
  connections: { section: "Other", label: "Connections (!connections)", commands: ["connections"], parent: "misc" },
  // Plain chat that @-tags the bot gets an AI reply as a sour Russian babushka
  // (babushka.ts checks this switch itself; there's no command word).
  mentionreply: { section: "Other", label: "Babushka replies when chat @-tags the bot (AI)", commands: [] },
  // askme.ts: AI answers from Wikipedia, with a source link. askme.ts checks
  // this switch itself so !askme on/off/status stays reachable while it's
  // off, and a channel's own !askme custom command still works.
  askme: { section: "Other", label: "Ask me anything (!askme <question> — AI answer with a source; !askme on/off)", commands: [] },
};

// ── Switches that depend on other switches ──────────────────────────────
// Dedicated (non-group) switches, by the key their dashboard tile and the
// guide's /dashboard/go?toggle=<key> links use.
export const DEDICATED_LABELS: Record<string, string> = {
  bot: "Entire bot",
  market: "Open-stall merchant",
  chronicle: "Chronicle",
  autoban: "Auto-ban",
  automod: "Spam filters",
  points: "Gold, leaderboard & giveaways",
  npc: "AI NPCs",
  npcchatter: "AI NPC chatter",
  pokeball: "Pokéball advisor",
  checklist: "Go-live checklist",
  botcheckauto: "Bot list auto-add",
};

/**
 * Switch → the other switches it can't work without (besides "Entire bot",
 * which gates everything). Only real code-level gates are listed: e.g. rob.ts,
 * swearjar.ts and points.ts go silent while gold (isPointsEnabled) is off;
 * hoard.ts's stall can't sell without gold. The dashboard and the Guild Codex draw their gold-bordered
 * "Needs …" links from this.
 */
export const TOGGLE_REQUIRES: Record<string, string[]> = {
  chatgold: ["points"],
  goldcheck: ["points"],
  goldgive: ["points"],
  leaderboard: ["points"],
  giveaways: ["points"],
  rob: ["points"],
  bribe: ["points"],
  gamble: ["points"],
  silence: ["points"],
  jar: ["points"],
  jarfine: ["points"],
  jargiveaway: ["points"],
  npcchatter: ["npc"],
  maptemplates: ["maps"],
  mapterrain: ["maps"],
  maptokens: ["maps"],
};

/** Every switch some other switch depends on. */
export const REQUIRED_TOGGLES = new Set(Object.values(TOGGLE_REQUIRES).flat());

/** Short display name of any switch: "Gold, leaderboard & giveaways", "Hunting". */
export function toggleLabel(key: string): string {
  const label = DEDICATED_LABELS[key] ?? COMMAND_GROUPS[key]?.label ?? key;
  const paren = label.indexOf(" (");
  return paren > 0 ? label.slice(0, paren) : label;
}

/** Short names for the switches others depend on, used on their links. */
const REQUIRED_SHORT: Record<string, string> = { points: "Gold", npc: "AI NPCs", maps: "Maps", bot: "Entire bot" };
export const requiredLabel = (key: string) => REQUIRED_SHORT[key] ?? toggleLabel(key);

/** Switches that need `key` (the reverse of TOGGLE_REQUIRES). */
export function requiredBy(key: string): string[] {
  return Object.entries(TOGGLE_REQUIRES).filter(([, reqs]) => reqs.includes(key)).map(([k]) => k);
}

const COMMAND_TO_GROUP: Record<string, string> = Object.fromEntries(
  Object.entries(COMMAND_GROUPS).flatMap(([group, def]) => def.commands.map((c) => [c, group])),
);

const DUEL_CONTROLS = new Set(["accept", "decline", "attack", "status", "show", "end", "cancel"]);

/**
 * Which dashboard group (if any) a "!" chat message belongs to — the first
 * word, refined by subcommand for words shared across several guide cards.
 * Returns null for anything that must stay reachable (steward on/off
 * switches, mod balance tools, and the shared accept/attack/status/end
 * controls of a fight already under way).
 */
export function groupForMessage(
  message: string,
  // The channel's live bestiary (bestiary.ts getChannelRoster), so a
  // `!dndduel <learned monster>` counts as a hunt, not a PvP duel.
  roster?: SoloMonster[],
): string | null {
  const parts = message.trim().toLowerCase().split(/\s+/);
  const word = (parts[0] ?? "").replace(/^!/, "");
  const sub = parts[1] ?? "";
  switch (word) {
    case "d20":
      return "d20";
    case "save": {
      // Mirrors the !save dispatch in chat_builtin.ts: !save dex is an
      // ability saving throw, anything else is the contest against the bot.
      const rest = message.trim().replace(/^!save\s*/i, "").replace(/^@\S+\s*/, "").trim();
      return rest && resolveCheckWithDc(rest)?.kind.type === "save" ? "rollchecks" : "d20";
    }
    case "roll":
    case "r": {
      // Mirrors the !roll dispatch in main.ts.
      let rest = message.trim().replace(/^!(?:roll|r)\s*/i, "").trim();
      let target = false;
      const t = rest.match(/^@(\S+)\s*(.*)$/);
      if (t) {
        target = true;
        rest = t[2].trim();
      }
      if (!rest) return target ? "diceroll" : "d20";
      if (resolveCheckWithDc(rest)) return "rollchecks";
      if (!target && !/^\d+d\d+([+-]\d+)?$/i.test(rest) && (/\s/.test(rest) || /\?$/.test(rest))) return "rollfate";
      return "diceroll";
    }
    case "dndduel": {
      if (sub === "party") {
        if (parts[2] === "hunt") return DUEL_CONTROLS.has(parts[3] ?? "") ? null : "partyhunts";
        return DUEL_CONTROLS.has(parts[2] ?? "") ? null : "partyduels";
      }
      if (!sub) return "hunts";
      if (sub === "monster") return DUEL_CONTROLS.has(parts[2] ?? "") ? null : "hunts";
      if (DUEL_CONTROLS.has(sub)) return null;
      if (sub.startsWith("@") || ["classic", "turn", "manual", "auto", "quick"].includes(sub)) return "duels";
      return findMonsterByName(parts.slice(1).join(" "), roster) ? "hunts" : "duels";
    }
    case "party":
      return sub === "hunt" ? "partyhunts" : "party";
    case "gold":
      if (["on", "off", "status", "add", "remove", "set"].includes(sub)) return null;
      if (sub === "top") return "leaderboard";
      if (sub === "give") return "goldgive";
      return "goldcheck";
    case "jar":
      if (sub === "words" || sub === "forget") return "jarwords";
      if (sub === "giveaway") return "jargiveaway";
      return "jar";
    case "boon":
      return ["add", "remove", "clear"].includes(sub) ? "boonsetup" : "boonstatus";
    case "map":
      if (sub === "templates") return "maptemplates";
      if (["terrains", "fill", "paint"].includes(sub)) return "mapterrain";
      if (["addchar", "move", "removechar"].includes(sub)) return "maptokens";
      return "maps";
  }
  return COMMAND_TO_GROUP[word] ?? null;
}
