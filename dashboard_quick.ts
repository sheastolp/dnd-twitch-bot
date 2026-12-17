// The dashboard's "Quick setup": GuildScribe's features as a handful of
// streamer-sized bundles (Gold, Fighting, Raid boss, The Endless Delve, …),
// each with a plain-words summary of what it does on stream and what, if
// anything, the streamer has to do. Flip any number of them and save once.
//
// A bundle is a set of the dashboard's existing switches: COMMAND_GROUPS keys
// (commandgroups.ts) and the dedicated ones (points, market, npc, …). It
// reads On when all of them are on, Off when all are off, and Mixed
// otherwise; a mixed bundle offers "Leave as is" so saving never flattens
// fine-tuning done in the full switch list further down the page. Only
// bundles whose choice differs from their current state are written. A
// bundle with a master switch (Gold) reads Off while the
// master is off, since nothing in it works then.

import { escapeHtml } from "./utils.ts";
import { COMMAND_GROUPS } from "./commandgroups.ts";
import { MAX_OPTION_TEXT, OPTIONS, defaultText, type OptionDef } from "./channel_options.ts";

export type QuickBundle = {
  key: string;
  icon: string;
  name: string;
  /** What it does on stream, for the streamer. */
  what: string;
  /** What the streamer has to do. */
  yourPart: string;
  /** Dashboard switches it turns on/off together. None = an options-only
   * card (no On/Off choice, not counted as a feature). */
  switches: string[];
  /** Other bundles it can't work without (shown, and checked on save). */
  needs?: string[];
  /** The module's own master switch: while it's off the whole bundle is off,
   * whatever its sub-switches say (the module and its sub-switches all start off). */
  master?: string;
  /** More plain-words detail, one short paragraph each, under `what`. */
  more?: string[];
  /** Options-only card: a choice option shown as its own one-click switch,
   * with the picked choice on the card's pill (label per choice). */
  choice?: { key: string; labels: Record<string, string> };
};

