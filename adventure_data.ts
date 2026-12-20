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
// their best modifier fits. A chapter is posted as a few chat messages (300
// chars each): the setup, then what the hero did and how it went, then the
// next scene and its choices. So a setup should say what's happening and why
// it matters, and a win/lose what came of it — but each stays under ~200
// characters (adventure_test.ts checks).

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
    setup: "The only way on to {place} is a rope bridge over a deep gorge. Half its planks are gone, and the ropes creak in the wind.",
    options: [
      { label: "crosses slow and careful", ability: "DEX", win: "tests every plank, steps light as a cat and reaches the far side without a scratch", lose: "puts a foot through a rotten plank, dangles over the drop and drags themselves up scraped and shaken" },
      { label: "hauls across hand over hand", ability: "STR", win: "ignores the planks, grabs the guide ropes and muscles across in a minute flat", lose: "feels a guide rope snap and swings hard into the cliff face before climbing up bruised" },
    ],
  },
  {
    title: "The Sealed Door",
    setup: "A rusted iron door covered in glowing runes blocks the passage deeper into {place}. There's no handle and no keyhole.",
    options: [
      { label: "reads the runes", ability: "INT", win: "works out the runes are a password, speaks the opening word and the door grinds aside", lose: "gets one rune wrong and the door's warding magic throws them across the corridor" },
      { label: "puts a shoulder into it", ability: "STR", win: "finds the hinges rusted thin and bursts them with one mighty heave", lose: "bounces off the iron, then wastes an hour finding a way round through the cellars" },
    ],
  },
  {
    title: "The Toll Troll",
    setup: "A troll sleeping under a bridge wakes up and demands a toll to cross, and the price goes up every time {hero} opens their mouth.",
    options: [
      { label: "haggles", ability: "CHA", win: "flatters the troll's bridge-keeping and talks the toll down to one copper and a compliment", lose: "accidentally insults the troll's mother and has to run across with the troll swinging behind" },
      { label: "fights through", ability: "ATK", win: "knocks the troll off its own bridge, and it lands in the river with a mighty splash", lose: "trades heavy blows with the troll before getting past, bruised and limping" },
    ],
  },
  {
    title: "Tracks in the Snow",
    setup: "On the road to {place} the trail splits three ways in a snowstorm. Only one path leads on; the others wind into the mountains.",
    options: [
      { label: "reads the tracks", ability: "WIS", win: "spots a bent twig and old bootprints under the fresh snow and picks the right path", lose: "follows a deer's tracks the wrong way and loses a cold, wasted hour turning back" },
      { label: "pushes on through the drifts", ability: "CON", win: "puts their head down and trudges straight through the storm, making good time", lose: "gets frostbitten fingers and has to stop and shiver in a cave until the storm passes" },
    ],
  },
  {
    title: "The Poisoned Feast",
    setup: "At an inn near {place}, a smiling innkeeper serves a free feast. Something about it smells faintly of almonds, and almonds mean poison.",
    options: [
      { label: "sniffs out the poison", ability: "WIS", win: "works out which dish is poisoned and swaps plates with the innkeeper, who suddenly isn't hungry and confesses who paid them", lose: "misses it, takes one bite too many and spends the night groaning on the floor" },
      { label: "eats it anyway", ability: "CON", win: "shrugs off the poison like it's pepper and asks for seconds, and the innkeeper flees in terror", lose: "turns green and loses a whole day to the chamber pot" },
    ],
  },
  {
    title: "The Collapsing Tunnel",
    setup: "Halfway through a mine tunnel into {place}, the old timbers groan and the ceiling starts raining dust and stones. It's coming down.",
    options: [
      { label: "sprints for the exit", ability: "DEX", win: "dives through the far opening just as the tunnel caves in behind them", lose: "is clipped by falling rock on the way out and crawls into daylight coughing" },
      { label: "braces the beam", ability: "STR", win: "holds the main beam up long enough to squeeze through before it all comes down", lose: "buckles under the weight and is half buried before digging themselves out" },
    ],
  },
  {
    title: "The Riddling Statue",
    setup: "A stone sphinx guards the stair into {place}. It clears its throat: 'I speak without a mouth and hear without ears. What am I?' Wrong answers hurt.",
    options: [
      { label: "answers the riddle", ability: "INT", win: "answers 'an echo', and the sphinx sulks aside to let them pass", lose: "answers 'a goose', and the sphinx's stone tail lashes out" },
      { label: "flatters the statue", ability: "CHA", win: "praises the sphinx's noble jawline until it forgets the riddle and lets them pass", lose: "is told that flattery is beneath a sphinx, painfully" },
    ],
  },
  {
    title: "The Ambush",
    setup: "In a narrow pass near {place}, bandits drop from the trees with knives out. {foe} must have paid them to stop anyone getting through.",
    options: [
      { label: "draws steel", ability: "ATK", win: "fights back so fiercely that the bandits drop their knives and run for the hills", lose: "drives the bandits off, but not before taking a nasty cut" },
      { label: "spots the ambush first", ability: "WIS", win: "hears a twig snap, ducks the first knife and turns the ambush around", lose: "walks straight into the trap and has to fight free, bleeding" },
    ],
  },
  {
    title: "The Haunted Mirror",
    setup: "In a dusty hall of {place}, a tall mirror shows {hero} a reflection that doesn't blink, and it's starting to climb out of the glass.",
    options: [
      { label: "stares it down", ability: "WIS", win: "holds the reflection's gaze, blinks first on purpose, and it shatters into harmless glass", lose: "is caught by the reflection's whispering and loses an hour of memory" },
      { label: "covers it with a cloak", ability: "DEX", win: "flings a cloak over the mirror before the reflection can get out", lose: "is too slow, and a cold hand from inside the glass grabs their wrist" },
    ],
  },
  {
    title: "The Raging River",
    setup: "The ford on the way to {place} is flooded after a storm. The far bank is a long way off and the current is strong enough to carry off a horse.",
    options: [
      { label: "swims it", ability: "STR", win: "fights the current stroke by stroke and crawls out on the far bank", lose: "is swept a mile downstream and coughs up half the river before walking back" },
      { label: "builds a raft", ability: "INT", win: "lashes together driftwood into a raft that floats like a duck and paddles across dry", lose: "builds a raft that floats like a brick and ends up swimming anyway" },
    ],
  },
  {
    title: "The Suspicious Guard",
    setup: "A guard at the gate of {place} squints and asks for travel papers that {hero} doesn't have. Without them, nobody gets in.",
    options: [
      { label: "bluffs", ability: "CHA", win: "claims to be the duke's cousin, and the guard salutes and waves them through", lose: "is recognised from a wanted poster and has to run, with the alarm bell ringing" },
      { label: "slips past in the crowd", ability: "DEX", win: "melts into a passing funeral procession and walks right in", lose: "trips over a mourner, causes a scene and has to climb the wall instead" },
    ],
  },
  {
    title: "The Spider's Larder",
    setup: "Thick webs fill the corridor ahead, full of wrapped-up victims. Something as big as a cart is moving in them, and it's hungry.",
    options: [
      { label: "burns the webs", ability: "INT", win: "notices the webs are coated in lamp oil and torches the lot, spider and all", lose: "sets fire to their own sleeve and has to roll around putting it out" },
      { label: "fights the spider", ability: "ATK", win: "skewers the giant spider before it can bite", lose: "kills the spider but takes a venomous bite that burns for hours" },
    ],
  },
  {
    title: "The Long March",
    setup: "The last stretch to {place} is three days of hard road with nothing to eat but hardtack and nothing to drink but rain.",
    options: [
      { label: "toughs it out", ability: "CON", win: "marches through the hunger and the rain and arrives tired but unbroken", lose: "arrives with a fever, blistered feet and a very bad temper" },
      { label: "forages along the way", ability: "WIS", win: "finds berries, mushrooms and a very friendly goat, and eats like a noble the whole way", lose: "eats the wrong mushroom and sees colours that don't exist for a day" },
    ],
  },
  {
    title: "The Ghostly Choir",
    setup: "Phantom singers fill a ruined chapel in {place}. Their song pulls at the soul, and anyone who listens too long joins the choir forever.",
    options: [
      { label: "sings louder", ability: "CHA", win: "belts out a tavern song so loud that the embarrassed choir fades away", lose: "cracks on the high note and is swept up in the ghostly song for a while" },
      { label: "stuffs their ears with wax", ability: "CON", win: "plugs their ears and walks through the song unbothered", lose: "hears just enough to start weeping uncontrollably and stumbles out drained" },
    ],
  },
  {
    title: "The Trapped Treasure",
    setup: "A lone chest sits in an empty room of {place}. No guards, no dust, nothing else. It's almost certainly a trap.",
    options: [
      { label: "checks for traps", ability: "INT", win: "finds and disarms a poison needle in the lock, then pockets the coins inside", lose: "finds the poison needle with their thumb" },
      { label: "kicks it open from a distance", ability: "DEX", win: "kicks the lid open, dodges the blast of darts and grabs the coins", lose: "isn't quite far enough away and catches a few darts" },
    ],
  },
  {
    title: "The Lost Child",
    setup: "A crying child at the edge of the woods near {place} says their family went in after {foe} and never came back.",
    options: [
      { label: "comforts the child", ability: "CHA", win: "calms the child, who points out a hidden safe path through the woods", lose: "makes the child cry harder, and the whole forest hears it coming" },
      { label: "notices something off", ability: "WIS", win: "sees that the child has no shadow, realises it's {foe}'s illusion and walks away", lose: "takes the child's hand and is led in circles through the woods for hours" },
    ],
  },
];

