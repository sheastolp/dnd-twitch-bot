// GuildScribe — !adventure: a short text adventure your saved hero plays on
// its own. A quest is CHAPTERS scenes (adventure_data.ts), the last one a
// finale against the quest's villain. Every ~ADVENTURE_CHAPTER_MINUTES a
// chapter resolves with a real ability check (d20 + ability modifier +
// proficiency vs a DC that keeps pace with the hero's level) and posts one
// short update in chat.
//
//   !adventure            start one (or, while one is running, its status)
//   !adventure status     progress, hearts, rewards so far, what's next
//   !adventure 1 | 2      pick how your hero tackles the next scene
//                         (optional — otherwise the hero plays to its best stat)
//   !adventure stop       head home early, keeping what was earned
//
// Mostly automatic: each update announces the next scene and its two
// approaches; a viewer who says nothing lets the hero decide. A failed check
// costs a heart (a natural 1 costs two); out of hearts, the hero limps home.
// Each passed check pays level-appropriate XP and loot, the same awards a
// monster kill gives (awardMonsterXp / awardMonsterLoot — so nothing is
// earned while the stream is offline, and coin only with gold on), and
// beating the finale pays a bigger share.
//
// Like autohunt, a chapter is *resolved* whenever something looks at the
// adventure — the adventure cron (adventure_cron.ts, every minute) or the
// viewer's own !adventure command — and each chapter is claimed atomically
// (claimAdventureChapter), so it can never resolve twice. The cron skips
// offline channels, so an adventure pauses while the stream is down.

import { getCharacter } from "./db.ts";
import { withoutGear } from "./gear_boost.ts";
import { adjustBalance, canEarnGold, getBalance, isPointsEnabled, trySpend } from "./points_db.ts";
import { recordBattle } from "./battle_log.ts";
import { awardMonsterXp } from "./characters.ts";
import { awardMonsterLoot } from "./loot.ts";
import { formatCoins } from "./coins.ts";
import { sendChatMessages } from "./twitch.ts";
import { attackAbility, modifier } from "./utils.ts";
import type { Ability, Character } from "./types.ts";
import { type Approach, CHAPTERS, type CheckAbility, FINALES, type Quest, QUESTS, type Scene, SCENES } from "./adventure_data.ts";
import {
  bestKit,
  bonusText,
  type Carried,
  chapterDrop,
  findItem,
  type Item,
  itemText,
  kitBonus,
  kitHearts,
  PACK_SIZE,
  packOverflow,
  PRICE,
  sellPrice,
  shopStock,
  RARITY_ICON,
  SLOT_ICON,
  SLOTS,
} from "./adventure_items.ts";
import {
  addAdventureProgress,
  addToPack,
  type AdventureRecord,
  getAdventureRecord,
  recordAdventureResult,
  getPack,
  removeFromPack,
  setEquipped,
  type AdventureSession,
  claimAdventureChapter,
  countRunningAdventures,
  createAdventure,
  finishAdventure,
  getAdventure,
  setAdventurePick,
} from "./adventure_db.ts";

