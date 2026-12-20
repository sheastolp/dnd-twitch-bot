// Remaining health opens every reply that reports it (utils.ts healthFirst).
// deno test -A health_first_test.ts

import { assertEquals, assertMatch } from "jsr:@std/assert@1";

Deno.env.set("DB_PATH", `${Deno.makeTempDirSync().replaceAll("\\", "/")}/test.sqlite`);
Deno.env.set("ORRERY", "off");
Deno.env.set("ORRERY_NO_TIMER", "1");

const { healthFirst, leadingHealth, mentionAfterHealth, statHealth } = await import("./utils.ts");
const { fightSummary, replySummary } = await import("./whisper.ts");
const { monsterDuelText } = await import("./combat_monster.ts");

Deno.test("health goes first, ahead of the @mention", () => {
  assertEquals(healthFirst("❤️ HP 12/20", "@Mira the goblin falls."), "❤️ HP 12/20 · @Mira the goblin falls.");
  assertEquals(healthFirst("", "no health here"), "no health here");
  assertEquals(mentionAfterHealth("❤️ HP 12/20 · the goblin falls.", "Mira"), "❤️ HP 12/20 · @Mira the goblin falls.");
  assertEquals(mentionAfterHealth("the goblin falls.", "Mira"), "@Mira the goblin falls.");
  assertEquals(leadingHealth("❤️❤️🖤 · 📜 @Mira …"), "❤️❤️🖤");
  assertEquals(statHealth({ hpCurrent: 7, hpMax: 9 }), "❤️ HP 7/9");
});

Deno.test("fight summaries and cut-down replies keep health first", () => {
  const s = fightSummary({ fighter: "Mira", enemy: "Goblin", outcome: "Mira wins!", hp: "Mira 12/20, Goblin 0/7" });
  assertEquals(s, "❤️ HP left: Mira 12/20, Goblin 0/7 · ⚔️ Mira vs Goblin — Mira wins! 🪙 Loot: none.");
  assertMatch(mentionAfterHealth(s, "Mira"), /^❤️ HP left: .* · @Mira ⚔️ Mira vs Goblin/);
  assertMatch(replySummary("Mira", "❤️ HP 3/20 · @Mira a long story."), /^❤️ HP 3\/20 · @Mira a long story\.$/);
});

Deno.test("a classic monster duel's status opens with both sides' health", async () => {
  const t = await monsterDuelText({ player: "mira", player_hp: 14, monster_name: "Goblin", monster_cr: "1/4", monster_hp: 3, monster_hp_max: 7, monster_ac: 15, current_turn: "player" }, "Mira hits!");
  assertEquals(t, "❤️ you 14 HP, Goblin 3/7 HP · Mira hits! mira vs Goblin (CR 1/4), AC 15; turn: player.");
});
