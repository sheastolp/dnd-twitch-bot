// Story content for !adventure (adventure.ts): the quests a hero can be sent
// on, the scenes met along the way and the finales. Pure data — no imports
// beyond types — so it's easy to add more.
//
// Placeholders filled in by adventure.ts:
//   {hero}  the hero's display name     {place} the quest's location
//   {foe}   the quest's villain         {prize} what the hero is after
//
// Every scene and finale offers two approaches, each tested with one ability
// ("ATK" = whatever the hero attacks with: STR/DEX, or the casting stat). The
// viewer can pick one with !adventure 1 / 2; otherwise the hero takes the one
// their best modifier fits. Keep each text short — a chapter report is one
// chat message (500 chars) holding a setup, an outcome and the next choice.

import type { Ability } from "./types.ts";

export type CheckAbility = Ability | "ATK";

/** Chapters in a quest, the last being the finale. */
export const CHAPTERS = 5;

export interface Approach {
  /** What the hero does, after their name: "picks the lock". */
  label: string;
  ability: CheckAbility;
  /** Outcome on a success / failure, after their name. */
  win: string;
  lose: string;
}

export interface Scene {
  title: string;
  /** One sentence setting the scene. */
  setup: string;
  options: [Approach, Approach];
}

export interface Quest {
  title: string;
  place: string;
  foe: string;
  prize: string;
  /** How the quest starts (the !adventure start message). */
  hook: string;
}

export const QUESTS: Quest[] = [
  {
    title: "The Drowned Bell",
    place: "the sunken village of Marrowmere",
    foe: "the Bell-Wraith",
    prize: "the silver bell clapper",
    hook: "Every night a drowned bell tolls under Marrowmere's lake, and every night a villager walks into the water. {hero} rows out to silence it.",
  },
  {
    title: "Ashes of the Ember Abbey",
    place: "the burnt Ember Abbey",
    foe: "Prior Calloway, the cinder-saint",
    prize: "the Abbey's last unburnt hymnal",
    hook: "The monks of Ember Abbey burned forty years ago, yet smoke still rises from its chimneys. {hero} climbs the hill to find out who keeps the fires lit.",
  },
  {
    title: "The Goblin King's Teeth",
    place: "the Snaggletooth warrens",
    foe: "King Gnashgrin",
    prize: "the stolen dwarven tax chest",
    hook: "A goblin who calls himself a king has stolen the dwarves' tax chest and is wearing the coins as teeth. {hero} takes the contract.",
  },
  {
    title: "Whispers in the Orchard",
    place: "the Hollowmere orchard",
    foe: "the Applewife",
    prize: "the seed of the first apple tree",
    hook: "The Hollowmere apples have started whispering names, and the people named go missing. A hag in a scarecrow's coat was seen there. {hero} walks into the orchard at dusk.",
  },
  {
    title: "The Clockwork Heist",
    place: "the Gearhaven vault",
    foe: "the vault's brass warden",
    prize: "the Astrolabe of Ninefold Hours",
    hook: "A nervous gnome pays {hero} in advance to 'retrieve' an astrolabe from a vault that, technically, belongs to someone else.",
  },
  {
    title: "The Frost Giant's Debt",
    place: "the Rimewall glacier",
    foe: "Hrodna the frost giant",
    prize: "the thawing-stone",
    hook: "The village of Kettlebrook owes a frost giant a debt it can't pay, and winter is coming early. {hero} sets out up the glacier to renegotiate.",
  },
  {
    title: "The Library That Reads Back",
    place: "the Archive of Unwritten Things",
    foe: "the Unwritten Librarian",
    prize: "the missing last page of the Codex Vey",
    hook: "Scholars who enter the Archive come out unable to remember their own names. {hero} goes in with a name written on their hand, just in case.",
  },
  {
    title: "Rats Beneath Saltgate",
    place: "the sewers under Saltgate",
    foe: "the Rat Matriarch",
    prize: "the harbourmaster's signet ring",
    hook: "Something in Saltgate's sewers has been eating the city's cats, and now the harbourmaster's ring is missing too. {hero} lights a lantern and climbs down.",
  },
];