export const QUICK_BUNDLES: QuickBundle[] = [
  {
    key: "gold", icon: "🪙", name: "Gold & giveaways",
    what: "Viewers earn gold just by chatting while you're live, check it with !gold, gift it and race up a leaderboard. Run a giveaway any time with !giveaway.",
    yourPart: "Nothing — it runs itself.",
    switches: ["points", "chatgold", "goldcheck", "goldgive", "leaderboard", "giveaways", "rob"],
    master: "points",
  },
  {
    key: "characters", icon: "🧙", name: "Characters",
    what: "Viewers roll a D&D hero in one command (!createchar) and can view, level and back it up. Heroes are what everything else fights with.",
    yourPart: "Nothing.",
    switches: ["charcreate", "charsaves", "charimport", "charprogress", "charfun", "bg3char", "wowchar", "wowtrophies", "streamstats"],
  },
  {
    key: "fighting", icon: "⚔️", name: "Fighting & hunts",
    what: "Viewers duel each other or hunt monsters with !dndduel or !hunt, form parties, and send heroes on timed !autohunt trips. A shared bounty board pays for kills (!bounties), and a stall sells gear (!shop). Fights play out on their own and post one summary.",
    yourPart: "Nothing.",
    switches: ["duels", "hunts", "partyduels", "partyhunts", "party", "autohunt", "huntcooldown", "bestiary", "turn"],
    needs: ["characters"],
  },
  {
    key: "raid", icon: "🐉", name: "Raid boss",
    what: "A giant boss is posted when you go live (two per stream: the second goes up when the first falls). Viewers team up with !rally to chip away at it over the stream and share the loot when it falls. Every 30 minutes the bot reminds chat of the boss's status and to !rally.",
    yourPart: "Nothing — it appears automatically each stream.",
    switches: ["raid"],
    needs: ["characters"],
  },
  {
    key: "delve", icon: "🕯️", name: "The Endless Delve",
    what: "An idle dungeon game chat plays just by talking — a Words on Stream replacement with spells, bosses and upgrades. Use it on its own as an overlay anywhere, or inside the theme's Be right back and Just chatting scenes.",
    yourPart: "Nothing — add the stand-alone \"The Endless Delve\" overlay from !overlays to any scene (it's already in the theme). Every copy you have open plays the same game. Off hides it everywhere within a minute.",
    switches: ["delve"],
  },
  {
    key: "soundbytes", icon: "🔊", name: "Sound Bytes",
    what: "Tavern sound effects chat sets off with !sound — a nat 20 fanfare, the sad trombone of a nat 1, a dragon roar and more — played on stream with a card on screen.",
    yourPart: "Add the \"Sound Bytes\" overlay from !overlays to your scenes and tick Control audio via OBS. Mods tune the gap between sounds with !sound cooldown.",
    switches: ["soundbytes"],
  },
  {
    key: "soundalerts", icon: "📯", name: "Sound alerts",
    what: "Your own sound clips — air horns, memes, catchphrases — played on stream when chat types !sfx <name> (free or for gold), redeems a channel-point reward, or cheers bits. A SoundAlerts replacement with nothing to install.",
    yourPart: "Upload your clips on the dashboard's 📯 Sound alerts page and link each to a reward title or a bit amount if you like. Then add the \"Sound alerts\" overlay from !overlays to every scene you want them heard in (it's separate from Sound Bytes and the theme) and tick Control audio via OBS. Mods tune the gap between chat plays with !sfx cooldown.",
    switches: ["soundalerts"],
  },
  {
    key: "alerts", icon: "🔔", name: "On-screen alerts",
    what: "A card and a fanfare on stream for new followers, subs, resubs, gift subs, raids and cheers, so you don't need StreamElements or Streamlabs for alerts. Tips through your own links can be announced with !alert tip <name> <amount>.",
    yourPart: "Add the \"Alerts\" overlay from !overlays to your scenes (1920×1080) and tick Control audio via OBS. Try it with !alert test sub. For cheer alerts, reconnect GuildScribe once so Twitch grants bits:read.",
    switches: ["alerts"],
  },
  {
    key: "songrequests", icon: "🎶", name: "Song requests",
    what: "Chat adds songs to your Spotify queue with !sr <song name or Spotify link>. YouTube, SoundCloud and other links (and every request while Spotify isn't connected) go on the 🎶 Song request list on the dashboard instead, with the link and who asked, for you and your mods to tick off. !song says what's playing and who asked for it, !queue shows what's next (with a queue page to share), and mods — or whoever requested the song — can !skip it.",
    yourPart: "For the Spotify queue, connect Spotify on the dashboard's 🎵 Now playing page (connected before song requests existed? connect it again); Spotify only takes requests on Premium, with Spotify open and playing. For everything else, keep the 🎶 Song request list open and press Done as songs play. Set limits under ⚙ Options.",
    switches: ["songrequests"],
  },
  {
    key: "tips", icon: "🪙", name: "Tip page",
    what: "One page with your tip and donation links (PayPal, Ko-fi, Cash App, a Stripe link, your StreamElements or Streamlabs tip page…), posted in chat with !tip or !donate. Tips go straight to you; GuildScribe never handles money.",
    yourPart: "Add your links on the dashboard's 🪙 Tip page. For a tip alert on stream, a mod types !alert tip <name> <amount> (needs On-screen alerts).",
    switches: ["tips"],
  },
  {
    key: "steam", icon: "🎮", name: "Steam picker",
    what: "Can't decide what to play? Chat types !steam and GuildScribe rolls a random game from your Steam library, with its store link. !steam with <a friend's Steam profile> picks one you both own.",
    yourPart: "Type !steam link <your Steam profile link> in chat (your profile's Game details must be Public). Want it to pick only installed games? Run the uploader from the dashboard's 🎮 Steam picker page on your gaming PC.",
    switches: ["steam"],
  },
  {
    key: "chatreader", icon: "🗣️", name: "Chat Reader",
    what: "Reads your chat out loud to you — handy when streaming straight from a console with no second screen. Skips bots and !commands, drops messages mods delete, and never goes out on stream.",
    yourPart: "Type !chatreader in chat (or open it from !overlays), open the link on your phone or PC near you and tap Start. Pick the voice and speed under Settings.",
    switches: ["chatreader"],
  },
  {
    key: "headpats", icon: "🫳", name: "Headpats",
    what: "When chat says \"headpat\" or \"pat pat\", GuildScribe now and then gives you one (about 1 in 3, at most every 2 minutes). !headpat or !headpat @someone always gets one. No headpats while your avatar is on stream.",
    yourPart: "When your avatar (PNGtuber / VTuber model) goes on stream, a mod types !avatar on; !avatar off when it's gone again. Tune how often under ⚙ Options.",
    switches: ["headpats"],
  },
  {
    key: "clips", icon: "🎬", name: "Clips",
    what: "Anyone in chat clips the last 30 seconds with !clip [title] (!clip15 … !clip60 for other lengths), and GuildScribe posts the link. Turn on review under ⚙ Options and clips wait for you to trim and rename them on Twitch before they're posted.",
    yourPart: "Reconnect once if !clip says it can't make clips yet (it needs Twitch's clips permission). With review on, post or skip each clip from the dashboard's 🎬 Clips page, or a mod types !clip post.",
    switches: ["clips"],
  },
  {
    key: "shots", icon: "🥃", name: "Shot counter",
    what: "Counts the shots you take on stream. Turns itself on when your stream title says \"drunk\" (change the word or turn that off under ⚙ Options). Mods add one with !shot (!shot undo, !shot +2, !shot set 5, !shot reset) and anyone can check with !shots. Starts over at 0 each time you go live, and reminds you every 30 minutes to drink some water (change or turn off under ⚙ Options). Turn on listening under ⚙ Options (or !feature shot listen on in chat) and GuildScribe adds one by itself whenever you say \"that was stupid\", \"I'm stupid\" or \"that was worthy of one\".",
    yourPart: "Add the \"Shots taken\" overlay from !overlays if you want it on screen. Counting something else? Change the word under ⚙ Options — the commands change with it (drink → !drink, !drinks).",
    switches: ["shots"],
  },
  {
    key: "merchant", icon: "🛒", name: "Wandering merchant",
    what: "A peddler pops into chat now and then with a ware. Viewers haggle with !haggle — a sassy AI shopkeeper — and buy it with gold.",
    yourPart: "Nothing.",
    switches: ["market"],
    needs: ["gold"],
  },
  {
    key: "jar", icon: "🫙", name: "Swear jar",
    what: "Swearing in chat costs a few copper into the jar, and viewers can !fine you. Shows on the overlays; give the jar away with !jar giveaway.",
    yourPart: "Nothing.",
    switches: ["jar", "jarfine", "jarwords", "jargiveaway"],
    needs: ["gold"],
  },
  {
    key: "dice", icon: "🎲", name: "Dice & fate",
    what: "!d20, !roll 2d6+3, ability checks, yes/no omens, the !oracle and a natural-20 leaderboard.",
    yourPart: "Nothing.",
    switches: ["d20", "diceroll", "rollchecks", "rollfate", "rollcall", "oracle"],
  },
  {
    key: "npcs", icon: "🎭", name: "AI characters",
    what: "AI-voiced NPCs viewers can talk to with !npc talk, who sometimes chime into chat by themselves, plus occasional story-style quote-backs of chat.",
    yourPart: "Nothing — but they talk on their own, so turn off if you want a quiet chat.",
    switches: ["npc", "npcchatter", "chronicle"],
  },
  {
    key: "replies", icon: "💬", name: "Bot replies",
    what: "Where the bot answers when a viewer types a !command (!gold, !char, !roll…): posted in chat for everyone to see, or as a Twitch whisper — a private message only that viewer sees, which lands in their Twitch whispers instead of chat.",
    more: [
      "⚡ Auto, the default: in chat at a normal pace (5 to 10 viewer messages in the last minute), by whisper while chat is quieter or busier than that — change the numbers under ⚙ Options. It switches back and forth by itself as chat's pace changes. 💬 In chat and ✉️ By whisper always do that one.",
      "Why whisper? A busy chat buries the bot's answers, and viewers on the mobile app can lose them in seconds. Whispers keep chat for people talking, and each viewer still gets their answer. Anything meant for the whole chat (fight results, giveaways, the raid boss…) is still posted either way.",
      "Viewers always have the last word: !whisperme on or !whisperme off picks for themselves (kept in every channel; !whisperme auto hands it back to this setting), and anyone whispered because of this setting gets a one-time note with their first whisper saying why and how to switch back to chat. Mods can change this setting in chat with !whisperall auto/on/off.",
    ],
    yourPart: "Nothing — Auto suits most channels. Pick another below and press Save changes if you like.",
    switches: [],
    choice: { key: "replies.mode", labels: { auto: "⚡ Auto", chat: "💬 In chat", whisper: "✉️ By whisper" } },
  },
];

