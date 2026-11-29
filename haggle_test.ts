import { assert, assertEquals } from "jsr:@std/assert@1";
import { attemptsLeft, haggleChatLine, refusalNote } from "./haggle.ts";

Deno.test("haggle line names the haggler and attempts left", () => {
  const line = haggleChatLine("Sheamus", "Podge", "Too low, friend.", "", 1);
  assert(line.startsWith("🛒 @Sheamus haggles. Podge: Too low, friend."));
  assert(line.endsWith("(2 haggle attempts left)"));
});

Deno.test("haggle line counts down to the last attempt", () => {
  assert(haggleChatLine("a", "Podge", "No.", "", 2).endsWith("(1 haggle attempt left)"));
  assert(haggleChatLine("a", "Podge", "No.", "", 3).endsWith("(that was your last haggle attempt on this one)"));
  assertEquals(attemptsLeft(3), 0);
  assertEquals(attemptsLeft(5), 0);
});

Deno.test("refusal states the offer and the counter", () => {
  assertEquals(refusalNote(5, 8, true), " 🚫 No sale at your offer of 5 cp. Offer 8 cp with !haggle if you want it.");
  assertEquals(refusalNote(12, null, true), " 🚫 No sale at your offer of 1 sp 2 cp.");
  assertEquals(refusalNote(5, 8, false), " 🚫 No sale at your offer of 5 cp.");
  assertEquals(refusalNote(null, 9, true), " 🚫 No sale, you didn't name a price. Offer 9 cp with !haggle if you want it.");
});
