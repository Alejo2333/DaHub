/** Every item in the game. Weights are in kg; the player can carry about 12 kg before slowing down. */
export type ItemKind =
  | "food"
  | "drink"
  | "medical"
  | "weapon"
  | "gun"
  | "ammo"
  | "tool"
  | "bag";
export interface ItemDef {
  id: string;
  name: string;
  kind: ItemKind;
  weight: number;
  /** Food/drink effect, applied once when consumed. */
  hunger?: number;
  thirst?: number;
  /** Canned food needs a can opener or a knife. */
  canned?: boolean;
  /** Melee stats. */
  damage?: number;
  range?: number;
  /** Seconds between swings at full stamina. */
  speed?: number;
  /** How many zombies one swing can hit. */
  targets?: number;
  /** Chance a hit knocks the zombie down. */
  knock?: number;
  /** Chance of an instant kill. */
  crit?: number;
  /** Condition lost per hit (out of 100). */
  wear?: number;
  stamina?: number;
  noise?: number;
  /** Gun stats. */
  mag?: number;
  /** Backpack capacity bonus. */
  capacity?: number;
}

export const ITEMS: Record<string, ItemDef> = {
  beans: {
    id: "beans",
    name: "Canned Beans",
    kind: "food",
    weight: 0.5,
    hunger: -35,
    canned: true,
  },
  soup: {
    id: "soup",
    name: "Canned Soup",
    kind: "food",
    weight: 0.5,
    hunger: -28,
    thirst: -8,
    canned: true,
  },
  chips: {
    id: "chips",
    name: "Bag of Chips",
    kind: "food",
    weight: 0.15,
    hunger: -12,
    thirst: 6,
  },
  bread: { id: "bread", name: "Bread", kind: "food", weight: 0.3, hunger: -20 },
  apple: {
    id: "apple",
    name: "Apple",
    kind: "food",
    weight: 0.2,
    hunger: -9,
    thirst: -4,
  },
  bar: {
    id: "bar",
    name: "Granola Bar",
    kind: "food",
    weight: 0.1,
    hunger: -14,
  },
  water: {
    id: "water",
    name: "Bottle of Water",
    kind: "drink",
    weight: 0.6,
    thirst: -40,
  },
  soda: {
    id: "soda",
    name: "Pop Can",
    kind: "drink",
    weight: 0.35,
    thirst: -22,
    hunger: -3,
  },
  bandage: { id: "bandage", name: "Bandage", kind: "medical", weight: 0.05 },
  rag: { id: "rag", name: "Ripped Sheets", kind: "medical", weight: 0.1 },
  disinfectant: {
    id: "disinfectant",
    name: "Disinfectant",
    kind: "medical",
    weight: 0.2,
  },
  painkillers: {
    id: "painkillers",
    name: "Painkillers",
    kind: "medical",
    weight: 0.1,
  },
  knife: {
    id: "knife",
    name: "Kitchen Knife",
    kind: "weapon",
    weight: 0.4,
    damage: 26,
    range: 1.0,
    speed: 0.55,
    targets: 1,
    knock: 0.05,
    crit: 0.22,
    wear: 3,
    stamina: 4,
    noise: 3,
  },
  bat: {
    id: "bat",
    name: "Baseball Bat",
    kind: "weapon",
    weight: 1.2,
    damage: 34,
    range: 1.55,
    speed: 1.0,
    targets: 2,
    knock: 0.45,
    crit: 0.06,
    wear: 1.2,
    stamina: 9,
    noise: 6,
  },
  crowbar: {
    id: "crowbar",
    name: "Crowbar",
    kind: "weapon",
    weight: 1.6,
    damage: 40,
    range: 1.4,
    speed: 1.05,
    targets: 2,
    knock: 0.35,
    crit: 0.1,
    wear: 0.4,
    stamina: 10,
    noise: 7,
  },
  hammer: {
    id: "hammer",
    name: "Hammer",
    kind: "weapon",
    weight: 0.9,
    damage: 30,
    range: 1.1,
    speed: 0.8,
    targets: 1,
    knock: 0.2,
    crit: 0.12,
    wear: 0.8,
    stamina: 7,
    noise: 6,
  },
  pan: {
    id: "pan",
    name: "Frying Pan",
    kind: "weapon",
    weight: 1.1,
    damage: 24,
    range: 1.2,
    speed: 0.9,
    targets: 1,
    knock: 0.4,
    crit: 0.04,
    wear: 1.5,
    stamina: 8,
    noise: 9,
  },
  pistol: {
    id: "pistol",
    name: "9mm Pistol",
    kind: "gun",
    weight: 1.0,
    damage: 70,
    range: 18,
    speed: 0.35,
    mag: 15,
    crit: 0.3,
    noise: 45,
  },
  ammo: { id: "ammo", name: "9mm Rounds (x10)", kind: "ammo", weight: 0.15 },
  opener: { id: "opener", name: "Can Opener", kind: "tool", weight: 0.1 },
  flashlight: {
    id: "flashlight",
    name: "Flashlight",
    kind: "tool",
    weight: 0.3,
  },
  backpack: {
    id: "backpack",
    name: "School Bag",
    kind: "bag",
    weight: 0.5,
    capacity: 8,
  },
};

/** Fists, used when nothing is equipped. */
export const FISTS: ItemDef = {
  id: "fists",
  name: "Fists",
  kind: "weapon",
  weight: 0,
  damage: 7,
  range: 0.85,
  speed: 0.6,
  targets: 1,
  knock: 0.15,
  crit: 0,
  wear: 0,
  stamina: 5,
  noise: 2,
};

export interface Item {
  uid: number;
  def: string;
  /** Weapons: condition 0..100. Guns: rounds loaded. */
  cond: number;
}
let nextUid = 1;
export const makeItem = (def: string, cond?: number): Item => ({
  uid: nextUid++,
  def,
  cond:
    cond ?? (ITEMS[def]?.kind === "gun" ? Math.floor(Math.random() * 8) : 100),
});
export const defOf = (it: Item) => ITEMS[it.def];

/** Loot tables per container type: [item id, weight]. */
export const LOOT: Record<string, [string, number][]> = {
  fridge: [
    ["water", 4],
    ["soda", 5],
    ["apple", 4],
    ["bread", 3],
  ],
  counter: [
    ["beans", 5],
    ["soup", 4],
    ["chips", 4],
    ["bar", 3],
    ["opener", 3],
    ["knife", 3],
    ["pan", 2],
    ["water", 2],
  ],
  wardrobe: [
    ["rag", 5],
    ["backpack", 2],
    ["flashlight", 2],
    ["bat", 1],
  ],
  medicine: [
    ["bandage", 5],
    ["disinfectant", 3],
    ["painkillers", 3],
    ["rag", 2],
  ],
  shelf: [
    ["hammer", 2],
    ["flashlight", 2],
    ["crowbar", 1],
    ["ammo", 1],
    ["bat", 1],
  ],
  crate: [
    ["hammer", 2],
    ["crowbar", 2],
    ["water", 2],
    ["beans", 2],
    ["bandage", 1],
  ],
  trunk: [
    ["water", 2],
    ["flashlight", 2],
    ["crowbar", 1],
    ["bar", 2],
    ["bandage", 1],
  ],
  nightstand: [
    ["pistol", 1],
    ["ammo", 2],
    ["painkillers", 2],
    ["bar", 2],
    ["flashlight", 1],
  ],
};