export const SCENES: Scene[] = [
  {
    title: "The Rope Bridge",
    setup: "A frayed rope bridge sways over a gorge.",
    options: [
      { label: "crosses slow and careful", ability: "DEX", win: "steps light as a cat and reaches the far side", lose: "slips, dangles over the drop, and drags themselves up scraped and shaken" },
      { label: "hauls across hand over hand", ability: "STR", win: "muscles across the ropes in a minute flat", lose: "feels a rope snap and swings hard into the cliff" },
    ],
  },
  {
    title: "The Sealed Door",
    setup: "An iron door blocks the way, covered in rust and runes.",
    options: [
      { label: "reads the runes", ability: "INT", win: "speaks the opening word and the door grinds aside", lose: "mispronounces a rune and gets a jolt of warding magic" },
      { label: "puts a shoulder into it", ability: "STR", win: "bursts the hinges with one heave", lose: "bounces off and spends an hour finding another way round" },
    ],
  },
  {
    title: "The Toll Troll",
    setup: "A troll under a bridge demands a toll, and the price keeps going up.",
    options: [
      { label: "haggles", ability: "CHA", win: "talks the troll down to one copper and a compliment", lose: "insults the troll's mother by accident and runs for it" },
      { label: "fights through", ability: "ATK", win: "sends the troll splashing into the river", lose: "trades blows with the troll and limps on bruised" },
    ],
  },
  {
    title: "Tracks in the Snow",
    setup: "The trail splits three ways, and the snow is still falling.",
    options: [
      { label: "reads the tracks", ability: "WIS", win: "spots a bent twig and picks the right path", lose: "follows the wrong tracks for a cold, wasted hour" },
      { label: "pushes on through the drifts", ability: "CON", win: "trudges straight through the storm and makes good time", lose: "gets frostbitten fingers before finding shelter" },
    ],
  },
  {
    title: "The Poisoned Feast",
    setup: "A smiling innkeeper serves a feast that smells faintly of almonds.",
    options: [
      { label: "sniffs out the poison", ability: "WIS", win: "swaps plates with the innkeeper, who suddenly isn't hungry", lose: "takes one bite too many and spends the night groaning" },
      { label: "eats it anyway", ability: "CON", win: "shrugs off the poison and asks for seconds", lose: "turns green and loses a day to the chamber pot" },
    ],
  },
  {
    title: "The Collapsing Tunnel",
    setup: "The tunnel ceiling starts to rain dust and stones.",
    options: [
      { label: "sprints for the exit", ability: "DEX", win: "dives clear as the tunnel caves in behind", lose: "is clipped by falling rock on the way out" },
      { label: "braces the beam", ability: "STR", win: "holds the ceiling up long enough to slip through", lose: "buckles under the weight and is half buried" },
    ],
  },
  {
    title: "The Riddling Statue",
    setup: "A stone sphinx blocks the stair and clears its throat.",
    options: [
      { label: "answers the riddle", ability: "INT", win: "answers 'an echo', and the sphinx sulks aside", lose: "answers 'a goose', and the sphinx's tail lashes out" },
      { label: "flatters the statue", ability: "CHA", win: "praises its jawline until it lets them pass", lose: "is told flattery is beneath a sphinx — painfully" },
    ],
  },
  {
    title: "The Ambush",
    setup: "Bandits drop from the trees with knives out.",
    options: [
      { label: "draws steel", ability: "ATK", win: "sends the bandits running for the hills", lose: "drives them off, but not before taking a cut" },
      { label: "spots the ambush first", ability: "WIS", win: "hears a twig snap and turns the ambush around", lose: "walks straight into the trap" },
    ],
  },
  {
    title: "The Haunted Mirror",
    setup: "A tall mirror shows {hero} a version of themselves that doesn't blink.",
    options: [
      { label: "stares it down", ability: "WIS", win: "blinks first on purpose and the reflection shatters", lose: "loses an hour of memory to the reflection's whispering" },
      { label: "covers it with a cloak", ability: "DEX", win: "flings a cloak over it before it can speak", lose: "is grabbed by a cold hand from inside the glass" },
    ],
  },
  {
    title: "The Raging River",
    setup: "The ford is flooded, and the far bank is a long swim away.",
    options: [
      { label: "swims it", ability: "STR", win: "fights the current and crawls out on the far bank", lose: "is swept a mile downstream and coughs up half the river" },
      { label: "builds a raft", ability: "INT", win: "lashes together a raft that floats like a duck", lose: "builds a raft that floats like a brick" },
    ],
  },
  {
    title: "The Suspicious Guard",
    setup: "A guard at the gate squints and asks for papers {hero} doesn't have.",
    options: [
      { label: "bluffs", ability: "CHA", win: "claims to be the duke's cousin and gets a salute", lose: "is recognised from a wanted poster and has to run" },
      { label: "slips past in the crowd", ability: "DEX", win: "melts into a passing funeral procession", lose: "trips over a mourner and causes a scene" },
    ],
  },
  {
    title: "The Spider's Larder",
    setup: "Webs fill the corridor, and something big is moving in them.",
    options: [
      { label: "burns the webs", ability: "INT", win: "finds the oil-soaked webs and torches the lot", lose: "sets fire to their own sleeve" },
      { label: "fights the spider", ability: "ATK", win: "skewers the spider before it can bite", lose: "kills the spider but takes a venomous bite" },
    ],
  },
  {
    title: "The Long March",
    setup: "Three days of hard road with nothing but hardtack and rain.",
    options: [
      { label: "toughs it out", ability: "CON", win: "arrives tired but unbroken", lose: "arrives with a fever and blistered feet" },
      { label: "forages along the way", ability: "WIS", win: "finds berries, mushrooms and a very friendly goat", lose: "eats the wrong mushroom and sees colours for a day" },
    ],
  },
  {
    title: "The Ghostly Choir",
    setup: "Phantom singers fill the hall, and their song pulls at the soul.",
    options: [
      { label: "sings louder", ability: "CHA", win: "out-sings the choir, which fades away embarrassed", lose: "cracks on the high note and is swept up in the song" },
      { label: "stuffs their ears with wax", ability: "CON", win: "walks through the song unbothered", lose: "hears just enough to start weeping uncontrollably" },
    ],
  },
  {
    title: "The Trapped Treasure",
    setup: "A chest sits alone in an empty room. Too alone.",
    options: [
      { label: "checks for traps", ability: "INT", win: "disarms a poison needle and pockets the coins", lose: "finds the trap with their thumb" },
      { label: "kicks it open from a distance", ability: "DEX", win: "dodges the blast of darts and grabs the coins", lose: "isn't quite far enough from the darts" },
    ],
  },
  {
    title: "The Lost Child",
    setup: "A crying child says their family went into the woods and never came back.",
    options: [
      { label: "comforts the child", ability: "CHA", win: "calms the child, who points out the safest path", lose: "makes the child cry harder and the whole forest hears it" },
      { label: "notices something off", ability: "WIS", win: "sees the child has no shadow and walks away from the illusion", lose: "takes the child's hand and is led in circles for hours" },
    ],
  },
];

