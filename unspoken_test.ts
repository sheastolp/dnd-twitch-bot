// Tests for unspoken.ts: the lore source's and its world's names never reach
// chat, whether they come from the lore, a prompt or the AI.

import { assert, assertEquals } from "jsr:@std/assert@1";
Deno.env.set("ORRERY_NO_TIMER", "1");
const { withoutLoreNames } = await import("./unspoken.ts");
const { cleanChatReply } = await import("./ai_reply.ts");
const o = await import("./orrery.ts");

const NAMES = /verrowen|orrery/i;

Deno.test("withoutLoreNames says the realm instead", () => {
  assertEquals(withoutLoreNames("Verrowen. Common folk just say the world."), "The realm. Common folk just say the world.");
  assertEquals(withoutLoreNames("The best soup in Verrowen!"), "The best soup in the realm!");
  assertEquals(withoutLoreNames("I know Verrowen's roads."), "I know the realm's roads.");
  assertEquals(withoutLoreNames("Born in the world of the Grand Orrery, da."), "Born in the realm, da.");
  assertEquals(withoutLoreNames("It is a Verrowen boar."), "It is a boar.");
  assertEquals(withoutLoreNames("VERROWEN? Never heard."), "The realm? Never heard.");
  assertEquals(withoutLoreNames("An orrery shows the planets."), "An orrery shows the planets.");
});

Deno.test("an AI reply never says the names", () => {
  assertEquals(cleanChatReply("Grimsby: Welcome to Verrowen, friend.", ["Grimsby"], 200), "Welcome to the realm, friend.");
});

Deno.test("the lore keeps its substance in prompts and fight lines, without the names", () => {
  o.setOrreryEntitiesForTest([
    { id: "verrowen", type: "world", name: "Verrowen", status: "decided" },
    { id: "lore-world", type: "lore", name: "WORLD", text: "Verrowen. Common folk just say the world.", order: 1, status: "decided" },
    { id: "lore-tone", type: "lore", name: "TONE", text: "Dry and wry.", order: 2, status: "decided" },
    { id: "the-scribe", type: "person", name: "The Scribe", role: "Keeper of Verrowen's ledgers", line: "Sour, unimpressed.", world: "verrowen", status: "decided" },
    { id: "arena", type: "place", name: "The arena", uses: ["duels"], lines: ["All Verrowen is watching."], status: "decided" },
    { id: "boar", type: "creature", name: "Boar", place: "arena", status: "decided", fields: { stats: "CR 2 · AC 13 · HP 45 · +5 to hit · 1d10+3", does: "The terror of Verrowen." } },
  ]);
  const said = [
    o.orreryPromptLine("scribe"), o.orreryPromptLine("npc"), o.orreryPromptLine("peddler"),
    o.orreryPersonLine("The Scribe"), o.placeText(o.placeFor("duels")),
    o.orreryCreature("Boar")!.does, o.orreryWorldName(), JSON.stringify(o.orreryBotPerson()),
  ];
  for (const s of said) {
    assert(s, "still says something");
    assert(!NAMES.test(s), s);
  }
  assert(said[0].includes("Dry and wry."));
  assert(said[3].includes("Sour, unimpressed."));
  assertEquals(said[4], "📍 All the realm is watching.");
});