export type SwitchStates = Record<string, boolean>;

/** "on" when every switch is on, "off" when every one is off, else "mixed". */
export function bundleState(b: QuickBundle, s: SwitchStates): "on" | "off" | "mixed" {
  if (b.master && s[b.master] === false) return "off";
  const vals = b.switches.map((k) => s[k] !== false);
  return vals.every(Boolean) ? "on" : vals.some(Boolean) ? "mixed" : "off";
}

/** Every switch in a bundle exists somewhere the dashboard can set it. */
export function isKnownSwitch(key: string, dedicated: readonly string[]): boolean {
  return key in COMMAND_GROUPS || dedicated.includes(key);
}

/** The bundles' requested changes from the form: [bundle, on] for each one that differs from now. */
export function quickChanges(form: FormData, s: SwitchStates): Array<[QuickBundle, boolean]> {
  const out: Array<[QuickBundle, boolean]> = [];
  for (const b of QUICK_BUNDLES) {
    const want = String(form.get(`b_${b.key}`) ?? "");
    if (want !== "on" && want !== "off") continue; // "keep" or missing
    if (want !== bundleState(b, s)) out.push([b, want === "on"]);
  }
  return out;
}

/** Bundles left on that need one left off, after the changes: "Swear jar needs Gold & giveaways". */
export function missingNeeds(s: SwitchStates): string[] {
  const byKey = Object.fromEntries(QUICK_BUNDLES.map((b) => [b.key, b]));
  const notes: string[] = [];
  for (const b of QUICK_BUNDLES) {
    if (bundleState(b, s) === "off" || !b.needs) continue;
    const off = b.needs.filter((n) => bundleState(byKey[n], s) === "off").map((n) => byKey[n].name);
    if (off.length) notes.push(`${b.name} needs ${off.join(" and ")} on`);
  }
  return notes;
}

