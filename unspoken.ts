// Names chat never hears. The bot's voices, places and creatures come from
// its lore source (orrery.ts), but viewers don't know that source or its
// world by name, so neither name may reach them. withoutLoreNames() swaps
// both for "the realm". It runs on the lore as it's read (orrery.ts), so
// prompts and fight lines never hold the names, and on every AI reply
// (cleanChatReply in ai_reply.ts), in case a viewer or the model says them.

/** What the bot calls its world to viewers. */
export const REALM = "the realm";

const WORLD = "[Vv](?:err?ow[ea]n|ERR?OW[EA]N)[a-z]*";
// The bare word needs its capital: a small-o orrery is just a model of the planets.
const SOURCE = "(?:[Gg]rand\\s+[Oo]rrery|GRAND\\s+ORRERY|Orrery)";
const NAME = `(?:${WORLD}|${SOURCE})`;
/** "a Verrowen boar" → "a boar". */
const AS_ADJECTIVE = new RegExp(`\\b([Aa]n?|[Tt]his|[Tt]hat|[Ee]very|[Aa]ny|[Ss]ome)\\s+${NAME}\\s+(?=[a-z])`, "g");
/** The name, with "the world of", "Wake in" or "the" in front of it. */
const AS_NAME = new RegExp(`\\b(?:Wake\\s+in\\s+)?(?:(?:[Tt]he\\s+)?(?:[Ww]orld|[Rr]ealm|[Ll]ands?)\\s+of\\s+)?(?:[Tt]he\\s+)?${NAME}\\b`, "g");

/** `text` with the lore source's and its world's names said as "the realm". */
export function withoutLoreNames(text: string): string {
  return text
    .replace(AS_ADJECTIVE, "$1 ")
    .replace(AS_NAME, (_m, at: number, all: string) =>
      /(?:^|[.!?…:]\s+)["“']?$/.test(all.slice(0, at)) ? "The realm" : REALM);
}
