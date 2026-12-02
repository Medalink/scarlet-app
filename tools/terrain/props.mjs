// Which placed models are built things, decided from the model's own name alone.
//
// A name is cut into words at capital letters, digits and punctuation ("ElwynnWoodFence01" is elwynn, wood, fence).
// Each word is looked up in the two tables below, with plurals; a word that is not in them but ends in one of
// their words of five letters or more, or one of a few short ones ("orcbarrel", "weaponrack"), counts as that word. Words of place names are
// skipped. The last word the tables know decides, because the noun a name ends on is what the model is.
// A few phrases are exceptions and are checked first. A name no table word or phrase touches, and a model
// with no name, is left out: nothing here is guessed from a model's shape.
//
// `built` words are things people made that stand on the ground. `never` words are what must not be drawn as
// buildings: plants, trees, rocks, small goods and tools, lights, effects and creatures. A `never` word matters
// where it ends a name that holds a built word ("WallSword").

const BUILT = `fence post gate wall palisade stockade barricade rail railing
tent hut shack hovel house cabin barn shed stall booth kiosk market windbreak outpost camp lodge
wagon cart carriage travois sled boat rowboat ship canoe raft
bridge dock pier ramp tower platform scaffold scaffolding ladder stair stairs
well windmill mill pump derrick crane winch gazebo
statue obelisk monument pillar column arch archway pylon altar totem crypt tomb sarcophagus coffin grave gravestone tombstone mausoleum
ruin ruins
crate barrel keg cask box boxes lumber plank cargo
table bench chair stool bed bunkbed shelf bookshelf wardrobe desk locker cabinet cage rack
anvil forge furnace oven kiln workbench cannon ballista catapult
sign signpost trough scarecrow haystack spikes target dummy roost firewood flagpole track fountain cauldron`;

const NEVER = `bush shrub plant fern weed grass reed mushroom lily lilypad flower moss vine root thorn cactus tree pine palm canopy
stump log leaf seaweed kelp coral pumpkin cabbage corn crop hedge ivy bamboo brush sapling berry cattail fungus patch
rock boulder cliff stone rubble slab crystal stalagmite stalagtite ore
jar bottle sack bowl mug stein plate book bucket basket jug vial candle bone skull skeleton spine rug cloth spool bolt boots
shirt pants armor helm sword axe spear shield hammer mace shovel pick bomb arrow dagger tool rope coil painting drapery curtain
pillow folder skin meat bread cheese fish egg nest web dangle wisp smoke steam bird butterfly bubble fire flame light lantern
lamp streetlamp lamppost lampost brazier candelabra torch mask banner flag planter mat dnr scroll hanging tusk ball
drum gong urn chain toy balltoy`;

const PLACES = new Set(`elwynn westfall durotar stormwind dustwallow silverpine stranglethorn strangle stonetalon felwood duskwood
ironforge deadwind redridge badlands blastedlands blasted barrens kalidar shadowfang wetlands wailing swampof sorrow arathi
ashenvale darkshore alterac azshara uldaman hellfire mullgorethorn barracks skywall petstable`.split(/\s+/));

const PHRASES = [
  [/\b(collision|(?<!no )collide|pvp|dnr|lava)\b/, false, "collision"],
  [/\bwall ?torch/, false, "walltorch"],
  [/\bpost office\b/, false, "postoffice"],
  [/\bweapon ?crate/, true, "crate"],
  [/\banvil\b/, true, "anvil"],
  [/\bhay ?piles?\b/, true, "haypile"],
  [/\bstone tree\b/, false, "stonetree"],
  [/\btomb ?stones?\b/, true, "tombstone"],
  [/\bhay ?stacks?\b/, true, "haystack"],
  [/\bmine ?cars?\b/, true, "minecar"],
];

const words = new Map();
for (const [list, built] of [[BUILT, true], [NEVER, false]]) {
  for (const w of list.split(/\s+/)) {
    for (const form of [w, `${w}s`, `${w}es`, w.replace(/y$/, "ies")]) if (!words.has(form)) words.set(form, [built, w]);
  }
}
const SHORT_ENDINGS = new Set("rack post wall gate boat cart bone rock keg bed tent hut".split(" "));
const longest = [...words.keys()].filter((w) => w.length >= 5 || SHORT_ENDINGS.has(w)).sort((a, b) => b.length - a.length);

function lookup(word) {
  const exact = words.get(word);
  if (exact) return exact;
  for (const w of longest) if (word.length > w.length && word.endsWith(w)) return words.get(w);
  return null;
}

const wordsOf = (name) => name.split(/[\\/]/).pop().split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean).map((w) => w.toLowerCase());

/**
 * What a model's name says: { built, rule }. `rule` names what decided: "built:fence", "never:bush", a phrase,
 * "none" when no word or phrase of the tables is in the name, or "unnamed". `built` is true only for a built word
 * or phrase.
 */
export function classify(name) {
  if (!name) return { built: false, rule: "unnamed" };
  const list = wordsOf(name).filter((w) => !PLACES.has(w));
  const joined = list.join(" ");
  for (const [pattern, built, label] of PHRASES) if (pattern.test(joined)) return { built, rule: `${built ? "built" : "never"}:${label}` };
  let found = null;
  for (const w of list) found = lookup(w) ?? found;
  if (!found) return { built: false, rule: "none" };
  return { built: found[0], rule: `${found[0] ? "built" : "never"}:${found[1]}` };
}
