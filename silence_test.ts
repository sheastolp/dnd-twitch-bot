import { assertEquals } from "jsr:@std/assert@1";
import { formatSilenceDuration, parseModSilence, parseSilenceDuration } from "./silence.ts";

Deno.test("parseSilenceDuration reads Twitch-style times", () => {
  assertEquals(parseSilenceDuration("5m"), 300);
  assertEquals(parseSilenceDuration("30s"), 30);
  assertEquals(parseSilenceDuration("1h30m"), 5400);
  assertEquals(parseSilenceDuration("2d"), 172800);
  assertEquals(parseSilenceDuration("1w"), 604800);
  assertEquals(parseSilenceDuration("1.5h"), 5400);
  assertEquals(parseSilenceDuration("600"), 600);
  assertEquals(parseSilenceDuration("10mins"), 600);
  assertEquals(parseSilenceDuration("0"), null);
  assertEquals(parseSilenceDuration("0m"), null);
  assertEquals(parseSilenceDuration("5x"), null);
  assertEquals(parseSilenceDuration("streamer"), null);
  assertEquals(parseSilenceDuration("m5"), null);
  assertEquals(parseSilenceDuration(""), null);
});

Deno.test("formatSilenceDuration", () => {
  assertEquals(formatSilenceDuration(300), "5m");
  assertEquals(formatSilenceDuration(5400), "1h 30m");
  assertEquals(formatSilenceDuration(90061), "1d 1h 1m 1s");
});

Deno.test("parseModSilence takes time and user in either order", () => {
  assertEquals(parseModSilence("!silence 5m @Streamer"), { target: "streamer", seconds: 300, rawTime: "5m" });
  assertEquals(parseModSilence("!silence @Streamer 5m"), { target: "streamer", seconds: 300, rawTime: "5m" });
  assertEquals(parseModSilence("!silence 5m streamer"), { target: "streamer", seconds: 300, rawTime: "5m" });
  assertEquals(parseModSilence("!silence soon @streamer"), { target: "streamer", seconds: null, rawTime: "soon" });
  assertEquals(parseModSilence("!silence @streamer"), null);
  assertEquals(parseModSilence("!silence"), null);
  assertEquals(parseModSilence("!silence a b"), null);
  assertEquals(parseModSilence("!silence 5m @a extra"), null);
});
