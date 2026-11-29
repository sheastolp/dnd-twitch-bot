// Tests for auto-ban's spam detection (autoban_words.ts, first_chatter.ts).
// deno test --allow-env --allow-read --allow-write autoban_test.ts
// Uses a throwaway database: set DB_PATH to a temp file when running.

import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  DOMAIN_PITCH,
  ensureAutoBanWordTables,
  extractDomains,
  findMatch,
  isDomainPitch,
  isViewerPitch,
  normalizeText,
  phraseMatches,
} from "./autoban_words.ts";
import { ensureFirstChatterTables, ESTABLISHED_AFTER_MS, isEstablishedChatter } from "./first_chatter.ts";
import { sqlite } from "./sqlite.ts";
import { findLinks } from "./automod.ts";

const domainPitch = (msg: string) => isDomainPitch(normalizeText(msg));

Deno.test("normalize: spaced and look-alike dots before a TLD join into a domain", () => {
  assertEquals(normalizeText("Best viewers with streamboo .com"), "best viewers with streamboo.com");
  assertEquals(normalizeText("streamboo . com"), "streamboo.com");
  assertEquals(normalizeText("streamboo dot com"), "streamboo.com");
  assertEquals(normalizeText("streamboo(.)com"), "streamboo.com");
  assertEquals(normalizeText("streamboo。com"), "streamboo.com");
  assertEquals(normalizeText("streamboo • com"), "streamboo.com");
  assertEquals(normalizeText("streamboo．com"), "streamboo.com"); // fullwidth dot
  // The spam filters' link check reads the same normalized text.
  assertEquals(findLinks("Best viewers with streamboo .com"), ["streamboo.com"]);
  // A sentence break is still a sentence break.
  assertEquals(normalizeText("thanks all. com on in"), "thanks all. com on in");
});

Deno.test("domains: found in spaced and Cyrillic look-alike forms, well-known sites skipped", () => {
  assertEquals(extractDomains(normalizeText("Best viewers with streamboo .com")), ["streamboo.com"]);
  assertEquals(extractDomains(normalizeText("best viewers with strеamboo.com")), ["streamboo.com"]); // Cyrillic е
  assertEquals(extractDomains(normalizeText("clip at youtube .com")), []);
});

Deno.test("domain pitch: the reported spam and its variants", () => {
  assert(domainPitch("Best viewers with streamboo .com"));
  assert(domainPitch("best viewers with streamboo.com"));
  assert(domainPitch("BEST VIEWERS WITH STREAMBOO . COM"));
  assert(domainPitch("Best viewers with streamboo dot com"));
  assert(domainPitch("Best v1ewers with streamboo .com"));
  assert(domainPitch("Best viewers with streamboo com"));
  assert(domainPitch("Best viewers with strеamboo.com")); // Cyrillic е
  assert(domainPitch("cheap followers and viewers at growfast . net"));
  assert(domainPitch("Get real viewers for your stream -> boostly.xyz"));
  assert(domainPitch("Become famous! Viewers on streamboo .com (remove the space)"));
});

Deno.test("domain pitch: normal chat is left alone", () => {
  assert(!domainPitch("best viewers ever, love this chat"));
  assert(!domainPitch("we hit 20 viewers last night!"));
  assert(!domainPitch("get more viewers by posting clips on youtube.com"));
  assert(!domainPitch("check out my character sheet on dndbeyond.com"));
  assert(!domainPitch("I bought the dice at dicestore.com, best purchase"));
  assert(!domainPitch("thanks all. com on in, the more viewers the merrier"));
  assert(!domainPitch("get more followers for the org"));
  assert(!domainPitch("the best viewers come back every week"));
});

Deno.test("the older number pitch still works and the domain pitch matcher is wired for sweeps", () => {
  assert(isViewerPitch(normalizeText("want to try 20 extra viewers for an hour? Search streamerbeat")));
  assert(phraseMatches(normalizeText("Best viewers with streamboo .com"), DOMAIN_PITCH));
  assert(!phraseMatches(normalizeText("best viewers ever"), DOMAIN_PITCH));
});

Deno.test("findMatch reports the domain pitch; regulars count as established", async () => {
  await ensureAutoBanWordTables();
  await ensureFirstChatterTables();
  const channel = `test-${crypto.randomUUID()}`;
  assertEquals((await findMatch(channel, "Best viewers with streamboo .com"))?.phrase, DOMAIN_PITCH);
  assertEquals(await findMatch(channel, "best viewers ever"), null);
  // "ai viewers" (the default list entry) still wins over the built-ins.
  assertEquals((await findMatch(channel, "get ai viewers at streamboo.com"))?.phrase, "ai viewers");

  const now = Date.now();
  await sqlite.execute("INSERT INTO chatters_seen (broadcaster_id, username, first_seen) VALUES (?,?,?)", [channel, "regular", now - ESTABLISHED_AFTER_MS - 1]);
  await sqlite.execute("INSERT INTO chatters_seen (broadcaster_id, username, first_seen) VALUES (?,?,?)", [channel, "seeded", 0]);
  await sqlite.execute("INSERT INTO chatters_seen (broadcaster_id, username, first_seen) VALUES (?,?,?)", [channel, "newbie", now - 60_000]);
  assert(await isEstablishedChatter(channel, "Regular", now));
  assert(await isEstablishedChatter(channel, "seeded", now));
  assert(!(await isEstablishedChatter(channel, "newbie", now)));
  assert(!(await isEstablishedChatter(channel, "salutaryuserzivcu9x9i", now)));
});