const MIN = 60_000;
const envMinutes = (name: string, fallback: number) => {
  const n = Number(Deno.env.get(name) ?? "");
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export { CHAPTERS };
export const CHAPTER_MS = envMinutes("ADVENTURE_CHAPTER_MINUTES", 3) * MIN;
/** Wait after an adventure ends before the same hero can start another. */
export const COOLDOWN_MS = envMinutes("ADVENTURE_COOLDOWN_MINUTES", 10) * MIN;
/** Heroes adventuring at once per channel — bounds chat noise. */
export const MAX_ACTIVE = Math.floor(envMinutes("ADVENTURE_MAX_ACTIVE", 10));
export const START_GRIT = 3;

export interface Plan {
  quest: number;
  /** CHAPTERS - 1 distinct indices into SCENES. */
  scenes: number[];
  finale: number;
}

type Rng = () => number;
const randInt = (n: number, rng: Rng) => Math.floor(rng() * n);

/** A random quest: which story, which scenes (no repeats) and which finale. */
export function makePlan(rng: Rng = Math.random): Plan {
  const pool = [...SCENES.keys()];
  const scenes: number[] = [];
  while (scenes.length < CHAPTERS - 1) scenes.push(pool.splice(randInt(pool.length, rng), 1)[0]);
  return { quest: randInt(QUESTS.length, rng), scenes, finale: randInt(FINALES.length, rng) };
}

export function parsePlan(raw: string): Plan {
  const p = JSON.parse(raw);
  return { quest: Number(p.quest) % QUESTS.length, scenes: (p.scenes as number[]).map((i) => Number(i) % SCENES.length), finale: Number(p.finale) % FINALES.length };
}

/** The scene for chapter `index` (0-based); the last is the finale. */
export function sceneAt(plan: Plan, index: number): Scene {
  return index >= CHAPTERS - 1 ? FINALES[plan.finale] : SCENES[plan.scenes[index]];
}

/** Fills a text's {hero}/{place}/{foe}/{prize}. */
export function fill(text: string, quest: Quest, hero: string): string {
  return text.replace(/\{(hero|place|foe|prize)\}/g, (_, k) => (k === "hero" ? hero : quest[k as "place" | "foe" | "prize"]));
}

type Hero = Pick<Character, "scores" | "proficiency" | "cls" | "level">;

/** The ability a check really uses for this hero ("ATK" → their attack stat). */
export const realAbility = (c: Hero, a: CheckAbility): Ability => (a === "ATK" ? attackAbility(c) : a);

/** d20 bonus for a check: ability modifier + proficiency + equipped adventure gear. */
export const checkBonus = (c: Hero, a: CheckAbility, kit: Item[] = []) =>
  modifier(Number(c.scores?.[realAbility(c, a)] ?? 10)) + Number(c.proficiency ?? 2) + kitBonus(kit, a, realAbility(c, a));

/** The approach (0 or 1) the hero takes when the viewer doesn't pick: the
 * one with the better bonus (gear included), the first on a tie. */
export const autoPick = (c: Hero, scene: Scene, kit: Item[] = []) =>
  checkBonus(c, scene.options[1].ability, kit) > checkBonus(c, scene.options[0].ability, kit) ? 1 : 0;

/** Check DC: 12 for a scene, 14 for the finale, +1 per 4 levels (the same
 * rate proficiency grows), so the odds stay about the same as heroes level. */
export const checkDc = (level: number, finale: boolean) => (finale ? 14 : 12) + Math.floor((Math.max(1, level) - 1) / 4);

export interface ChapterRoll {
  option: number;
  ability: Ability;
  roll: number;
  bonus: number;
  total: number;
  dc: number;
  success: boolean;
  /** Natural 20 (always succeeds, pays extra) / natural 1 (always fails, costs two hearts). */
  crit: boolean;
  fumble: boolean;
}

/** Rolls one chapter. `pick` is the viewer's 1/2, or 0 to let the hero decide. */
export function rollChapter(c: Hero, scene: Scene, pick: number, finale: boolean, rng: Rng = Math.random, kit: Item[] = []): ChapterRoll {
  const option = pick === 1 || pick === 2 ? pick - 1 : autoPick(c, scene, kit);
  const a = scene.options[option].ability;
  const roll = randInt(20, rng) + 1;
  const bonus = checkBonus(c, a, kit);
  const total = roll + bonus;
  const dc = checkDc(c.level, finale);
  const crit = roll === 20;
  const fumble = roll === 1;
  return { option, ability: realAbility(c, a), roll, bonus, total, dc, success: crit || (!fumble && total >= dc), crit, fumble };
}

const CR_STEPS = ["1/8", "1/4", "1/2", "1", "2", "3", "4", "5", "6", "7", "8"];
/** The monster CR a passed check is paid like: level-appropriate, two steps
 * up for the finale or a natural 20. */
export function rewardCr(level: number, big: boolean): string {
  const base = Math.min(CR_STEPS.length - 1, Math.floor(Math.max(1, level) / 2) + 1);
  return CR_STEPS[Math.min(CR_STEPS.length - 1, base + (big ? 2 : 0))];
}

export const hearts = (grit: number, max = START_GRIT) => "❤️".repeat(Math.max(0, grit)) + "🖤".repeat(Math.max(0, max - grit));
const signed = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The hero for an adventure check: its own scores, since adventure gear is
 * added by the check itself (kitBonus) rather than by getCharacter's boost. */
async function loadHero(username: string, broadcasterId: string): Promise<Character | null> {
  const c = await getCharacter(username, broadcasterId);
  return c ? withoutGear(c) : null;
}

// ── Gear: auto-equip and auto-pickup ──

/** The worn items. */
export const equippedOf = (pack: Carried[]) => pack.filter((c) => c.equipped).map((c) => c.item);

/** Wears the best item in each slot; returns the items newly put on. */
export async function autoEquip(broadcasterId: string, username: string): Promise<Item[]> {
  const pack = await getPack(broadcasterId, username);
  const kit = bestKit(pack);
  const changed = pack.some((c) => c.equipped !== kit.has(c.key));
  if (changed) await setEquipped(broadcasterId, username, kit);
  return pack.filter((c) => kit.has(c.key) && !c.equipped).map((c) => c.item);
}

/** Picks up a found item: into the pack (dropping the worst unworn item if
 * it's full, or leaving the new one behind if that's the worst), then
 * re-equips. Returns the chat note. */
export async function takeItem(broadcasterId: string, username: string, item: Item): Promise<string> {
  const pack = await getPack(broadcasterId, username);
  const incoming: Carried = { key: Number.MAX_SAFE_INTEGER, item, equipped: false };
  const overflow = packOverflow(pack, incoming);
  const found = `🎁 ${RARITY_ICON[item.rarity]} ${item.name}`;
  if (overflow === incoming) return `${found} left behind (pack full).`;
  if (overflow) await removeFromPack(broadcasterId, username, overflow.key);
  await addToPack(broadcasterId, username, item.id);
  const worn = await autoEquip(broadcasterId, username);
  const on = worn.includes(item) ? " equipped!" : " packed.";
  return `${found}${on}${overflow ? ` Dropped ${overflow.item.name}.` : ""}`;
}

/** A carried item by inventory number, or by name — preferring one that isn't worn. */
export function pickCarried(order: Carried[], query: string): Carried | undefined {
  if (/^\s*\d+\s*$/.test(query)) return findItem(order, query, (x) => x.item.name);
  return findItem(order.filter((x) => !x.equipped), query, (x) => x.item.name) ?? findItem(order, query, (x) => x.item.name);
}

/** The pack in the order !adventure inv numbers it: worn (weapon, armor, trinket), then the rest, oldest first. */
export function inventoryOrder(pack: Carried[]): Carried[] {
  const worn = SLOTS.map((s) => pack.find((c) => c.equipped && c.item.slot === s)).filter((c): c is Carried => !!c);
  return [...worn, ...pack.filter((c) => !worn.includes(c))];
}
const waitText = (ms: number) => `${Math.max(1, Math.ceil(ms / MIN))}m`;

/** "!adventure 1 = read the runes (INT) · !adventure 2 = put a shoulder into it (STR)" */
function choiceText(c: Hero, scene: Scene, quest: Quest, hero: string): string {
  const opt = (a: Approach, i: number) => `!adventure ${i + 1} = ${fill(a.label, quest, hero)} (${realAbility(c, a.ability)})`;
  return scene.options.map(opt).join(" · ");
}

/** The "what's next" tail of an update: the coming scene and its choices
 * (`brief`: the choices only, for an update that would otherwise be too long). */
export function nextUpText(c: Hero, plan: Plan, chapterIndex: number, hero: string, inMs: number, brief = false): string {
  const quest = QUESTS[plan.quest];
  const scene = sceneAt(plan, chapterIndex);
  const setup = brief ? `${scene.title}.` : fill(scene.setup, quest, hero);
  return `Next (${chapterIndex + 1}/${CHAPTERS}): ${setup} ${choiceText(c, scene, quest, hero)} — or your hero decides in ~${waitText(inMs)}.`;
}

/** One chat message's worth. */
export const CHAT_MAX = 500;

/** One resolved chapter as text: "Rope Bridge (2/5): Mira crosses slow and
 * careful — DEX 🎲14+5=19 vs DC 12 ✔ steps light as a cat…" */
export function chapterLine(r: ChapterRoll, scene: Scene, quest: Quest, hero: string, chapterNo: number): string {
  const a = scene.options[r.option];
  const mark = r.crit ? "✨ nat 20!" : r.fumble ? "💥 nat 1!" : r.success ? "✔" : "✘";
  return `${scene.title} (${chapterNo}/${CHAPTERS}): ${hero} ${fill(a.label, quest, hero)} — ${r.ability} 🎲${r.roll}${signed(r.bonus)}=${r.total} vs DC ${r.dc} ${mark} ${
    fill(r.success ? a.win : a.lose, quest, hero)
  }.`;
}

export interface AdventureReport {
  /** The chat message: every chapter resolved this time, then what's next or how it ended. */
  text: string;
  /** A shorter stand-in for chat when `text` won't fit in one message. */
  summary: string;
  done: boolean;
}

const rewardsText = (xp: number, copper: number) => `+${xp} XP${copper > 0 ? `, 🪙 +${formatCoins(copper)}` : ""}`;

/**
 * Resolves every chapter that is due for one adventure and returns the update
 * to post, or null when nothing was due or another resolver got there first.
 * `forceEnd` (!adventure stop) resolves nothing and ends it where it stands.
 */
export async function settleAdventure(
  session: AdventureSession,
  opts: { now?: number; rng?: Rng; forceEnd?: boolean } = {},
): Promise<AdventureReport | null> {
  const now = opts.now ?? Date.now();
  const rng = opts.rng ?? Math.random;
  const { broadcaster_id: bid, username, display_name: name } = session;
  const plan = parsePlan(session.plan);
  const quest = QUESTS[plan.quest];
  const lines: string[] = [];
  let s = session;
  let ended = "";
  let leveledTo: number | undefined;
  let hero: Character | null = null;

  // Catch-up: an offline stream pauses the cron, so several chapters can be due.
  while (s.finished_at === 0 && s.chapter < CHAPTERS && s.next_at <= now && !opts.forceEnd) {
    if (!(await claimAdventureChapter(bid, username, s.next_at, s.next_at + CHAPTER_MS))) break;
    hero = await loadHero(username, bid);
    if (!hero) {
      ended = "stopped";
      lines.push(`${name}'s hero is no longer on the roster, so the adventure is over.`);
      break;
    }
    const index = s.chapter;
    const finale = index >= CHAPTERS - 1;
    const scene = sceneAt(plan, index);
    const kit = equippedOf(await getPack(bid, username));
    const r = rollChapter(hero, scene, s.pick, finale, rng, kit);
    let xp = 0;
    let copper = 0;
    if (r.success) {
      const cr = rewardCr(hero.level, finale || r.crit);
      const gained = await awardMonsterXp(username, cr, bid);
      if (gained) {
        xp = gained.gained;
        if (gained.leveledTo) leveledTo = gained.leveledTo;
      }
      copper = (await awardMonsterLoot([username], cr, bid))?.[0]?.copper ?? 0;
    }
    const gritLost = r.success ? 0 : r.fumble ? 2 : 1;
    const line = chapterLine(r, scene, quest, name, index + 1);
    // Loot: sometimes on a passed check, always on a nat 20 or a won finale; picked up and worn automatically.
    const found = chapterDrop(r.success, finale || r.crit, rng);
    const drop = found ? ` ${await takeItem(bid, username, found)}` : "";
    lines.push(line + (xp || copper ? ` ${rewardsText(xp, copper)}.` : "") + drop);
    await addAdventureProgress(bid, username, { success: r.success, gritLost, xp, copper, levels: leveledTo ? 1 : 0, line: line + drop });
    s = (await getAdventure(bid, username)) ?? s;
    if (finale) ended = r.success ? "won" : "fled";
    else if (s.grit <= 0) ended = "fallen";
    if (ended) break;
  }
  if (opts.forceEnd && s.finished_at === 0) ended = "stopped";
  if (!lines.length && !ended) return null;

  if (ended) {
    await finishAdventure(bid, username, ended, now);
    await recordAdventureResult(bid, username, s, ended, quest.title, now);
    // The battle tracker's "Recent battles" (overlay) and the Orrery's deeds.
    await recordBattle(bid, {
      kind: "adventure",
      side: name,
      foe: quest.foe,
      outcome: ended === "won" ? "win" : ended === "fallen" ? "loss" : "retreat",
      note: `${quest.title} · ${s.successes}/${s.chapter} checks`,
    });
  }
  const totals = `${s.successes}/${s.chapter} checks passed, ${rewardsText(s.total_xp, s.total_copper)}`;
  const level = leveledTo ? ` 🎉 Leveled up to ${leveledTo}!` : "";
  let tail: string;
  let briefTail = "";
  if (ended === "won") tail = `🏆 "${quest.title}" complete! ${totals}.${level}`;
  else if (ended === "fled") tail = `🏳️ "${quest.title}" ends in retreat: ${totals}.${level}`;
  else if (ended === "fallen") tail = `💀 Out of hearts, ${name} limps home. "${quest.title}" ends at chapter ${s.chapter}/${CHAPTERS}: ${totals}.${level}`;
  else if (ended === "stopped") tail = `🏠 ${name} heads home from "${quest.title}" after ${s.chapter}/${CHAPTERS} chapters: ${totals}.`;
  else {
    hero ??= await loadHero(username, bid);
    tail = `${hearts(s.grit, s.max_grit)}${level}` + (hero ? ` ${nextUpText(hero, plan, s.chapter, name, s.next_at - now)}` : "");
    briefTail = `${hearts(s.grit, s.max_grit)}${level}` + (hero ? ` ${nextUpText(hero, plan, s.chapter, name, s.next_at - now, true)}` : "");
  }
  const head = `📜 @${name} `;
  const squash = (t: string) => t.replace(/\s+/g, " ").trim();
  let text = squash(`${head}${lines.join(" ")} ${tail}`);
  if (text.length > CHAT_MAX && briefTail) text = squash(`${head}${lines.join(" ")} ${briefTail}`);
  const recent = lines.length ? `${lines[lines.length - 1]}${lines.length > 1 ? ` (+${lines.length - 1} earlier)` : ""} ` : "";
  const summary = `${head}${recent}${ended ? tail : `${hearts(s.grit, s.max_grit)}${level} Next up: chapter ${s.chapter + 1}/${CHAPTERS} — !adventure status for your choices.`}`;
  return { text, summary: summary.replace(/\s+/g, " ").trim(), done: !!ended };
}

export function postAdventureReport(r: AdventureReport, broadcasterId: string) {
  return sendChatMessages(r.text, broadcasterId, { summary: r.summary, ai: false });
}

/** Handles !adventure [status|stop|1|2]. Returns true if the message matched. */
export async function handleAdventureCommand(
  chatMessage: string,
  chatter: string,
  display: string,
  broadcasterId: string,
): Promise<boolean> {
  const m = chatMessage.trim().match(/^!adventure(?:\s+(\S+)(?:\s+(.*))?)?$/i);
  if (!m) return false;
  const arg = (m[1] ?? "").toLowerCase();
  const rest = (m[2] ?? "").trim();
  const user = chatter.toLowerCase();
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  const now = Date.now();

  let session = await getAdventure(broadcasterId, user);
  // Bring a running adventure up to date first, so every answer is current.
  if (session && session.finished_at === 0) {
    const report = await settleAdventure(session, { now });
    if (report) await postAdventureReport(report, broadcasterId);
    session = await getAdventure(broadcasterId, user);
    if (report && (!arg || arg === "status")) return true; // that update already says where things stand
  }
  const running = session && session.finished_at === 0 ? session : null;

  if (arg === "shop" || arg === "store") return await showShop(display, broadcasterId), true;
  if (arg === "buy") return await buyItem(rest, user, display, broadcasterId), true;
  if (arg === "sell") return await sellItem(rest, user, display, broadcasterId), true;
  if (arg === "drop") return await dropItem(rest, user, display, broadcasterId), true;
  if (["inv", "inventory", "bag", "pack", "gear", "kit"].includes(arg)) return await showInventory(user, display, broadcasterId), true;

  if (arg === "stop" || arg === "end" || arg === "quit") {
    if (!running) {
      await say("you're not on an adventure. Start one with !adventure.");
      return true;
    }
    const report = await settleAdventure(running, { now, forceEnd: true });
    if (report) await postAdventureReport(report, broadcasterId);
    return true;
  }

  if (arg === "1" || arg === "2") {
    if (!running) {
      await say("you're not on an adventure. Start one with !adventure.");
      return true;
    }
    const plan = parsePlan(running.plan);
    const quest = QUESTS[plan.quest];
    const scene = sceneAt(plan, running.chapter);
    const c = await loadHero(user, broadcasterId);
    const kit = equippedOf(await getPack(broadcasterId, user));
    const a = scene.options[Number(arg) - 1];
    await setAdventurePick(broadcasterId, user, Number(arg));
    await say(
      `got it — at ${scene.title} your hero ${fill(a.label, quest, display)}${c ? ` (${realAbility(c, a.ability)} ${signed(checkBonus(c, a.ability, kit))})` : ""}, in ~${
        waitText(running.next_at - now)
      }.`,
    );
    return true;
  }

  if (arg === "status" || (!arg && running)) {
    if (!running) {
      if (session) {
        const quest = QUESTS[parsePlan(session.plan).quest];
        const how: Record<string, string> = { won: "🏆 completed", fled: "🏳️ fled", fallen: "💀 out of hearts", stopped: "🏠 headed home" };
        const wait = session.finished_at + COOLDOWN_MS - now;
        await say(
          `your last adventure, "${quest.title}": ${how[session.outcome] ?? "ended"} after ${session.chapter}/${CHAPTERS} chapters, ${session.successes} checks passed, ${
            rewardsText(session.total_xp, session.total_copper)
          }. ${wait > 0 ? `Your hero rests for ${waitText(wait)} more.` : "Ready for another — !adventure."}`,
        );
      } else await say("you're not on an adventure. Start one with !adventure.");
      return true;
    }
    const plan = parsePlan(running.plan);
    const quest = QUESTS[plan.quest];
    const c = await loadHero(user, broadcasterId);
    const scene = sceneAt(plan, running.chapter);
    const pick = running.pick ? `you picked ${running.pick} (${fill(scene.options[running.pick - 1].label, quest, display)})` : "";
    await say(
      `📜 "${quest.title}" — ${running.chapter}/${CHAPTERS} chapters done, ${hearts(running.grit, running.max_grit)}, ${running.successes} checks passed, ${
        rewardsText(running.total_xp, running.total_copper)
      }. ${c ? nextUpText(c, plan, running.chapter, display, running.next_at - now) : ""}${pick ? ` (${pick})` : ""} !adventure stop to head home.`,
    );
    return true;
  }

  if (arg) {
    await say("try !adventure (start), !adventure status, !adventure 1 / 2 (pick how your hero tackles the next scene), !adventure stop, !adventure shop, !adventure buy <#>, !adventure sell <#>, !adventure drop <#> or !adventure inv.");
    return true;
  }

  // Start
  const c = await loadHero(user, broadcasterId);
  if (!c) {
    await say("you need a saved character to go adventuring — try !createchar first.");
    return true;
  }
  if (session && session.finished_at + COOLDOWN_MS > now) {
    await say(`your hero is still recovering from the last adventure — ready in ${waitText(session.finished_at + COOLDOWN_MS - now)}.`);
    return true;
  }
  if (await countRunningAdventures(broadcasterId) >= MAX_ACTIVE) {
    await say(`the roads are crowded (${MAX_ACTIVE} heroes already adventuring) — try again shortly.`);
    return true;
  }
  const plan = makePlan();
  const quest = QUESTS[plan.quest];
  await autoEquip(broadcasterId, user);
  const kit = equippedOf(await getPack(broadcasterId, user));
  const maxGrit = START_GRIT + kitHearts(kit);
  await createAdventure({
    broadcaster_id: broadcasterId,
    username: user,
    display_name: display,
    started_at: now,
    next_at: now + CHAPTER_MS,
    chapter: 0,
    plan: JSON.stringify(plan),
    pick: 0,
    grit: maxGrit,
    max_grit: maxGrit,
    successes: 0,
    total_xp: 0,
    total_copper: 0,
    levels_gained: 0,
    log: "",
    finished_at: 0,
    outcome: "",
  });
  const intro = `📜 @${display} begins "${quest.title}": ${fill(quest.hook, quest, display)} ${hearts(maxGrit, maxGrit)}`;
  const next = nextUpText(c, plan, 0, display, CHAPTER_MS);
  await sendChatMessages(`${intro} ${next}`, broadcasterId, {
    ai: false,
    summary: `${intro} ${CHAPTERS} chapters, one every ~${waitText(CHAPTER_MS)} — !adventure status for your choices.`,
  });
  return true;
}

// ── Shop and inventory ──

async function showShop(display: string, broadcasterId: string) {
  const { items, restockInMs } = shopStock(broadcasterId);
  const list = items.map((i, n) => `${n + 1}. ${itemText(i)} ${formatCoins(PRICE[i.rarity])}`).join(" · ");
  const coinOff = !(await isPointsEnabled(broadcasterId)) ? " (Coin is off in this channel, so nothing can be bought.)" : "";
  await sendChatMessages(
    `@${display} 🛒 Adventure shop, restocks in ${waitText(restockInMs)}: ${list} — !adventure buy <#>. Gear only counts on adventures, and the best in each slot is worn automatically.${coinOff}`,
    broadcasterId,
    { ai: false, summary: `@${display} 🛒 Adventure shop: ${items.length} wares, restocks in ${waitText(restockInMs)} — !adventure buy <#>.` },
  );
}

async function buyItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  if (!(await isPointsEnabled(broadcasterId))) {
    await say("the adventure shop takes coin, and coin is off in this channel.");
    return;
  }
  const { items } = shopStock(broadcasterId);
  const item = findItem(items, query, (i) => i.name);
  if (!item) {
    await say(query ? `the shop has nothing called "${query}" — !adventure shop shows what's for sale.` : "buy what? !adventure buy <#> — see !adventure shop.");
    return;
  }
  const pack = await getPack(broadcasterId, user);
  if (pack.length >= PACK_SIZE) {
    await say(`your pack is full (${PACK_SIZE} items) — !adventure sell <#> something first.`);
    return;
  }
  const price = PRICE[item.rarity];
  if (!(await trySpend(broadcasterId, user, price))) {
    const have = (await getBalance(broadcasterId, user))?.balance ?? 0;
    await say(`${item.name} costs ${formatCoins(price)} — you have ${formatCoins(have)}.`);
    return;
  }
  await addToPack(broadcasterId, user, item.id);
  const worn = await autoEquip(broadcasterId, user);
  const left = (await getBalance(broadcasterId, user))?.balance ?? 0;
  const on = worn.includes(item) ? "equipped!" : `into the pack (your ${SLOT_ICON[item.slot]} is better).`;
  await say(`🛒 bought ${itemText(item)} for ${formatCoins(price)} — ${on} (${formatCoins(left)} left)`);
}

