// The floor plans of the dungeons and raids, one row per instance map id (tools/terrain/plans.mjs draws them).
//
// { name, plans: [{ key, name, frame, cut, floor, ground?, fields?, buildings?, without? }] }
//   name      the instance name from the Map table.
//   key       a short slug, unique in the row: main for a whole instance, l1, l2 for levels counted from the top, w1, w2
//             for wings.
//   name      the instance's name for a whole instance. A level takes the name of the area (WMOAreaTable, else its
//             AreaTable row) that holds most of its floor when one does, otherwise "Level N" counted from the top. A wing
//             takes the name the game's own map gives that wing, matched by the areas under its floor.
//   frame     { xNorth, xSouth, yWest, yEast } in whole world yards, 3:2 to the yard, fitted to the floor the plan
//             draws. Levels that lie over each other share one frame where one fits them all, so a place keeps its spot
//             from level to level.
//   cut       the height in yards the plan is cut at: everything above it is left out.
//   floor     a lower bound in yards, or null. With a bound a level shows its own floor only (levels stacked like
//             storeys). With null it shows the highest floor under the cut, down to the bottom, so a level's plan also
//             holds the open rooms under it (caves, and halls that look down on each other).
//   buildings a whitelist of placed-building unique ids, for a map that places other buildings beside the real rooms.
//             Absent, the plan draws every building the map places.
//   without   the ids of groups left out: a stand-in shell the model carries around its rooms.
//   ground    true for an instance that stands on outdoor ground: the plan is the map's terrain inside the frame with the
//             buildings and props standing on it, drawn like a zone's Survey sheet, not a cut of a building model. Its cut
//             lies above everything the frame holds, its floor is null, and it takes no buildings or without.
//   fields    true on a ground row that keeps the flat placeholder ground around the played area, which a ground plan
//             otherwise leaves as background (tools/terrain/filler.mjs): Stratholme stands in the middle of that ground,
//             and cutting it out chunk by chunk leaves steps around the city.
// A point at height z belongs to the plan with the lowest cut above z whose frame holds it. A point above every cut
// belongs to the highest of the plans whose frame holds it. Where the frame of an interior row lies inside the frame of
// a ground row, a point on the ground outside the building but inside the interior's frame and under its cut belongs to
// the interior plan: keep interior frames tight.
// The rows start as the output of tools/terrain/instances-draft.mjs and are changed after a look at each drawn plan. A
// map that is not here has no plan that was right by eye: it is a shell or outlines only (Razorfen Kraul is one pit).
// plans.mjs draws no guesses.
export const INSTANCES = {
  33: {
    name: "Shadowfang Keep",
    plans: [
      { key: "main", name: "Shadowfang Keep", frame: { xNorth: -40, xSouth: -480, yWest: 2520, yEast: 1860 }, cut: 230, floor: null, ground: true },
      { key: "l1", name: "Level 1", frame: { xNorth: -60, xSouth: -212, yWest: 2276, yEast: 2048 }, cut: 162, floor: 153, buildings: [217908, 217923, 217930, 218202, 218297, 218299, 218303, 218360, 218383, 218384, 218616, 218631, 218680, 218687, 218756, 218757, 218765], without: [1392, 1393, 1394] },
      { key: "l2", name: "Level 2", frame: { xNorth: -64, xSouth: -286, yWest: 2350, yEast: 2017 }, cut: 153, floor: 121, buildings: [217908, 217923, 217930, 218202, 218297, 218299, 218303, 218360, 218383, 218384, 218616, 218631, 218680, 218687, 218756, 218757, 218765], without: [1403, 1405, 1412, 5544] },
      { key: "l3", name: "Level 3", frame: { xNorth: -88, xSouth: -320, yWest: 2383, yEast: 2034 }, cut: 121, floor: 84, buildings: [217908, 217923, 217930, 218202, 218297, 218299, 218303, 218360, 218383, 218384, 218616, 218631, 218680, 218687, 218756, 218757, 218765] },
      { key: "l4", name: "Level 4", frame: { xNorth: -122, xSouth: -309, yWest: 2324, yEast: 2044 }, cut: 84, floor: 22, buildings: [218202] },
    ],
  },
  34: {
    name: "Stormwind Stockade",
    plans: [
      { key: "main", name: "Stormwind Stockade", frame: { xNorth: 202, xSouth: -16, yWest: 165, yEast: -163 }, cut: 2, floor: null },
    ],
  },
  36: {
    name: "Deadmines",
    plans: [
      { key: "main", name: "Deadmines", frame: { xNorth: 57, xSouth: -377, yWest: -270, yEast: -920 }, cut: 62, floor: null, buildings: [170633] },
    ],
  },
  43: {
    name: "Wailing Caverns",
    plans: [
      { key: "main", name: "Wailing Caverns", frame: { xNorth: 225, xSouth: -423, yWest: 571, yEast: -401 }, cut: -56, floor: null },
    ],
  },
  48: {
    name: "Blackfathom Deeps",
    plans: [
      { key: "main", name: "Blackfathom Deeps", frame: { xNorth: -3, xSouth: -962, yWest: 645, yEast: -794 }, cut: -19, floor: null },
    ],
  },
  70: {
    name: "Uldaman",
    plans: [
      { key: "main", name: "Uldaman", frame: { xNorth: 218, xSouth: -404, yWest: 659, yEast: -274 }, cut: -20, floor: null },
    ],
  },
  90: {
    name: "Gnomeregan",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: -160, xSouth: -707, yWest: 639, yEast: -181 }, cut: -148, floor: -187 },
      { key: "l2", name: "Level 2", frame: { xNorth: -291, xSouth: -716, yWest: 655, yEast: 17 }, cut: -187, floor: -235 },
      { key: "l3", name: "Level 3", frame: { xNorth: -446, xSouth: -937, yWest: 676, yEast: -60 }, cut: -235, floor: -279 },
      { key: "l4", name: "Level 4", frame: { xNorth: -418, xSouth: -917, yWest: 900, yEast: 151 }, cut: -279, floor: -322 },
      { key: "l5", name: "Tinkers' Court", frame: { xNorth: -425, xSouth: -764, yWest: 924, yEast: 417 }, cut: -322, floor: null },
    ],
  },
  109: {
    name: "Sunken Temple",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: -221, xSouth: -733, yWest: 479, yEast: -289 }, cut: -47, floor: null },
      { key: "l2", name: "Level 2", frame: { xNorth: -221, xSouth: -733, yWest: 479, yEast: -289 }, cut: -73, floor: null },
      { key: "l3", name: "Level 3", frame: { xNorth: -227, xSouth: -614, yWest: 386, yEast: -194 }, cut: -113, floor: null },
      { key: "l4", name: "Level 4", frame: { xNorth: -264, xSouth: -543, yWest: 307, yEast: -110 }, cut: -155, floor: null },
    ],
  },
  129: {
    name: "Razorfen Downs",
    plans: [
      { key: "main", name: "Razorfen Downs", frame: { xNorth: 2684, xSouth: 2196, yWest: 1311, yEast: 579 }, cut: 61, floor: null, without: [5921] },
    ],
  },
  189: {
    name: "Scarlet Monastery",
    plans: [
      { key: "w1", name: "Cathedral", frame: { xNorth: 1244, xSouth: 739, yWest: 1757, yEast: 999 }, cut: 47, floor: null },
      { key: "w2", name: "Graveyard", frame: { xNorth: 1981, xSouth: 1589, yWest: 1538, yEast: 950 }, cut: 28, floor: null },
      { key: "w3", name: "Armory", frame: { xNorth: 2016, xSouth: 1493, yWest: 36, yEast: -748 }, cut: 25, floor: null },
      { key: "w4", name: "Library", frame: { xNorth: 321, xSouth: 87, yWest: -116, yEast: -468 }, cut: 27, floor: null },
    ],
  },
  209: {
    name: "Zul'Farrak",
    plans: [
      { key: "main", name: "Zul'Farrak", frame: { xNorth: 2165, xSouth: 1405, yWest: 1509, yEast: 371 }, cut: 210, floor: null, ground: true },
    ],
  },
  229: {
    name: "Blackrock Spire",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: 364, xSouth: -256, yWest: 67, yEast: -863 }, cut: 170, floor: null, without: [84106, 84108] },
      { key: "l2", name: "Level 2", frame: { xNorth: 263, xSouth: -251, yWest: -13, yEast: -784 }, cut: 100, floor: null, without: [84106, 84108] },
      { key: "l3", name: "Level 3", frame: { xNorth: 132, xSouth: -179, yWest: -165, yEast: -632 }, cut: 50, floor: null, without: [84106, 84108] },
      { key: "l4", name: "Level 4", frame: { xNorth: 132, xSouth: -179, yWest: -220, yEast: -687 }, cut: 0, floor: null, without: [84106, 84108] },
    ],
  },
  230: {
    name: "Blackrock Depths",
    plans: [
      { key: "main", name: "Blackrock Depths", frame: { xNorth: 1550, xSouth: 195, yWest: 726, yEast: -1308 }, cut: 50, floor: null },
    ],
  },
  249: {
    name: "Onyxia's Lair",
    plans: [
      { key: "main", name: "Onyxia's Lair", frame: { xNorth: 77, xSouth: -233, yWest: 102, yEast: -363 }, cut: 60, floor: null },
    ],
  },
  289: {
    name: "Scholomance",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: 357, xSouth: -80, yWest: 379, yEast: -275 }, cut: 160, floor: null, buildings: [455528] },
      { key: "l2", name: "Level 2", frame: { xNorth: 357, xSouth: -80, yWest: 379, yEast: -275 }, cut: 107, floor: null, buildings: [455528] },
      { key: "l3", name: "Level 3", frame: { xNorth: 357, xSouth: -80, yWest: 379, yEast: -275 }, cut: 87, floor: null, buildings: [455528] },
    ],
  },
  309: {
    name: "Zul'Gurub",
    plans: [
      { key: "main", name: "Zul'Gurub", frame: { xNorth: -11274, xSouth: -12175, yWest: -874, yEast: -2226 }, cut: 300, floor: null, ground: true },
    ],
  },
  329: {
    name: "Stratholme",
    plans: [
      { key: "main", name: "Stratholme", frame: { xNorth: 4210, xSouth: 3210, yWest: -2618, yEast: -4118 }, cut: 310, floor: null, ground: true, fields: true },
    ],
  },
  349: {
    name: "Maraudon",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: 1238, xSouth: -231, yWest: 842, yEast: -1360 }, cut: 110, floor: null },
      { key: "l2", name: "Level 2", frame: { xNorth: 508, xSouth: -196, yWest: 442, yEast: -614 }, cut: -105, floor: null },
    ],
  },
  389: {
    name: "Ragefire Chasm",
    plans: [
      { key: "main", name: "Ragefire Chasm", frame: { xNorth: 130, xSouth: -444, yWest: 514, yEast: -346 }, cut: 30, floor: null },
    ],
  },
  409: {
    name: "Molten Core",
    plans: [
      { key: "main", name: "Molten Core", frame: { xNorth: 1326, xSouth: 451, yWest: -112, yEast: -1426 }, cut: -60, floor: null },
    ],
  },
  429: {
    name: "Dire Maul",
    plans: [
      { key: "main", name: "Dire Maul", frame: { xNorth: 992, xSouth: -445, yWest: 1132, yEast: -1024 }, cut: 70, floor: null },
    ],
  },
  469: {
    name: "Blackwing Lair",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: -7282, xSouth: -7867, yWest: -643, yEast: -1520 }, cut: 530, floor: null, buildings: [570872] },
      { key: "l2", name: "Level 2", frame: { xNorth: -7282, xSouth: -7867, yWest: -643, yEast: -1520 }, cut: 468, floor: null, buildings: [570872] },
      { key: "l3", name: "Level 3", frame: { xNorth: -7282, xSouth: -7867, yWest: -643, yEast: -1520 }, cut: 438, floor: null, buildings: [570872] },
    ],
  },
  509: {
    name: "Ruins of Ahn'Qiraj",
    plans: [
      { key: "main", name: "Ruins of Ahn'Qiraj", frame: { xNorth: -7300, xSouth: -10600, yWest: 4070, yEast: -880 }, cut: 420, floor: null, ground: true },
    ],
  },
  531: {
    name: "Ahn'Qiraj Temple",
    plans: [
      { key: "main", name: "Ahn'Qiraj Temple", frame: { xNorth: -7659, xSouth: -9419, yWest: 3040, yEast: 400 }, cut: 430, floor: null, ground: true },
    ],
  },
  533: {
    name: "Naxxramas",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: 3620, xSouth: 2380, yWest: -2537, yEast: -4397 }, cut: 305, floor: null, buildings: [631815] },
      { key: "l2", name: "Level 2", frame: { xNorth: 3620, xSouth: 2380, yWest: -2537, yEast: -4397 }, cut: 270, floor: null, buildings: [631815] },
      { key: "w2", name: "Sapphiron's Lair", frame: { xNorth: 3828, xSouth: 3417, yWest: -4882, yEast: -5500 }, cut: 150, floor: 135 },
    ],
  },
  2921: {
    name: "Naxxramas",
    plans: [
      { key: "l1", name: "Level 1", frame: { xNorth: 3620, xSouth: 2380, yWest: -2537, yEast: -4397 }, cut: 305, floor: null, buildings: [62228534] },
      { key: "l2", name: "Level 2", frame: { xNorth: 3620, xSouth: 2380, yWest: -2537, yEast: -4397 }, cut: 270, floor: null, buildings: [62228534] },
    ],
  },
  2959: {
    name: "City of Dalaran",
    plans: [
      { key: "main", name: "City of Dalaran", frame: { xNorth: 642, xSouth: -142, yWest: 913, yEast: -263 }, cut: 650, floor: null, ground: true },
    ],
  },
  2999: {
    name: "Ruins of Lordaeron",
    plans: [
      { key: "main", name: "Ruins of Lordaeron", frame: { xNorth: 2040, xSouth: 1240, yWest: 850, yEast: -350 }, cut: 220, floor: null, ground: true },
    ],
  },
  3065: {
    name: "The Hall of Thanes",
    plans: [
      { key: "main", name: "The Hall of Thanes", frame: { xNorth: 608, xSouth: -148, yWest: 567, yEast: -567 }, cut: 507, floor: 496 },
    ],
  },
};