export const QUICK_CSS = `
.quick>p{margin:4px 0 12px}
.qgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:12px;align-items:start}
.qcard{padding:12px 16px;border:1px solid var(--edge);border-radius:8px;background:linear-gradient(180deg,#e9e0c5,#dfd2ad);box-shadow:0 2px 8px #6b44181f;transition:box-shadow .2s,border-color .2s}
.qcard.changed{border-color:var(--seal);box-shadow:0 0 0 2px #d9473a40,0 2px 8px #6b44181f}
.qcard>summary{justify-content:space-between}
.qcard>summary::before{order:-1}
.qcard h3{margin:0;flex:1;font-size:1.08rem;display:flex;align-items:center;gap:8px}
.qcard h3 .ico{font-size:1.3rem}
.qcard .pill{white-space:nowrap}
.qcard .pill.mixed{background:#e8dcb6;color:var(--ink-3)}
.qcard .pill.pending{box-shadow:0 0 0 2px #d9473a40}
.qbody{display:flex;flex-direction:column;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid var(--rule)}
.qcard .what{margin:0;font-size:.93rem;line-height:1.4}
.qcard .yours{margin:0;font-size:.85rem;color:var(--ink-3)}.qcard .yours b{color:var(--ink)}
.qcard .needs{margin:0;font-size:.8rem;color:var(--ink-3)}
.qcard .needs.warn{color:var(--seal);font-weight:600}
.seg{display:inline-flex;align-self:flex-start;border:1px solid var(--edge);border-radius:999px;overflow:hidden;background:#efe6c9}
.seg label{position:relative;cursor:pointer}
.seg input{position:absolute;opacity:0;pointer-events:none}
.seg span{display:block;padding:6px 16px;font-size:.85rem;font-weight:600;color:var(--ink-3)}
.seg label+label span{border-left:1px solid var(--edge)}
.seg input:checked+span{background:var(--ok);color:#fff8ee}
.seg input[value=off]:checked+span{background:#8a6f55}
.seg input[value=keep]:checked+span{background:#c9b88e;color:var(--ink)}
.seg input:focus-visible+span{outline:2px solid var(--seal);outline-offset:-2px}
.qopts{margin-top:4px;border-top:1px dashed var(--edge);padding-top:8px}
.qopts summary{cursor:pointer;font-size:.86rem;font-weight:600;color:var(--ink-3)}
.qfields{display:grid;gap:10px;margin-top:10px}
.qopt{display:grid;gap:3px}
.qopt .ql{font-size:.86rem;font-weight:600}
.qopt input{width:100%;padding:7px 10px;font:inherit;font-size:.92rem;border:1px solid var(--edge);border-radius:6px;background:#fbf6e6}
.qopt input::placeholder{color:#9a8566;font-style:italic}
.qopt input.edited{border-color:var(--seal);box-shadow:0 0 0 2px #d9473a30}
.qopt small{font-size:.76rem;color:var(--ink-3);line-height:1.3}
.qsave{position:sticky;bottom:10px;z-index:2;display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-top:14px;padding:10px 14px;border:1px solid var(--edge);border-radius:8px;background:#f3ead0f2;box-shadow:0 4px 14px #6b44182b}
.qsave .count{font-size:.9rem;color:var(--ink-3)}
`;

