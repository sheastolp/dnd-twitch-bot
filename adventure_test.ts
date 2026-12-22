// Tests for !adventure (adventure.ts): plans, checks, message lengths and a
// whole quest resolved chapter by chapter.
// deno test -A adventure_test.ts

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";

const dir = Deno.makeTempDirSync();
Deno.env.set("DB_PATH", `${dir.replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");

const A = await import("./adventure.ts");
const { FINALES, QUESTS, SCENES } = await import("./adventure_data.ts");
const I = await import("./adventure_items.ts");
const { ensureTables } = await import("./db_schema.ts");
const { saveCharacter, getCharacter } = await import("./db.ts");
const { generateCharacter } = await import("./characters.ts");
const { sqlite } = await import("./sqlite.ts");
const db = await import("./adventure_db.ts");
await ensureTables();
await db.ensureAdventureTables();
await (await import("./channel_options.ts")).ensureChannelOptionTables();
await (await import("./points_db.ts")).ensurePointsTables();

const seq = (...xs: number[]) => { let i = 0; return () => xs[i++ % xs.length]; };
/** rng value that rolls exactly `n` on a d20. */
const d20 = (n: number) => (n - 1) / 20 + 0.001;

const hero = (scores: Partial<Record<string, number>> = {}, level = 1) => ({
  ...generateCharacter("mira"),
  cls: "Rogue",
  level,
  proficiency: Math.floor((level - 1) / 4) + 2,
  scores: { STR: 8, DEX: 16, CON: 12, INT: 10, WIS: 10, CHA: 14, ...scores } as any,
});

Deno.test("a plan has distinct scenes and a finale", () => {
  for (let i = 0; i < 200; i++) {
    const p = A.makePlan();
    assertEquals(p.scenes.length, A.CHAPTERS - 1);
    assertEquals(new Set(p.scenes).size, p.scenes.length);
    assert(p.quest < QUESTS.length && p.finale < FINALES.length);
    assertEquals(A.parsePlan(JSON.stringify(p)), p);
  }
});

Deno.test("the hero plays to its best stat unless told otherwise", () => {
  const bridge = SCENES.find((s) => s.title === "The Rope Bridge")!; // DEX vs STR
  const c = hero();
  assertEquals(A.autoPick(c, bridge), 0);
  assertEquals(A.rollChapter(c, bridge, 0, false, seq(d20(10))).ability, "DEX");
  assertEquals(A.rollChapter(c, bridge, 2, false, seq(d20(10))).ability, "STR");
  assertEquals(A.autoPick(hero({ STR: 18, DEX: 8 }), bridge), 1);
});

Deno.test("checks: d20 + modifier + proficiency vs a level-paced DC; nat 20 and nat 1", () => {
  const bridge = SCENES.find((s) => s.title === "The Rope Bridge")!;
  const c = hero(); // DEX 16 = +3, prof +2
  const r = A.rollChapter(c, bridge, 1, false, seq(d20(7)));
  assertEquals([r.roll, r.bonus, r.total, r.dc, r.success], [7, 5, 12, 12, true]);
  assertEquals(A.rollChapter(c, bridge, 1, false, seq(d20(6))).success, false);
  assertEquals(A.rollChapter(c, bridge, 1, true, seq(d20(8))).dc, 14);
  assertEquals(A.checkDc(5, false), 13);
  const weak = hero({ DEX: 1 }, 1);
  assert(A.rollChapter(weak, bridge, 1, true, seq(d20(20))).success, "nat 20 always succeeds");
  assert(!A.rollChapter(hero({ DEX: 30 }), bridge, 1, false, seq(d20(1))).success, "nat 1 always fails");
  // "ATK" checks use the hero's attack stat: a wizard's INT.
  assertEquals(A.realAbility({ ...hero({ INT: 18 }), cls: "Wizard" }, "ATK"), "INT");
});

Deno.test("rewards scale with level, more for the finale", () => {
  assertEquals(A.rewardCr(1, false), "1/4");
  assertEquals(A.rewardCr(1, true), "1");
  assertEquals(A.rewardCr(6, false), "2");
  assertEquals(A.rewardCr(20, true), "8");
});

Deno.test("every update and start message fits in one chat message", () => {
  const name = "abcdefghijklmnopqrstuvwxy"; // 25 chars, Twitch's longest
  const c = hero();
  let longest = 0;
  let worst = "";
  for (let q = 0; q < QUESTS.length; q++) {
    for (let s = 0; s < SCENES.length + FINALES.length; s++) {
      const plan = { quest: q, scenes: [s % SCENES.length, 0, 1, 2], finale: s % FINALES.length };
      const index = s < SCENES.length ? 0 : A.CHAPTERS - 1;
      const scene = A.sceneAt(plan, index);
      for (const opt of [1, 2]) {
        for (const roll of [20, 1]) {
          const r = A.rollChapter(c, scene, opt, false, seq(d20(roll)));
          const longestItem = [...I.ITEMS].sort((a, b) => b.name.length - a.name.length)[0];
          // Only a passed check pays and finds loot.
          const dropNote = ` 🎁 🟠 ${longestItem.name} equipped! Dropped ${longestItem.name}.`;
          const line = A.chapterLine(r, scene, QUESTS[q], name, index + 1) + (r.success ? " +200 XP, 🪙 +2 sp 5 cp." + dropNote : "");
          // A scene: this chapter, hearts, then the next scene's choices (every scene can follow every other).
          // The finale: this chapter, then how the quest ended.
          const tails = index < A.CHAPTERS - 1
            ? SCENES.map((_, n) => {
              // settleAdventure drops the next scene's description when the full update won't fit.
              const full = `❤️❤️🖤 🎉 Leveled up to 12! ${A.nextUpText(c, { ...plan, scenes: [s, n, n, n] }, 1, name, 180_000)}`;
              const brief = `❤️❤️🖤 🎉 Leveled up to 12! ${A.nextUpText(c, { ...plan, scenes: [s, n, n, n] }, 1, name, 180_000, true)}`;
              return `📜 @${name} ${line} ${full}`.length > A.CHAT_MAX ? brief : full;
            })
            : [
              r.success
                ? `🏆 "${QUESTS[q].title}" complete! 5/5 checks passed, +1200 XP, 🪙 +12 gp 5 sp 5 cp. 🎉 Leveled up to 12! ⏳ 10m rest.`
                : `🏳️ "${QUESTS[q].title}" ends in retreat: 4/5 checks passed, +1200 XP, 🪙 +12 gp 5 sp 5 cp. 🎉 Leveled up to 12! ⏳ 10m rest.`,
            ];
          const text = tails.map((t) => `📜 @${name} ${line} ${t}`).sort((a, b) => b.length - a.length)[0];
          if (text.length > longest) [longest, worst] = [text.length, text];
        }
      }
      const head = `📜 @${name} begins "${QUESTS[q].title}": ${A.fill(QUESTS[q].hook, QUESTS[q], name)} ❤️❤️❤️`;
      let intro = `${head} ${A.nextUpText(c, plan, 0, name, 180_000)}`;
      if (intro.length > A.CHAT_MAX) intro = `${head} ${A.nextUpText(c, plan, 0, name, 180_000, true)}`;
      if (intro.length > longest) [longest, worst] = [intro.length, intro];
    }
  }
  assert(longest <= 500, `${longest} chars: ${worst}`);
});

Deno.test("a quest resolves chapter by chapter and pays as it goes", async () => {
  const CH = "7001";
  await sqlite.execute("INSERT INTO broadcasters (broadcaster_id, login, display_name, connected, is_live) VALUES (?,?,?,1,1)", [CH, "chan", "Chan"]);
  await saveCharacter({ ...hero({ DEX: 20, STR: 20, CON: 20, INT: 20, WIS: 20, CHA: 20 }), username: "mira" } as any, CH);
  const now = Date.now();
  const plan = { quest: 0, scenes: [0, 1, 2, 3], finale: 0 };
  await db.createAdventure({
    broadcaster_id: CH, username: "mira", display_name: "Mira", started_at: now, next_at: now - 1, chapter: 0,
    plan: JSON.stringify(plan), pick: 0, grit: A.START_GRIT, max_grit: A.START_GRIT, successes: 0, total_xp: 0, total_copper: 0,
    levels_gained: 0, log: "", finished_at: 0, outcome: "", hunt: 0,
  });
  const s0 = (await db.getAdventure(CH, "mira"))!;
  const r1 = (await A.settleAdventure(s0, { now, rng: seq(d20(15)) }))!;
  assertMatch(r1.text, /^❤️❤️❤️ · 📜 @Mira The Rope Bridge \(1\/5\): Mira .* ✔ .*\+\d+ XP/);
  assertMatch(r1.text, /Next \(2\/5\) in ~3m: An iron door/);
  assert(!r1.done);
  // Not due yet: nothing happens, and the claim can't be taken twice.
  assertEquals(await A.settleAdventure(s0, { now, rng: seq(d20(15)) }), null);
  const s1 = (await db.getAdventure(CH, "mira"))!;
  assertEquals([s1.chapter, s1.successes, s1.grit], [1, 1, 3]);
  assert((await getCharacter("mira", CH))!.xp > 0);

  // A long pause (stream offline): the rest catch up in one update; a nat 1 costs two hearts.
  await db.setAdventurePick(CH, "mira", 2);
  const r2 = (await A.settleAdventure(s1, { now: now + 60 * 60_000, rng: seq(d20(1), d20(15), d20(15), d20(15)) }))!;
  assertMatch(r2.text, /💥 nat 1!/);
  assertMatch(r2.text, /🏆 "The Drowned Bell" complete! 4\/5 checks passed/);
  assert(r2.done);
  const done = (await db.getAdventure(CH, "mira"))!;
  assertEquals([done.chapter, done.grit, done.outcome], [5, 1, "won"]);
  assert(done.finished_at > 0);
  assertEquals(await db.countRunningAdventures(CH), 0);
});

Deno.test("out of hearts ends the adventure early; stop keeps what was earned", async () => {
  const CH = "7002";
  await sqlite.execute("INSERT INTO broadcasters (broadcaster_id, login, display_name, connected, is_live) VALUES (?,?,?,1,1)", [CH, "chan2", "Chan2"]);
  await saveCharacter({ ...hero({ DEX: 1, STR: 1, CON: 1, INT: 1, WIS: 1, CHA: 1 }), username: "bob" } as any, CH);
  const now = Date.now();
  const base = {
    broadcaster_id: CH, username: "bob", display_name: "Bob", started_at: now, next_at: now - 1, chapter: 0,
    plan: JSON.stringify({ quest: 2, scenes: [0, 1, 2, 3], finale: 1 }), pick: 0, grit: A.START_GRIT, max_grit: A.START_GRIT, successes: 0,
    total_xp: 0, total_copper: 0, levels_gained: 0, log: "", finished_at: 0, outcome: "", hunt: 0,
  };
  await db.createAdventure(base);
  const r = (await A.settleAdventure(base, { now: now + 60 * 60_000, rng: seq(d20(2)) }))!;
  assertMatch(r.text, /💀 Out of hearts, Bob limps home\. "The Goblin King's Teeth" ends at chapter 3\/5/);
  assertEquals((await db.getAdventure(CH, "bob"))!.outcome, "fallen");

  await db.createAdventure({ ...base, next_at: now + 60_000 });
  const stop = (await A.settleAdventure((await db.getAdventure(CH, "bob"))!, { now, forceEnd: true }))!;
  assertMatch(stop.text, /🏠 Bob heads home/);
  assertEquals((await db.getAdventure(CH, "bob"))!.outcome, "stopped");
});

Deno.test("gear: the best item in each slot is worn; a full pack sheds its worst", () => {
  const c = (key: number, id: string, equipped = false) => ({ key, item: I.itemById(id)!, equipped });
  const pack = [c(1, "rusty_sword"), c(2, "dwarf_hammer"), c(3, "padded_jerkin"), c(4, "candle_stub"), c(5, "fortune_amulet")];
  assertEquals([...I.bestKit(pack)].sort(), [2, 3, 5]);
  // Room left: nothing drops.
  assertEquals(I.packOverflow(pack, c(99, "oak_cudgel")), null);
  const full = [...pack, c(6, "sage_sprig"), c(7, "rope_gloves"), c(8, "lucky_coin")];
  // A great new item pushes out the worst unworn one (the newest of the equally worst).
  assertEquals(I.packOverflow(full, c(99, "flametongue"))!.key, 8);
  // A worse-than-everything new item is left behind itself.
  const strong = full.map((x, i) => i >= 3 ? c(x.key, "owl_charm") : x);
  assertEquals(I.packOverflow(strong, c(99, "oak_cudgel"))!.key, 99);
});

Deno.test("gear: bonuses add to the matching checks, and the hero picks with them", () => {
  const bridge = SCENES.find((s) => s.title === "The Rope Bridge")!; // DEX vs STR
  const c = hero(); // DEX +3, STR -1
  const belt = I.itemById("ogre_belt")!; // +2 STR
  const amulet = I.itemById("fortune_amulet")!; // +1 all
  assertEquals(A.checkBonus(c, "STR", [belt, amulet]), -1 + 2 + 2 + 1);
  // ATK gear counts on attacks, and so does gear for the stat the hero attacks with.
  const bow = I.itemById("elven_bow")!; // +1 ATK +1 DEX; a rogue attacks with DEX
  assertEquals(A.checkBonus(c, "ATK", [bow]) - A.checkBonus(c, "ATK"), 2);
  assertEquals(A.autoPick(c, bridge), 0);
  const huge = { ...belt, bonus: { STR: 6 } };
  assertEquals(A.autoPick(c, bridge, [huge]), 1);
  assertEquals(I.kitHearts([I.itemById("troll_cloak")!, I.itemById("phoenix_feather")!]), 2);
});

Deno.test("shop: same wares for everyone until it restocks, one per slot at least", () => {
  const t = 1_800_000_000_000;
  const a = I.shopStock("123", t);
  assertEquals(a.items.length, I.SHOP_SLOTS);
  assertEquals(new Set(a.items).size, I.SHOP_SLOTS);
  assertEquals(I.shopStock("123", t + 1000).items, a.items);
  for (const slot of I.SLOTS) assert(a.items.some((i) => i.slot === slot));
  assert(a.items.every((i) => i.rarity !== "legendary"));
  assert(a.restockInMs > 0 && a.restockInMs <= I.SHOP_REFRESH_MS);
  assertEquals(I.findItem(a.items, "1", (i) => i.name), a.items[0]);
  assertEquals(I.findItem(a.items, a.items[2].name.slice(0, 5).toUpperCase(), (i) => i.name), a.items[2]);
});

Deno.test("drops: a nat 20 always finds something rarer; a failed check finds nothing", () => {
  assertEquals(I.chapterDrop(false, true, seq(0)), null);
  for (let i = 0; i < 50; i++) assert(I.chapterDrop(true, true)!.rarity !== "common");
  assertEquals(I.chapterDrop(true, false, seq(0.9)), null);
});

Deno.test("found gear is picked up and worn automatically", async () => {
  const CH = "7003";
  await A.takeItem(CH, "zed", I.itemById("rusty_sword")!);
  const note = await A.takeItem(CH, "zed", I.itemById("dwarf_hammer")!);
  assertMatch(note, /Dwarven Warhammer equipped!/);
  const worse = await A.takeItem(CH, "zed", I.itemById("oak_cudgel")!);
  assertMatch(worse, /packed/);
  const pack = await db.getPack(CH, "zed");
  assertEquals(A.equippedOf(pack).map((i) => i.id), ["dwarf_hammer"]);
  // Fill the pack, then a junk find is left behind and a good one replaces the worst.
  for (let i = 0; i < 5; i++) await A.takeItem(CH, "zed", I.itemById("candle_stub")!);
  assertEquals((await db.getPack(CH, "zed")).length, I.PACK_SIZE);
  assertMatch(await A.takeItem(CH, "zed", I.itemById("rusty_sword")!), /left behind/);
  assertMatch(await A.takeItem(CH, "zed", I.itemById("mithral_shirt")!), /Mithral Shirt equipped! Dropped (Rusty Shortsword|Oak Cudgel|Candle Stub)/);
  assertEquals((await db.getPack(CH, "zed")).length, I.PACK_SIZE);
  // Inventory order: worn first (weapon, armor, trinket), then the rest.
  const order = A.inventoryOrder(await db.getPack(CH, "zed"));
  assertEquals(order.slice(0, 3).map((c) => c.item.id), ["dwarf_hammer", "mithral_shirt", "candle_stub"]);
});

Deno.test("worn gear counts everywhere, but is never saved onto the sheet", async () => {
  const CH = "7004";
  await sqlite.execute("INSERT INTO broadcasters (broadcaster_id, login, display_name, connected, is_live) VALUES (?,?,?,1,1)", [CH, "chan4", "Chan4"]);
  const base = { ...hero({ STR: 10, DEX: 16, CON: 12 }), username: "ivy", hpMax: 9, hpCurrent: 9, xp: 0 };
  await saveCharacter(base as any, CH);
  await A.takeItem(CH, "ivy", I.itemById("chain_shirt")!); // +2 CON → +4 CON score
  await A.takeItem(CH, "ivy", I.itemById("elven_bow")!); // +1 ATK +1 DEX → a rogue attacks with DEX: +4 DEX
  const c = (await getCharacter("ivy", CH))!;
  assertEquals([c.scores.CON, c.scores.DEX, c.scores.STR], [16, 20, 10]);
  assertEquals(c.gearBoost, { DEX: 4, CON: 4 });
  assertEquals(c.adventureGear!.length, 2);
  // Saving (as every XP award does) keeps the sheet's own scores.
  await saveCharacter(c, CH);
  const raw = (await sqlite.execute("SELECT dex, con FROM characters WHERE broadcaster_id = ? AND username = 'ivy'", [CH])).rows[0] as any;
  assertEquals([Number(raw.dex), Number(raw.con)], [16, 12]);
  // Level-up HP uses the sheet's CON, not the gear's.
  const { adjustLevel } = await import("./characters.ts");
  const up = await adjustLevel("ivy", 1, CH);
  assert(!("error" in up));
  const plain = { ...base, username: "plain" };
  await saveCharacter(plain as any, CH);
  const upPlain = await adjustLevel("plain", 1, CH);
  assertEquals((up as any).c.hpMax, (upPlain as any).c.hpMax);
  // Adventure checks add gear once, not twice.
  const kit = A.equippedOf(await db.getPack(CH, "ivy"));
  const { withoutGear } = await import("./gear_boost.ts");
  assertEquals(A.checkBonus(withoutGear(c), "CON", kit), 1 + 2 + 2);
  // Taking the gear off takes the bonus away.
  for (const x of await db.getPack(CH, "ivy")) await db.removeFromPack(CH, "ivy", x.key);
  assertEquals((await getCharacter("ivy", CH))!.scores.CON, 12);
});

Deno.test("peddler gear still caps the sheet's own scores while adventure gear is worn", async () => {
  const CH = "7005";
  await saveCharacter({ ...hero({ STR: 19 }), username: "max" } as any, CH);
  await A.takeItem(CH, "max", I.itemById("ogre_belt")!); // +4 STR on top
  const c = (await getCharacter("max", CH))!;
  assertEquals(c.scores.STR, 23);
  const { applyGear } = await import("./gear.ts");
  applyGear(c, { name: "Belt", desc: "belt", price: "1 gp", effect: { scores: { STR: 1 } } });
  assertEquals(c.scores.STR, 24); // base 19 → 20, plus the belt's 4
  await saveCharacter(c, CH);
  const raw = (await sqlite.execute("SELECT str FROM characters WHERE broadcaster_id = ? AND username = 'max'", [CH])).rows[0] as any;
  assertEquals(Number(raw.str), 20);
});

Deno.test("the sheet and the hall show adventures", async () => {
  const CH = "7001"; // mira finished "The Drowned Bell" above
  const sheet = await A.adventureSheet(CH, "mira");
  assertEquals(sheet.record?.quests, 1);
  assertEquals(sheet.record?.won, 1);
  assertEquals(sheet.current, null);
  assertMatch(A.adventureCharNote(sheet), /📜 1 quest \(1 won\)/);
  const { renderCharacterPage } = await import("./pages.ts");
  const html = renderCharacterPage((await getCharacter("mira", CH))!, [], sheet);
  assertMatch(html, /<h2>Adventures<\/h2>/);
  const { getRecentBattles } = await import("./battle_log.ts");
  const recent = await getRecentBattles(CH, 5, 60 * 60_000);
  assert(recent.some((b) => b.kind === "adventure" && b.outcome === "win" && /Drowned Bell/.test(b.note ?? "")));

  // An adventure under way shows as "adventuring", ahead of an autohunt.
  const { channelClocks, doingFor } = await import("./hall_time.ts");
  const now = Date.now();
  await db.createAdventure({
    broadcaster_id: CH, username: "mira", display_name: "Mira", started_at: now, next_at: now + 60_000, chapter: 1,
    plan: JSON.stringify({ quest: 3, scenes: [0, 1, 2, 3], finale: 0 }), pick: 0, grit: 3, max_grit: 3, successes: 1,
    total_xp: 0, total_copper: 0, levels_gained: 0, log: "", finished_at: 0, outcome: "", hunt: 0,
  });
  const d = doingFor((await channelClocks(CH, now))("mira", 1), now);
  assertEquals(d.kind, "adventuring");
  assertMatch(d.text, /"Whispers in the Orchard".*chapter 2 of 5/);
  assertMatch(A.adventureCharNote(await A.adventureSheet(CH, "mira")), /on chapter 2\/5 of "Whispers in the Orchard"/);
});

Deno.test("selling or dropping by name prefers the copy you aren't wearing", () => {
  const c = (key: number, id: string, equipped: boolean) => ({ key, item: I.itemById(id)!, equipped });
  const order = [c(1, "dwarf_hammer", true), c(2, "dwarf_hammer", false)];
  assertEquals(A.pickCarried(order, "warhammer")!.key, 2);
  assertEquals(A.pickCarried(order, "1")!.key, 1);
});

Deno.test("gear: what the player chose stays on, or off, until they say otherwise", async () => {
  const CH = "pick1";
  for (const id of ["rusty_sword", "dwarf_hammer", "padded_jerkin"]) await db.addToPack(CH, "ned", id);
  await A.autoEquip(CH, "ned");
  const worn = async () => A.equippedOf(await db.getPack(CH, "ned")).map((i) => i.id).sort();
  assertEquals(await worn(), ["dwarf_hammer", "padded_jerkin"]);
  await A.handleAdventureCommand("!adventure wear rusty", "ned", "Ned", CH);
  assertEquals(await worn(), ["padded_jerkin", "rusty_sword"]);
  await A.handleAdventureCommand("!adventure remove padded", "ned", "Ned", CH);
  assertEquals(await worn(), ["rusty_sword"]);
  await A.takeItem(CH, "ned", I.itemById("flametongue")!);
  await A.handleAdventureCommand("!adventure inv", "ned", "Ned", CH);
  assertEquals(await worn(), ["rusty_sword"]);
  assertEquals((await db.getPack(CH, "ned")).length, 4, "taking off keeps the item");
  // Selling the chosen item goes back to the best one in that slot.
  await A.handleAdventureCommand("!adventure drop rusty", "ned", "Ned", CH);
  assertEquals(await worn(), ["flametongue"]);
  await A.handleAdventureCommand("!adventure wear best", "ned", "Ned", CH);
  assertEquals(await worn(), ["flametongue", "padded_jerkin"]);
});

Deno.test("gear: a full pack never leaves behind what the player chose to wear", () => {
  const c = (key: number, id: string) => ({ key, item: I.itemById(id)!, equipped: false });
  const full = [c(1, "rusty_sword"), ...[2, 3, 4, 5, 6, 7, 8].map((k) => c(k, "dwarf_hammer"))];
  assertEquals(I.packOverflow(full, c(99, "flametongue"))!.key, 1);
  assertEquals(I.packOverflow(full, c(99, "flametongue"), { weapon: 1 })!.key, 8);
});