/** The last chapter: facing the quest's {foe}. */
export const FINALES: Scene[] = [
  {
    title: "The Final Confrontation",
    setup: "At last {hero} reaches the heart of {place}, where {foe} waits with {prize}. Win here and the quest is done; lose and it's back home empty-handed.",
    options: [
      { label: "attacks head-on", ability: "ATK", win: "charges in, lands the final blow on {foe} and claims {prize}", lose: "is beaten back by {foe} and has to flee empty-handed" },
      { label: "outwits {foe}", ability: "INT", win: "lures {foe} into its own trap and walks off with {prize}", lose: "is outplayed by {foe} at every turn and barely escapes" },
    ],
  },
  {
    title: "The Bargain",
    setup: "In the shadows of {place}, {foe} offers {hero} a deal for {prize}. Every word is a trap, and walking away isn't really an option.",
    options: [
      { label: "talks {foe} down", ability: "CHA", win: "finds the loophole, and {foe} has to hand over {prize} and leave for good", lose: "signs something they shouldn't have and leaves with nothing" },
      { label: "refuses and fights", ability: "ATK", win: "tears up the deal, breaks {foe}'s power and takes {prize}", lose: "is thrown out of {place} by {foe}, still holding the unsigned contract" },
    ],
  },
  {
    title: "The Last Stand",
    setup: "Cornered, {foe} unleashes everything it has as {place} starts to collapse around them. {prize} is right there, if {hero} survives.",
    options: [
      { label: "endures the onslaught", ability: "CON", win: "weathers the storm until {foe} is spent, then grabs {prize} as the walls fall", lose: "is battered until they have to retreat without {prize}" },
      { label: "sees the weak spot", ability: "WIS", win: "spots {foe}'s weakness, strikes it, and takes {prize}", lose: "guesses wrong and is driven out of {place} by {foe}" },
    ],
  },
];