function statePill(st: "on" | "off" | "mixed"): string {
  return `<span class="pill ${st}">${st === "mixed" ? "Mixed" : st === "on" ? "On" : "Off"}</span>`;
}

/** One option's input: a text box with a suggestion list; blank means the default. */
function optionField(o: OptionDef, value: string): string {
  const id = `opt-${o.key.replace(/\./g, "-")}`;
  const list = `${id}-list`;
  const kind = o.kind === "duration" ? "e.g. 90s, 10m, 1h;" : "";
  return `<label class="qopt" for="${id}"><span class="ql">${escapeHtml(o.label)}</span>
<input id="${id}" name="opt_${escapeHtml(o.key)}" list="${list}" value="${escapeHtml(value)}" data-was="${escapeHtml(value)}" placeholder="${escapeHtml(defaultText(o))}" autocomplete="off" spellcheck="${o.kind === "text"}"${o.kind === "text" ? ` maxlength="${MAX_OPTION_TEXT}"` : ""} inputmode="${o.kind === "word" || o.kind === "text" || o.kind === "duration" ? "text" : "decimal"}" aria-describedby="${id}-hint">
<datalist id="${list}">${o.suggest.map((v) => `<option value="${escapeHtml(v)}"></option>`).join("")}</datalist>
<small id="${id}-hint">${escapeHtml([o.help, kind, `blank = ${defaultText(o)}`].filter(Boolean).join(" "))}</small></label>`;
}

