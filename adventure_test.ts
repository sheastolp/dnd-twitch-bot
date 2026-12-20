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
const { ensureTables } = await import("./db_schema.ts");
const { saveCharacter, getCharacter } = await import("./db.ts");
const { generateCharacter } = await import("./characters.ts");
const { sqlite } = await import("./sqlite.ts");
const db = await import("./adventure_db.ts");
await ensureTables();
await db.ensureAdventureTables();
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
          const line = A.chapterLine(r, scene, QUESTS[q], name, index + 1) + " +200 XP, 🪙 +2 sp 5 cp.";
          // A scene: this chapter, hearts, then the next scene's choices (every scene can follow every other).
          // The finale: this chapter, then how the quest ended.
          const tails = index < A.CHAPTERS - 1
            ? SCENES.map((_, n) => `❤️❤️🖤 🎉 Leveled up to 12! ${A.nextUpText(c, { ...plan, scenes: [s, n, n, n] }, 1, name, 180_000)}`)
            : [
              r.success
                ? `🏆 "${QUESTS[q].title}" complete! 5/5 checks passed, +1200 XP, 🪙 +12 gp 5 sp 5 cp. 🎉 Leveled up to 12!`
                : `🏳️ "${QUESTS[q].title}" ends in retreat: 4/5 checks passed, +1200 XP, 🪙 +12 gp 5 sp 5 cp. 🎉 Leveled up to 12!`,
            ];
          const text = tails.map((t) => `📜 @${name} ${line} ${t}`).sort((a, b) => b.length - a.length)[0];
          if (text.length > longest) [longest, worst] = [text.length, text];
        }
      }
      const intro = `📜 @${name} begins "${QUESTS[q].title}": ${A.fill(QUESTS[q].hook, QUESTS[q], name)} ❤️❤️❤️ ${A.nextUpText(c, plan, 0, name, 180_000)}`;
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
    plan: JSON.stringify(plan), pick: 0, grit: A.START_GRIT, successes: 0, total_xp: 0, total_copper: 0,
    levels_gained: 0, log: "", finished_at: 0, outcome: "",
  });
  const s0 = (await db.getAdventure(CH, "mira"))!;
  const r1 = (await A.settleAdventure(s0, { now, rng: seq(d20(15)) }))!;
  assertMatch(r1.text, /^📜 @Mira The Rope Bridge \(1\/5\): Mira .* ✔ .*\+\d+ XP/);
  assertMatch(r1.text, /Next \(2\/5\): An iron door/);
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
    plan: JSON.stringify({ quest: 2, scenes: [0, 1, 2, 3], finale: 1 }), pick: 0, grit: A.START_GRIT, successes: 0,
    total_xp: 0, total_copper: 0, levels_gained: 0, log: "", finished_at: 0, outcome: "",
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