async function sellItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  if (!(await isPointsEnabled(broadcasterId))) {
    await say("nobody's buying — coin is off in this channel.");
    return;
  }
  // Selling turns gear into fresh coin, so it's closed while offline like every other way to earn.
  if (!(await canEarnGold(broadcasterId))) {
    await say("nobody's buying while the stream is offline — come back when it's live.");
    return;
  }
  const order = inventoryOrder(await getPack(broadcasterId, user));
  const c = pickCarried(order, query);
  if (!c) {
    await say(query ? `you aren't carrying "${query}" — !adventure inv shows your gear.` : "sell what? !adventure sell <#> — see !adventure inv.");
    return;
  }
  if (!(await removeFromPack(broadcasterId, user, c.key))) return;
  const paid = sellPrice(c.item);
  await adjustBalance(broadcasterId, user, display, paid);
  const worn = await autoEquip(broadcasterId, user);
  await say(`sold ${c.item.name} for ${formatCoins(paid)}.${worn.length ? ` Now wearing ${worn.map((i) => i.name).join(", ")}.` : ""}`);
}

/** !adventure drop <#|name> (and !drop): leaves an item behind, no coin. */
export async function dropItem(query: string, user: string, display: string, broadcasterId: string) {
  const say = (text: string) => sendChatMessages(`@${display} ${text}`, broadcasterId, { ai: false });
  const order = inventoryOrder(await getPack(broadcasterId, user));
  const c = pickCarried(order, query);
  if (!c) {
    await say(query ? `you aren't carrying "${query}" — !adventure inv shows your gear.` : "drop what? !adventure drop <#> — see !adventure inv.");
    return;
  }
  if (!(await removeFromPack(broadcasterId, user, c.key))) return;
  const worn = await autoEquip(broadcasterId, user);
  await say(`the ${c.item.name} is left behind on the road.${worn.length ? ` Now wearing ${worn.map((i) => i.name).join(", ")}.` : ""}`);
}