/** An options-only card's choice switch (QuickBundle.choice). */
function choiceSwitch(b: QuickBundle, opts: Record<string, string>): { pill: string; seg: string; was: string } {
  const o = OPTIONS.find((x) => x.key === b.choice!.key)!;
  const was = opts[o.key] || String(o.def);
  const labels = b.choice!.labels;
  // The default posts blank, so saving the form never pins it as a custom value.
  const field = (v: string) => (v === String(o.def) ? "" : v);
  const seg = `<div class="seg" role="radiogroup" aria-label="${escapeHtml(o.label)}">${(o.choices ?? []).map((v) =>
    `<label><input type="radio" name="opt_${escapeHtml(o.key)}" value="${escapeHtml(field(v))}" data-pill="${escapeHtml(labels[v] ?? v)}"${v === was ? " checked" : ""}><span>${escapeHtml(labels[v] ?? v)}</span></label>`
  ).join("")}</div>`;
  return { pill: `<span class="pill">${escapeHtml(labels[was] ?? was)}</span>`, seg, was: field(was) };
}

/** The Quick setup form (posts intent=quick to /dashboard/features).
 * extra.whisperReady: the bot can send whispers (/connect-bot done), for the Bot replies card. */
export function renderQuickSetup(hiddenAuth: string, s: SwitchStates, opts: Record<string, string> = {}, extra: { whisperReady?: boolean } = {}): string {
  const byKey = Object.fromEntries(QUICK_BUNDLES.map((b) => [b.key, b]));
  const optionsBox = (b: QuickBundle) => {
    const list = OPTIONS.filter((o) => o.bundle === b.key && o.key !== b.choice?.key);
    if (!list.length) return "";
    const custom = list.filter((o) => opts[o.key]).length;
    return `<details class="qopts"><summary>⚙ Options${custom ? ` · ${custom} changed from default` : " · all default"}</summary><div class="qfields">${list.map((o) => optionField(o, opts[o.key] ?? "")).join("")}</div></details>`;
  };
  const cards = QUICK_BUNDLES.map((b) => {
    const more = (b.more ?? []).map((t) => `<p class="what">${escapeHtml(t)}</p>`).join("");
    if (!b.switches.length) {
      const c = b.choice ? choiceSwitch(b, opts) : null;
      // Whispers go nowhere until the bot account has granted them once.
      const warn = b.key === "replies" && extra.whisperReady === false
        ? `<p class="needs warn">Whispers aren't set up yet, so replies stay in chat whatever you pick: the bot account has to be connected once at <a href="/connect-bot">/connect-bot</a> (log in to Twitch as the bot first). <a href="/connect-bot/status">Check whisper status</a>.</p>`
        : "";
      return `<details class="qcard" id="qcard-${b.key}" data-bundle="${b.key}" data-options-only${c ? ` data-was="${escapeHtml(c.was)}"` : ""}><summary><h3><span class="ico" aria-hidden="true">${b.icon}</span>${escapeHtml(b.name)}</h3>${c ? c.pill : `<span class="pill">Options</span>`}</summary>
<div class="qbody"><p class="what">${escapeHtml(b.what)}</p>${more}<p class="yours"><b>Your part:</b> ${escapeHtml(b.yourPart)}</p>${warn}${c ? c.seg : ""}${optionsBox(b)}</div></details>`;
    }
    const st = bundleState(b, s);
    const opt = (v: string, label: string) =>
      `<label><input type="radio" name="b_${b.key}" value="${v}"${st === v || (v === "keep" && st === "mixed") ? " checked" : ""}><span>${label}</span></label>`;
    const needs = b.needs?.length
      ? `<p class="needs" data-needs="${b.needs.join(",")}">Needs ${b.needs.map((n) => escapeHtml(byKey[n].name)).join(" and ")} on.</p>`
      : "";
    // Collapsed, a card is just its name and an On/Off pill (kept in step with the picked choice by the script below).
    return `<details class="qcard" id="qcard-${b.key}" data-bundle="${b.key}" data-was="${st}"><summary><h3><span class="ico" aria-hidden="true">${b.icon}</span>${escapeHtml(b.name)}</h3>${statePill(st)}</summary>
<div class="qbody"><p class="what">${escapeHtml(b.what)}</p>${more}<p class="yours"><b>Your part:</b> ${escapeHtml(b.yourPart)}</p>${needs}
<div class="seg" role="radiogroup" aria-label="${escapeHtml(b.name)}">${opt("on", "On")}${opt("off", "Off")}${st === "mixed" ? opt("keep", "Mixed — leave as is") : ""}</div>${optionsBox(b)}</div></details>`;
  }).join("");
  const features = QUICK_BUNDLES.filter((b) => b.switches.length);
  const on = features.filter((b) => bundleState(b, s) === "on").length;
  return `<details class="folder big wide quick" id="sec-quick"><summary><h2 class="folder-name">Quick setup</h2><span class="tile-meta">${features.length} features · ${on} on</span></summary>
<p class="muted">Turn whole features on or off in one go. Each card shows whether it's on; open it to see what it does on stream and what you need to do (usually nothing). Open <strong>⚙ Options</strong> on a card to tune it: start typing for suggestions, or leave a box blank to use the default shown in it. Change as many as you like, then press <strong>Save changes</strong>. Fine-tune single commands in <a href="#sec-groups">Command groups</a> below; a feature you've fine-tuned shows as <em>Mixed</em> and is left alone unless you pick On or Off.</p>
<form method="post" action="/dashboard/features" id="quick-form">${hiddenAuth}<input type="hidden" name="intent" value="quick">
<div class="qgrid">${cards}</div>
<div class="qsave"><button type="submit" class="ember" id="quick-save">Save changes</button><span class="count" id="quick-count">No changes yet.</span></div></form>
<script>(function(){var f=document.getElementById("quick-form");if(!f)return;var all=[].slice.call(f.querySelectorAll(".qcard")),cards=all.filter(function(c){return!c.hasAttribute("data-options-only")});
function val(c){var i=c.querySelector("input:checked");return i?i.value:"keep"}
function sync(){var n=0,o=0,on={};cards.forEach(function(c){var v=val(c),was=c.getAttribute("data-was");var ch=v!=="keep"&&v!==was;
  var oc=[].filter.call(c.querySelectorAll(".qopt input"),function(i){var d=i.value.trim()!==i.getAttribute("data-was");i.classList.toggle("edited",d);return d}).length;o+=oc;
  c.classList.toggle("changed",ch||oc>0);if(ch)n++;
  var p=c.querySelector("summary .pill"),st=v==="keep"?was:v;p.className="pill "+st+(ch?" pending":"");p.textContent=st==="mixed"?"Mixed":st==="on"?"On":"Off";p.title=ch?"Not saved yet":"";on[c.getAttribute("data-bundle")]=v==="keep"?was!=="off":v==="on"});
  all.forEach(function(c){if(!c.hasAttribute("data-options-only"))return;var oc=[].filter.call(c.querySelectorAll(".qopt input"),function(i){var d=i.value.trim()!==i.getAttribute("data-was");i.classList.toggle("edited",d);return d}).length;
    var r=c.querySelector(".seg input:checked");if(r){var rc=r.value!==c.getAttribute("data-was");if(rc)oc++;var p=c.querySelector("summary .pill");p.textContent=r.getAttribute("data-pill");p.classList.toggle("pending",rc);p.title=rc?"Not saved yet":""}
    o+=oc;c.classList.toggle("changed",oc>0)});
  cards.forEach(function(c){var nd=c.querySelector(".needs");if(!nd)return;var miss=nd.getAttribute("data-needs").split(",").filter(function(k){return!on[k]});nd.classList.toggle("warn",on[c.getAttribute("data-bundle")]&&miss.length>0)});
  var parts=[];if(n)parts.push(n+" feature"+(n===1?"":"s"));if(o)parts.push(o+" option"+(o===1?"":"s"));
  document.getElementById("quick-count").textContent=parts.length?parts.join(" and ")+" will change.":"No changes yet."}
f.addEventListener("change",sync);f.addEventListener("input",sync);sync()})();</script></details>`;
}