/** The last chapter: facing the quest's {foe}. */
export const FINALES: Scene[] = [
  {
    title: "The Final Confrontation",
    setup: "At last {hero} reaches the heart of {place}, where {foe} waits.",
    options: [
      { label: "attacks head-on", ability: "ATK", win: "lands the final blow on {foe} and claims {prize}", lose: "is beaten back by {foe} and flees empty-handed" },
      { label: "outwits {foe}", ability: "INT", win: "turns {foe}'s own trap against them and walks off with {prize}", lose: "is outplayed by {foe} and barely escapes" },
    ],
  },
  {
    title: "The Bargain",
    setup: "{foe} offers {hero} a deal in the shadows of {place}.",
    options: [
      { label: "talks {foe} down", ability: "CHA", win: "talks {foe} into handing over {prize} and leaving for good", lose: "signs something they shouldn't have and leaves with nothing" },
      { label: "refuses and fights", ability: "ATK", win: "breaks {foe}'s power and takes {prize}", lose: "is thrown out of {place} by {foe}" },
    ],
  },
  {
    title: "The Last Stand",
    setup: "{foe} unleashes everything it has as {place} starts to collapse.",
    options: [
      { label: "endures the onslaught", ability: "CON", win: "outlasts {foe}, then grabs {prize} as the walls fall", lose: "is battered until they have to retreat without {prize}" },
      { label: "sees the weak spot", ability: "WIS", win: "spots {foe}'s weakness, strikes, and takes {prize}", lose: "guesses wrong and is driven out by {foe}" },
    ],
  },
];