export { buyItem as buyAdventureItem, sellItem as sellAdventureItem };

async function showInventory(user: string, display: string, broadcasterId: string) {
  await autoEquip(broadcasterId, user);
  const order = inventoryOrder(await getPack(broadcasterId, user));
  const sheet = (await getCharacter(user, broadcasterId))?.items?.length ?? 0;
  const sheetNote = sheet ? ` Plus ${plural(sheet, "piece")} of gear on your sheet (!gear).` : "";
  if (!order.length) {
    await sendChatMessages(`@${display} 🎒 your pack is empty. Adventures turn up gear, or browse !adventure shop.${sheetNote}`, broadcasterId, { ai: false });
    return;
  }
  const worn = order.filter((c) => c.equipped);
  const wornText = SLOTS.map((slot) => {
    const n = order.findIndex((c) => c.equipped && c.item.slot === slot);
    return n < 0 ? `${SLOT_ICON[slot]} —` : `${SLOT_ICON[slot]} ${n + 1}. ${order[n].item.name} (${bonusText(order[n].item)})`;
  }).join(" · ");
  const packed = order.slice(worn.length).map((c, i) => `${worn.length + i + 1}. ${c.item.name} (${bonusText(c.item)})`).join(" · ");
  const hearts = kitHearts(worn.map((c) => c.item));
  await sendChatMessages(
    `@${display} 🎒 Worn: ${wornText}${hearts ? ` (+${hearts}❤️ per adventure)` : ""} | Pack ${order.length}/${PACK_SIZE}: ${packed || "nothing else"} — !adventure sell <#>.${sheetNote}`,
    broadcasterId,
    { ai: false, summary: `@${display} 🎒 ${order.length}/${PACK_SIZE} items, wearing ${worn.map((c) => c.item.name).join(", ")}.` },
  );
}

// ── On the character sheet (!char, the character page) ──

export interface AdventureSheet {
  /** Worn gear, e.g. "🟢 Chain Shirt (+2 CON)". */
  worn: string[];
  /** Carried but not worn. */
  pack: string[];
  record: AdventureRecord | null;
  /** The adventure under way: 'chapter 2/5 of "The Drowned Bell"'. */
  current: string | null;
}

export async function adventureSheet(broadcasterId: string, username: string): Promise<AdventureSheet> {
  const [order, record, session] = await Promise.all([
    getPack(broadcasterId, username).then(inventoryOrder).catch(() => [] as Carried[]),
    getAdventureRecord(broadcasterId, username).catch(() => null),
    getAdventure(broadcasterId, username).catch(() => null),
  ]);
  const running = session && session.finished_at === 0 ? session : null;
  const current = running ? `chapter ${Math.min(running.chapter + 1, CHAPTERS)}/${CHAPTERS} of "${QUESTS[parsePlan(running.plan).quest].title}"` : null;
  return {
    worn: order.filter((c) => c.equipped).map((c) => itemText(c.item)),
    pack: order.filter((c) => !c.equipped).map((c) => itemText(c.item)),
    record,
    current,
  };
}

/** The adventure part of !char: " | 📜 on chapter 2/5 of "…" · 3 quests (2 won) | ⚔️ Chain Shirt, Flametongue". */
export function adventureCharNote(a: AdventureSheet): string {
  const parts: string[] = [];
  const r = a.record;
  const tally = r?.quests ? `${plural(r.quests, "quest")} (${r.won} won)` : "";
  if (a.current || tally) parts.push(`📜 ${[a.current ? `on ${a.current}` : "", tally].filter(Boolean).join(" · ")}`);
  if (a.worn.length) parts.push(`⚔️ ${a.worn.map((w) => w.replace(/^\S+ /, "").replace(/ \(.*\)$/, "")).join(", ")}`);
  return parts.length ? ` | ${parts.join(" | ")}` : "";
}
