// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/Settings.java
import { SettingsUtil } from './utils/SettingsUtil'

/** Java type names as exposed by SettingsUtil.settingTypeToString. */
export type SettingType =
  | "Boolean"
  | "List<Block>"
  | "Integer"
  | "Double"
  | "List<Item>"
  | "Map<Block, List<Block>>"
  | "List<String>"
  | "Float"
  | "Long"
  | "String"
  | "Vec3i"
  | "Rotation"
  | "Mirror"
  | "Consumer<Component>"
  | "BiConsumer<String, Boolean>"
  | "BiConsumer<Component, Component>"
  | "Color"
  | "Block"
  | "Item";

export type SchematicRotation = 'NONE' | 'CLOCKWISE_90' | 'CLOCKWISE_180' | 'COUNTERCLOCKWISE_90'
export type SchematicMirror = 'NONE' | 'LEFT_RIGHT' | 'FRONT_BACK'

/** Mirrors java.awt.Color immutable RGB value. */
export class Color {
  static readonly RED = new Color(255, 0, 0)
  static readonly MAGENTA = new Color(255, 0, 255)
  static readonly GREEN = new Color(0, 255, 0)
  static readonly BLUE = new Color(0, 0, 255)
  static readonly CYAN = new Color(0, 255, 255)
  static readonly BLACK = new Color(0, 0, 0)
  static readonly ORANGE = new Color(255, 200, 0)

  constructor (readonly r: number, readonly g: number, readonly b: number) {
    if (![r, g, b].every(c => Number.isInteger(c) && c >= 0 && c <= 255)) {
      throw new RangeError(`Color parameter outside of expected range: ${r},${g},${b}`)
    }
  }

  getRed (): number { return this.r }
  getGreen (): number { return this.g }
  getBlue (): number { return this.b }
  toString (): string { return `${this.r},${this.g},${this.b}` }
}

/** Mirrors net.minecraft.core.Vec3i for the settings that use it (buildRepeat). */
export class Vec3i {
  constructor (readonly x: number, readonly y: number, readonly z: number) {}
  getX (): number { return this.x }
  getY (): number { return this.y }
  getZ (): number { return this.z }
  toString (): string { return `${this.x},${this.y},${this.z}` }
}

export interface SettingOptions<T> {
  validator?: (v: T) => boolean
  consumer?: (v: T) => void
  javaOnly?: boolean
}

const settingNames = new WeakMap<Setting<unknown>, string>()
const settingTypes = new WeakMap<Setting<unknown>, SettingType>()

function inferSettingType (value: unknown): SettingType {
  if (typeof value === 'boolean') return 'Boolean'
  if (typeof value === 'number') return Number.isInteger(value) ? 'Integer' : 'Double'
  if (typeof value === 'string') return 'String'
  if (Array.isArray(value)) return 'List<String>'
  if (value instanceof Map) return 'Map<Block, List<Block>>'
  if (value instanceof Color) return 'Color'
  if (value instanceof Vec3i) return 'Vec3i'
  if (typeof value === 'function') return 'Consumer<Component>'
  return 'String'
}

export class Setting<T> {
  private _value: T
  readonly defaultValue: T
  readonly description: string
  // Stored as unknown-typed functions so Setting<T> stays assignable to Setting<unknown>.
  private readonly _validator?: (v: unknown) => boolean
  private readonly _consumer?: (v: unknown) => void
  private readonly _javaOnly: boolean

  constructor (value: T, description = '', opts: SettingOptions<T> = {}) {
    if (value === null || value === undefined) {
      throw new Error('Cannot determine value type class from null')
    }
    this._value = value
    this.defaultValue = value
    this.description = description
    this._validator = opts.validator as ((v: unknown) => boolean) | undefined
    this._consumer = opts.consumer as ((v: unknown) => void) | undefined
    this._javaOnly = opts.javaOnly ?? false
  }

  get value (): T {
    return this._value
  }

  set value (newValue: T) {
    if (this._validator && !this._validator(newValue)) {
      throw new Error(`Invalid value for setting ${this.getName() || '<unnamed>'}: ${String(newValue)}`)
    }
    this._value = newValue
    if (this._consumer) {
      this._consumer(newValue)
    }
  }

  /** Deprecated upstream; use .value directly. */
  get (): T { return this._value }

  getName (): string {
    return settingNames.get(this as Setting<unknown>) ?? ''
  }

  getType (): SettingType {
    return settingTypes.get(this as Setting<unknown>) ?? inferSettingType(this.defaultValue)
  }

  isJavaOnly (): boolean {
    return this._javaOnly
  }

  /** Reset this setting to its default value. */
  reset (): void {
    this.value = this.defaultValue
  }

  toString (): string {
    return SettingsUtil.settingToString(this as Setting<unknown>)
  }
}

function define<T> (type: SettingType, value: T, description: string, opts?: SettingOptions<T>): Setting<T> {
  const setting = new Setting(value, description, opts)
  settingTypes.set(setting as Setting<unknown>, type)
  return setting
}

/**
 * Baritone's settings. Settings apply to all Baritone instances.
 *
 * @author leijurv
 */
export class Settings {
  /** Allow Baritone to break blocks */
  public readonly allowBreak: Setting<boolean> = define<boolean>("Boolean", true, "Allow Baritone to break blocks")
  /** Blocks that baritone will be allowed to break even with allowBreak set to false */
  public readonly allowBreakAnyway: Setting<string[]> = define<string[]>("List<Block>", [], "Blocks that baritone will be allowed to break even with allowBreak set to false")
  /** Allow Baritone to sprint */
  public readonly allowSprint: Setting<boolean> = define<boolean>("Boolean", true, "Allow Baritone to sprint")
  /** Allow Baritone to place blocks */
  public readonly allowPlace: Setting<boolean> = define<boolean>("Boolean", true, "Allow Baritone to place blocks")
  /** Allow Baritone to place blocks in fluid source blocks */
  public readonly allowPlaceInFluidsSource: Setting<boolean> = define<boolean>("Boolean", true, "Allow Baritone to place blocks in fluid source blocks")
  /** Allow Baritone to place blocks in flowing fluid */
  public readonly allowPlaceInFluidsFlow: Setting<boolean> = define<boolean>("Boolean", true, "Allow Baritone to place blocks in flowing fluid")
  /** Allow Baritone to move items in your inventory to your hotbar */
  public readonly allowInventory: Setting<boolean> = define<boolean>("Boolean", false, "Allow Baritone to move items in your inventory to your hotbar")
  /** Wait this many ticks between InventoryBehavior moving inventory items */
  public readonly ticksBetweenInventoryMoves: Setting<number> = define<number>("Integer", 1, "Wait this many ticks between InventoryBehavior moving inventory items")
  /** Come to a halt before doing any inventory moves. Intended for anticheat such as 2b2t */
  public readonly inventoryMoveOnlyIfStationary: Setting<boolean> = define<boolean>("Boolean", false, "Come to a halt before doing any inventory moves. Intended for anticheat such as 2b2t")
  /** Disable baritone's auto-tool at runtime, but still assume that another mod will provide auto tool functionality
<p>
Specifically, path calculation will still assume that an auto tool will run at execution time, even though
Baritone itself will not do that. */
  public readonly assumeExternalAutoTool: Setting<boolean> = define<boolean>("Boolean", false, "Disable baritone's auto-tool at runtime, but still assume that another mod will provide auto tool functionality\n<p>\nSpecifically, path calculation will still assume that an auto tool will run at execution time, even though\nBaritone itself will not do that.")
  /** Automatically select the best available tool */
  public readonly autoTool: Setting<boolean> = define<boolean>("Boolean", true, "Automatically select the best available tool")
  /** It doesn't actually take twenty ticks to place a block, this cost is so high
because we want to generally conserve blocks which might be limited.
<p>
Decrease to make Baritone more often consider paths that would require placing blocks */
  public readonly blockPlacementPenalty: Setting<number> = define<number>("Double", 20, "It doesn't actually take twenty ticks to place a block, this cost is so high\nbecause we want to generally conserve blocks which might be limited.\n<p>\nDecrease to make Baritone more often consider paths that would require placing blocks")
  /** This is just a tiebreaker to make it less likely to break blocks if it can avoid it.
For example, fire has a break cost of 0, this makes it nonzero, so all else being equal
it will take an otherwise equivalent route that doesn't require it to put out fire. */
  public readonly blockBreakAdditionalPenalty: Setting<number> = define<number>("Double", 2, "This is just a tiebreaker to make it less likely to break blocks if it can avoid it.\nFor example, fire has a break cost of 0, this makes it nonzero, so all else being equal\nit will take an otherwise equivalent route that doesn't require it to put out fire.")
  /** Additional penalty for hitting the space bar (ascend, diagonal ascend, pillar, or parkour) because it uses hunger */
  public readonly jumpPenalty: Setting<number> = define<number>("Double", 2, "Additional penalty for hitting the space bar (ascend, diagonal ascend, pillar, or parkour) because it uses hunger")
  /** Walking on water uses up hunger really quick, so penalize it */
  public readonly walkOnWaterOnePenalty: Setting<number> = define<number>("Double", 3, "Walking on water uses up hunger really quick, so penalize it")
  /** Additional path cost for any movement that enters, stays in, or leaves a water block.
0 preserves upstream behavior. Set it very high (e.g. 1000000) to strongly prefer dry routes while still allowing water when no dry route exists.
Values above 500000 are capped to 500000 so one penalized movement stays below the COST_INF sentinel. */
  public readonly waterPathCost: Setting<number> = define<number>("Double", 0, "Additional path cost for any movement that enters, stays in, or leaves a water block.\n0 preserves upstream behavior. Set it very high (e.g. 1000000) to strongly prefer dry routes while still allowing water when no dry route exists.\nValues above 500000 are capped to 500000 so one penalized movement stays below the COST_INF sentinel.")
  /** Don't allow breaking blocks next to liquids.
<p>
Enable if you have mods adding custom fluid physics. */
  public readonly strictLiquidCheck: Setting<boolean> = define<boolean>("Boolean", false, "Don't allow breaking blocks next to liquids.\n<p>\nEnable if you have mods adding custom fluid physics.")
  /** Allow Baritone to fall arbitrary distances and place a water bucket beneath it.
Reliability: questionable. */
  public readonly allowWaterBucketFall: Setting<boolean> = define<boolean>("Boolean", true, "Allow Baritone to fall arbitrary distances and place a water bucket beneath it.\nReliability: questionable.")
  /** Allow Baritone to assume it can walk on still water just like any other block.
This functionality is assumed to be provided by a separate library that might have imported Baritone.
<p>
Note: This will prevent some usage of the frostwalker enchantment, like pillaring up from water. */
  public readonly assumeWalkOnWater: Setting<boolean> = define<boolean>("Boolean", false, "Allow Baritone to assume it can walk on still water just like any other block.\nThis functionality is assumed to be provided by a separate library that might have imported Baritone.\n<p>\nNote: This will prevent some usage of the frostwalker enchantment, like pillaring up from water.")
  /** If you have Fire Resistance and Jesus then I guess you could turn this on lol */
  public readonly assumeWalkOnLava: Setting<boolean> = define<boolean>("Boolean", false, "If you have Fire Resistance and Jesus then I guess you could turn this on lol")
  /** Assume step functionality; don't jump on an Ascend. */
  public readonly assumeStep: Setting<boolean> = define<boolean>("Boolean", false, "Assume step functionality; don't jump on an Ascend.")
  /** Assume safe walk functionality; don't sneak on a backplace traverse.
<p>
Warning: if you do something janky like sneak-backplace from an ender chest, if this is true
it won't sneak right click, it'll just right click, which means it'll open the chest instead of placing
against it. That's why this defaults to off. */
  public readonly assumeSafeWalk: Setting<boolean> = define<boolean>("Boolean", false, "Assume safe walk functionality; don't sneak on a backplace traverse.\n<p>\nWarning: if you do something janky like sneak-backplace from an ender chest, if this is true\nit won't sneak right click, it'll just right click, which means it'll open the chest instead of placing\nagainst it. That's why this defaults to off.")
  /** If true, parkour is allowed to make jumps when standing on blocks at the maximum height, so player feet is y=256
<p>
Defaults to false because this fails on constantiam. Please let me know if this is ever disabled. Please. */
  public readonly allowJumpAtBuildLimit: Setting<boolean> = define<boolean>("Boolean", false, "If true, parkour is allowed to make jumps when standing on blocks at the maximum height, so player feet is y=256\n<p>\nDefaults to false because this fails on constantiam. Please let me know if this is ever disabled. Please.")
  /** Just here so mods that use the API don't break. Does nothing. */
  public readonly allowJumpAt256: Setting<boolean> = define<boolean>("Boolean", false, "Just here so mods that use the API don't break. Does nothing.", { javaOnly: true })
  /** This should be monetized it's so good
<p>
Defaults to true, but only actually takes effect if allowParkour is also true */
  public readonly allowParkourAscend: Setting<boolean> = define<boolean>("Boolean", true, "This should be monetized it's so good\n<p>\nDefaults to true, but only actually takes effect if allowParkour is also true")
  /** Allow descending diagonally
<p>
Safer than allowParkour yet still slightly unsafe, can make contact with unchecked adjacent blocks, so it's unsafe in the nether.
<p>
For a generic "take some risks" mode I'd turn on this one, parkour, and parkour place. */
  public readonly allowDiagonalDescend: Setting<boolean> = define<boolean>("Boolean", false, "Allow descending diagonally\n<p>\nSafer than allowParkour yet still slightly unsafe, can make contact with unchecked adjacent blocks, so it's unsafe in the nether.\n<p>\nFor a generic \"take some risks\" mode I'd turn on this one, parkour, and parkour place.")
  /** Allow diagonal ascending
<p>
Actually pretty safe, much safer than diagonal descend tbh */
  public readonly allowDiagonalAscend: Setting<boolean> = define<boolean>("Boolean", false, "Allow diagonal ascending\n<p>\nActually pretty safe, much safer than diagonal descend tbh")
  /** Allow mining the block directly beneath its feet
<p>
Turn this off to force it to make more staircases and less shafts */
  public readonly allowDownward: Setting<boolean> = define<boolean>("Boolean", true, "Allow mining the block directly beneath its feet\n<p>\nTurn this off to force it to make more staircases and less shafts")
  /** Blocks that Baritone is allowed to place (as throwaway, for sneak bridging, pillaring, etc.) */
  public readonly acceptableThrowawayItems: Setting<string[]> = define<string[]>("List<Item>", ['dirt', 'cobblestone', 'netherrack', 'stone'], "Blocks that Baritone is allowed to place (as throwaway, for sneak bridging, pillaring, etc.)")
  /** Blocks that Baritone will attempt to avoid (Used in avoidance) */
  public readonly blocksToAvoid: Setting<string[]> = define<string[]>("List<Block>", ['tripwire'], "Blocks that Baritone will attempt to avoid (Used in avoidance)")
  /** Blocks that Baritone is not allowed to break */
  public readonly blocksToDisallowBreaking: Setting<string[]> = define<string[]>("List<Block>", [], "Blocks that Baritone is not allowed to break")
  /** blocks that baritone shouldn't break, but can if it needs to. */
  public readonly blocksToAvoidBreaking: Setting<string[]> = define<string[]>("List<Block>", ['crafting_table', 'furnace', 'chest', 'trapped_chest'], "blocks that baritone shouldn't break, but can if it needs to.")
  /** this multiplies the break speed, if set above 1 it's "encourage breaking" instead */
  public readonly avoidBreakingMultiplier: Setting<number> = define<number>("Double", 0.1, "this multiplies the break speed, if set above 1 it's \"encourage breaking\" instead")
  /** A list of blocks to be treated as if they're air.
<p>
If a schematic asks for air at a certain position, and that position currently contains a block on this list, it will be treated as correct. */
  public readonly buildIgnoreBlocks: Setting<string[]> = define<string[]>("List<Block>", [], "A list of blocks to be treated as if they're air.\n<p>\nIf a schematic asks for air at a certain position, and that position currently contains a block on this list, it will be treated as correct.")
  /** A list of blocks to be treated as correct.
<p>
If a schematic asks for any block on this list at a certain position, it will be treated as correct, regardless of what it currently is. */
  public readonly buildSkipBlocks: Setting<string[]> = define<string[]>("List<Block>", [], "A list of blocks to be treated as correct.\n<p>\nIf a schematic asks for any block on this list at a certain position, it will be treated as correct, regardless of what it currently is.")
  /** A mapping of blocks to blocks treated as correct in their position
<p>
If a schematic asks for a block on this mapping, all blocks on the mapped list will be accepted at that location as well
<p>
Syntax same as {@link #buildSubstitutes} */
  public readonly buildValidSubstitutes: Setting<Map<string, string[]>> = define<Map<string, string[]>>("Map<Block, List<Block>>", new Map(), "A mapping of blocks to blocks treated as correct in their position\n<p>\nIf a schematic asks for a block on this mapping, all blocks on the mapped list will be accepted at that location as well\n<p>\nSyntax same as {@link #buildSubstitutes}")
  /** A mapping of blocks to blocks to be built instead
<p>
If a schematic asks for a block on this mapping, Baritone will place the first placeable block in the mapped list
<p>
Usage Syntax:
<pre>
     sourceblockA->blockToSubstituteA1,blockToSubstituteA2,...blockToSubstituteAN,sourceBlockB->blockToSubstituteB1,blockToSubstituteB2,...blockToSubstituteBN,...sourceBlockX->blockToSubstituteX1,blockToSubstituteX2...blockToSubstituteXN
</pre>
Example:
<pre>
    stone->cobblestone,andesite,oak_planks->birch_planks,acacia_planks,glass
</pre> */
  public readonly buildSubstitutes: Setting<Map<string, string[]>> = define<Map<string, string[]>>("Map<Block, List<Block>>", new Map(), "A mapping of blocks to blocks to be built instead\n<p>\nIf a schematic asks for a block on this mapping, Baritone will place the first placeable block in the mapped list\n<p>\nUsage Syntax:\n<pre>\n     sourceblockA->blockToSubstituteA1,blockToSubstituteA2,...blockToSubstituteAN,sourceBlockB->blockToSubstituteB1,blockToSubstituteB2,...blockToSubstituteBN,...sourceBlockX->blockToSubstituteX1,blockToSubstituteX2...blockToSubstituteXN\n</pre>\nExample:\n<pre>\n    stone->cobblestone,andesite,oak_planks->birch_planks,acacia_planks,glass\n</pre>")
  /** A list of blocks to become air
<p>
If a schematic asks for a block on this list, only air will be accepted at that location (and nothing on buildIgnoreBlocks) */
  public readonly okIfAir: Setting<string[]> = define<string[]>("List<Block>", [], "A list of blocks to become air\n<p>\nIf a schematic asks for a block on this list, only air will be accepted at that location (and nothing on buildIgnoreBlocks)")
  /** If this is true, the builder will treat all non-air blocks as correct. It will only place new blocks. */
  public readonly buildIgnoreExisting: Setting<boolean> = define<boolean>("Boolean", false, "If this is true, the builder will treat all non-air blocks as correct. It will only place new blocks.")
  /** If this is true, the builder will ignore directionality of certain blocks like glazed terracotta. */
  public readonly buildIgnoreDirection: Setting<boolean> = define<boolean>("Boolean", false, "If this is true, the builder will ignore directionality of certain blocks like glazed terracotta.")
  /** A list of names of block properties the builder will ignore. */
  public readonly buildIgnoreProperties: Setting<string[]> = define<string[]>("List<String>", [], "A list of names of block properties the builder will ignore.")
  /** If this setting is true, Baritone will never break a block that is adjacent to an unsupported falling block.
<p>
I.E. it will never trigger cascading sand / gravel falls */
  public readonly avoidUpdatingFallingBlocks: Setting<boolean> = define<boolean>("Boolean", true, "If this setting is true, Baritone will never break a block that is adjacent to an unsupported falling block.\n<p>\nI.E. it will never trigger cascading sand / gravel falls")
  /** Enables some more advanced vine features. They're honestly just gimmicks and won't ever be needed in real
pathing scenarios. And they can cause Baritone to get trapped indefinitely in a strange scenario.
<p>
Almost never turn this on lol */
  public readonly allowVines: Setting<boolean> = define<boolean>("Boolean", false, "Enables some more advanced vine features. They're honestly just gimmicks and won't ever be needed in real\npathing scenarios. And they can cause Baritone to get trapped indefinitely in a strange scenario.\n<p>\nAlmost never turn this on lol")
  /** Slab behavior is complicated, disable this for higher path reliability. Leave enabled if you have bottom slabs
everywhere in your base. */
  public readonly allowWalkOnBottomSlab: Setting<boolean> = define<boolean>("Boolean", true, "Slab behavior is complicated, disable this for higher path reliability. Leave enabled if you have bottom slabs\neverywhere in your base.")
  /** You know what it is
<p>
But it's very unreliable and falls off when cornering like all the time so.
<p>
It also overshoots the landing pretty much always (making contact with the next block over), so be careful */
  public readonly allowParkour: Setting<boolean> = define<boolean>("Boolean", false, "You know what it is\n<p>\nBut it's very unreliable and falls off when cornering like all the time so.\n<p>\nIt also overshoots the landing pretty much always (making contact with the next block over), so be careful")
  /** Actually pretty reliable.
<p>
Doesn't make it any more dangerous compared to just normal allowParkour th */
  public readonly allowParkourPlace: Setting<boolean> = define<boolean>("Boolean", false, "Actually pretty reliable.\n<p>\nDoesn't make it any more dangerous compared to just normal allowParkour th")
  /** For example, if you have Mining Fatigue or Haste, adjust the costs of breaking blocks accordingly. */
  public readonly considerPotionEffects: Setting<boolean> = define<boolean>("Boolean", true, "For example, if you have Mining Fatigue or Haste, adjust the costs of breaking blocks accordingly.")
  /** Sprint and jump a block early on ascends wherever possible */
  public readonly sprintAscends: Setting<boolean> = define<boolean>("Boolean", true, "Sprint and jump a block early on ascends wherever possible")
  /** Sprint jump in 1x2 corridors and whenever walking under a low ceiling, bonking our head on it.
<p>
The sprint jump speed boost applies before we hit the ceiling, making this faster than just sprinting. */
  public readonly headHitters: Setting<boolean> = define<boolean>("Boolean", false, "Sprint jump in 1x2 corridors and whenever walking under a low ceiling, bonking our head on it.\n<p>\nThe sprint jump speed boost applies before we hit the ceiling, making this faster than just sprinting.")
  /** Also sprint jump under low ceilings on flat diagonal movements when {@link #headHitters} is enabled.
Enabled by default. Disable this to limit head hitters to straight movements. */
  public readonly headHittersDiagonal: Setting<boolean> = define<boolean>("Boolean", true, "Also sprint jump under low ceilings on flat diagonal movements when {@link #headHitters} is enabled.\nEnabled by default. Disable this to limit head hitters to straight movements.")
  /** Sprint jump along straight stretches of path, up single block steps and down small hills. Every jump is simulated
first and only happens if it lands back on the path without fall damage. */
  public readonly sprintJumping: Setting<boolean> = define<boolean>("Boolean", false, "Sprint jump along straight stretches of path, up single block steps and down small hills. Every jump is simulated\nfirst and only happens if it lands back on the path without fall damage.")
  /** Also sprint jump along flat diagonal stretches of path when {@link #sprintJumping} is enabled. */
  public readonly sprintJumpingDiagonals: Setting<boolean> = define<boolean>("Boolean", true, "Also sprint jump along flat diagonal stretches of path when {@link #sprintJumping} is enabled.")
  /** If we overshoot a traverse and end up one block beyond the destination, mark it as successful anyway.
<p>
This helps with speed exceeding 20m/s */
  public readonly overshootTraverse: Setting<boolean> = define<boolean>("Boolean", true, "If we overshoot a traverse and end up one block beyond the destination, mark it as successful anyway.\n<p>\nThis helps with speed exceeding 20m/s")
  /** When breaking blocks for a movement, wait until all falling blocks have settled before continuing */
  public readonly pauseMiningForFallingBlocks: Setting<boolean> = define<boolean>("Boolean", true, "When breaking blocks for a movement, wait until all falling blocks have settled before continuing")
  /** How many ticks between right clicks are allowed. Default in game is 4 */
  public readonly rightClickSpeed: Setting<number> = define<number>("Integer", 4, "How many ticks between right clicks are allowed. Default in game is 4")
  /** How many degrees to randomize the yaw every tick. Set to 0 to disable */
  public readonly randomLooking113: Setting<number> = define<number>("Double", 2, "How many degrees to randomize the yaw every tick. Set to 0 to disable")
  /** Block reach distance */
  public readonly blockReachDistance: Setting<number> = define<number>("Float", 4.5, "Block reach distance")
  /** How many ticks between breaking a block and starting to break the next block. Default in game is 6 ticks.
Values under 1 will be clamped. The delay only applies to non-instant (1-tick) breaks. */
  public readonly blockBreakSpeed: Setting<number> = define<number>("Integer", 6, "How many ticks between breaking a block and starting to break the next block. Default in game is 6 ticks.\nValues under 1 will be clamped. The delay only applies to non-instant (1-tick) breaks.")
  /** How many degrees to randomize the pitch and yaw every tick. Set to 0 to disable */
  public readonly randomLooking: Setting<number> = define<number>("Double", 0.01, "How many degrees to randomize the pitch and yaw every tick. Set to 0 to disable")
  /** This is the big A* setting.
As long as your cost heuristic is an *underestimate*, it's guaranteed to find you the best path.
3.5 is always an underestimate, even if you are sprinting.
If you're walking only (with allowSprint off) 4.6 is safe.
Any value below 3.5 is never worth it. It's just more computation to find the same path, guaranteed.
(specifically, it needs to be strictly slightly less than ActionCosts.WALK_ONE_BLOCK_COST, which is about 3.56)
<p>
Setting it at 3.57 or above with sprinting, or to 4.64 or above without sprinting, will result in
faster computation, at the cost of a suboptimal path. Any value above the walk / sprint cost will result
in it going straight at its goal, and not investigating alternatives, because the combined cost / heuristic
metric gets better and better with each block, instead of slightly worse.
<p>
Finding the optimal path is worth it, so it's the default. */
  public readonly costHeuristic: Setting<number> = define<number>("Double", 3.563, "This is the big A* setting.\nAs long as your cost heuristic is an *underestimate*, it's guaranteed to find you the best path.\n3.5 is always an underestimate, even if you are sprinting.\nIf you're walking only (with allowSprint off) 4.6 is safe.\nAny value below 3.5 is never worth it. It's just more computation to find the same path, guaranteed.\n(specifically, it needs to be strictly slightly less than ActionCosts.WALK_ONE_BLOCK_COST, which is about 3.56)\n<p>\nSetting it at 3.57 or above with sprinting, or to 4.64 or above without sprinting, will result in\nfaster computation, at the cost of a suboptimal path. Any value above the walk / sprint cost will result\nin it going straight at its goal, and not investigating alternatives, because the combined cost / heuristic\nmetric gets better and better with each block, instead of slightly worse.\n<p>\nFinding the optimal path is worth it, so it's the default.")
  /** The maximum number of times it will fetch outside loaded or cached chunks before assuming that
pathing has reached the end of the known area, and should therefore stop. */
  public readonly pathingMaxChunkBorderFetch: Setting<number> = define<number>("Integer", 50, "The maximum number of times it will fetch outside loaded or cached chunks before assuming that\npathing has reached the end of the known area, and should therefore stop.")
  /** Set to 1.0 to effectively disable this feature

@see <a href="https://github.com/cabaletta/baritone/issues/18">Issue #18</a> */
  public readonly backtrackCostFavoringCoefficient: Setting<number> = define<number>("Double", 0.5, "Set to 1.0 to effectively disable this feature\n\n@see <a href=\"https://github.com/cabaletta/baritone/issues/18\">Issue #18</a>")
  /** Toggle the following 4 settings
<p>
They have a noticeable performance impact, so they default off
<p>
Specifically, building up the avoidance map on the main thread before pathing starts actually takes a noticeable
amount of time, especially when there are a lot of mobs around, and your game jitters for like 200ms while doing so */
  public readonly avoidance: Setting<boolean> = define<boolean>("Boolean", false, "Toggle the following 4 settings\n<p>\nThey have a noticeable performance impact, so they default off\n<p>\nSpecifically, building up the avoidance map on the main thread before pathing starts actually takes a noticeable\namount of time, especially when there are a lot of mobs around, and your game jitters for like 200ms while doing so")
  /** Set to 1.0 to effectively disable this feature
<p>
Set below 1.0 to go out of your way to walk near mob spawners */
  public readonly mobSpawnerAvoidanceCoefficient: Setting<number> = define<number>("Double", 2, "Set to 1.0 to effectively disable this feature\n<p>\nSet below 1.0 to go out of your way to walk near mob spawners")
  /** Distance to avoid mob spawners. */
  public readonly mobSpawnerAvoidanceRadius: Setting<number> = define<number>("Integer", 16, "Distance to avoid mob spawners.")
  /** Set to 1.0 to effectively disable this feature
<p>
Set below 1.0 to go out of your way to walk near mobs */
  public readonly mobAvoidanceCoefficient: Setting<number> = define<number>("Double", 1.5, "Set to 1.0 to effectively disable this feature\n<p>\nSet below 1.0 to go out of your way to walk near mobs")
  /** Distance to avoid mobs. */
  public readonly mobAvoidanceRadius: Setting<number> = define<number>("Integer", 8, "Distance to avoid mobs.")
  /** When running a goto towards a container block (chest, ender chest, furnace, etc),
right click and open it once you arrive. */
  public readonly rightClickContainerOnArrival: Setting<boolean> = define<boolean>("Boolean", true, "When running a goto towards a container block (chest, ender chest, furnace, etc),\nright click and open it once you arrive.")
  /** When running a goto towards a nether portal block, walk all the way into the portal
instead of stopping one block before. */
  public readonly enterPortal: Setting<boolean> = define<boolean>("Boolean", true, "When running a goto towards a nether portal block, walk all the way into the portal\ninstead of stopping one block before.")
  /** Don't repropagate cost improvements below 0.01 ticks. They're all just floating point inaccuracies,
and there's no point. */
  public readonly minimumImprovementRepropagation: Setting<boolean> = define<boolean>("Boolean", true, "Don't repropagate cost improvements below 0.01 ticks. They're all just floating point inaccuracies,\nand there's no point.")
  /** After calculating a path (potentially through cached chunks), artificially cut it off to just the part that is
entirely within currently loaded chunks. Improves path safety because cached chunks are heavily simplified.
<p>
This is much safer to leave off now, and makes pathing more efficient. More explanation in the issue.

@see <a href="https://github.com/cabaletta/baritone/issues/114">Issue #114</a> */
  public readonly cutoffAtLoadBoundary: Setting<boolean> = define<boolean>("Boolean", false, "After calculating a path (potentially through cached chunks), artificially cut it off to just the part that is\nentirely within currently loaded chunks. Improves path safety because cached chunks are heavily simplified.\n<p>\nThis is much safer to leave off now, and makes pathing more efficient. More explanation in the issue.\n\n@see <a href=\"https://github.com/cabaletta/baritone/issues/114\">Issue #114</a>")
  /** If a movement's cost increases by more than this amount between calculation and execution (due to changes
in the environment / world), cancel and recalculate */
  public readonly maxCostIncrease: Setting<number> = define<number>("Double", 10, "If a movement's cost increases by more than this amount between calculation and execution (due to changes\nin the environment / world), cancel and recalculate")
  /** Stop 5 movements before anything that made the path COST_INF.
For example, if lava has spread across the path, don't walk right up to it then recalculate, it might
still be spreading lol */
  public readonly costVerificationLookahead: Setting<number> = define<number>("Integer", 5, "Stop 5 movements before anything that made the path COST_INF.\nFor example, if lava has spread across the path, don't walk right up to it then recalculate, it might\nstill be spreading lol")
  /** Static cutoff factor. 0.9 means cut off the last 10% of all paths, regardless of chunk load state */
  public readonly pathCutoffFactor: Setting<number> = define<number>("Double", 0.9, "Static cutoff factor. 0.9 means cut off the last 10% of all paths, regardless of chunk load state")
  /** Only apply static cutoff for paths of at least this length (in terms of number of movements) */
  public readonly pathCutoffMinimumLength: Setting<number> = define<number>("Integer", 30, "Only apply static cutoff for paths of at least this length (in terms of number of movements)")
  /** Start planning the next path once the remaining movements tick estimates sum up to less than this value */
  public readonly planningTickLookahead: Setting<number> = define<number>("Integer", 150, "Start planning the next path once the remaining movements tick estimates sum up to less than this value")
  /** Default size of the Long2ObjectOpenHashMap used in pathing */
  public readonly pathingMapDefaultSize: Setting<number> = define<number>("Integer", 1024, "Default size of the Long2ObjectOpenHashMap used in pathing")
  /** Load factor coefficient for the Long2ObjectOpenHashMap used in pathing
<p>
Decrease for faster map operations, but higher memory usage */
  public readonly pathingMapLoadFactor: Setting<number> = define<number>("Float", 0.75, "Load factor coefficient for the Long2ObjectOpenHashMap used in pathing\n<p>\nDecrease for faster map operations, but higher memory usage")
  /** How far are you allowed to fall onto solid ground (without a water bucket)?
3 won't deal any damage. But if you just want to get down the mountain quickly and you have
Feather Falling IV, you might set it a bit higher, like 4 or 5. */
  public readonly maxFallHeightNoWater: Setting<number> = define<number>("Integer", 3, "How far are you allowed to fall onto solid ground (without a water bucket)?\n3 won't deal any damage. But if you just want to get down the mountain quickly and you have\nFeather Falling IV, you might set it a bit higher, like 4 or 5.")
  /** How far are you allowed to fall onto solid ground (with a water bucket)?
It's not that reliable, so I've set it below what would kill an unarmored player (23) */
  public readonly maxFallHeightBucket: Setting<number> = define<number>("Integer", 20, "How far are you allowed to fall onto solid ground (with a water bucket)?\nIt's not that reliable, so I've set it below what would kill an unarmored player (23)")
  /** Is it okay to sprint through a descend followed by a diagonal?
The player overshoots the landing, but not enough to fall off. And the diagonal ensures that there isn't
lava or anything that's !canWalkInto in that space, so it's technically safe, just a little sketchy.
<p>
Note: this is *not* related to the allowDiagonalDescend setting, that is a completely different thing. */
  public readonly allowOvershootDiagonalDescend: Setting<boolean> = define<boolean>("Boolean", true, "Is it okay to sprint through a descend followed by a diagonal?\nThe player overshoots the landing, but not enough to fall off. And the diagonal ensures that there isn't\nlava or anything that's !canWalkInto in that space, so it's technically safe, just a little sketchy.\n<p>\nNote: this is *not* related to the allowDiagonalDescend setting, that is a completely different thing.")
  /** If your goal is a GoalBlock in an unloaded chunk, assume it's far enough away that the Y coord
doesn't matter yet, and replace it with a GoalXZ to the same place before calculating a path.
Once a segment ends within chunk load range of the GoalBlock, it will go back to normal behavior
of considering the Y coord. The reasoning is that if your X and Z are 10,000 blocks away,
your Y coordinate's accuracy doesn't matter at all until you get much much closer. */
  public readonly simplifyUnloadedYCoord: Setting<boolean> = define<boolean>("Boolean", true, "If your goal is a GoalBlock in an unloaded chunk, assume it's far enough away that the Y coord\ndoesn't matter yet, and replace it with a GoalXZ to the same place before calculating a path.\nOnce a segment ends within chunk load range of the GoalBlock, it will go back to normal behavior\nof considering the Y coord. The reasoning is that if your X and Z are 10,000 blocks away,\nyour Y coordinate's accuracy doesn't matter at all until you get much much closer.")
  /** Whenever a block changes, repack the whole chunk that it's in */
  public readonly repackOnAnyBlockChange: Setting<boolean> = define<boolean>("Boolean", true, "Whenever a block changes, repack the whole chunk that it's in")
  /** If a movement takes this many ticks more than its initial cost estimate, cancel it */
  public readonly movementTimeoutTicks: Setting<number> = define<number>("Integer", 100, "If a movement takes this many ticks more than its initial cost estimate, cancel it")
  /** Pathing ends after this amount of time, but only if a path has been found
<p>
If no valid path (length above the minimum) has been found, pathing continues up until the failure timeout */
  public readonly primaryTimeoutMS: Setting<number> = define<number>("Long", 500, "Pathing ends after this amount of time, but only if a path has been found\n<p>\nIf no valid path (length above the minimum) has been found, pathing continues up until the failure timeout")
  /** Pathing can never take longer than this, even if that means failing to find any path at all */
  public readonly failureTimeoutMS: Setting<number> = define<number>("Long", 2000, "Pathing can never take longer than this, even if that means failing to find any path at all")
  /** Planning ahead while executing a segment ends after this amount of time, but only if a path has been found
<p>
If no valid path (length above the minimum) has been found, pathing continues up until the failure timeout */
  public readonly planAheadPrimaryTimeoutMS: Setting<number> = define<number>("Long", 4000, "Planning ahead while executing a segment ends after this amount of time, but only if a path has been found\n<p>\nIf no valid path (length above the minimum) has been found, pathing continues up until the failure timeout")
  /** Planning ahead while executing a segment can never take longer than this, even if that means failing to find any path at all */
  public readonly planAheadFailureTimeoutMS: Setting<number> = define<number>("Long", 5000, "Planning ahead while executing a segment can never take longer than this, even if that means failing to find any path at all")
  /** For debugging, consider nodes much much slower */
  public readonly slowPath: Setting<boolean> = define<boolean>("Boolean", false, "For debugging, consider nodes much much slower")
  /** Milliseconds between each node */
  public readonly slowPathTimeDelayMS: Setting<number> = define<number>("Long", 100, "Milliseconds between each node")
  /** The alternative timeout number when slowPath is on */
  public readonly slowPathTimeoutMS: Setting<number> = define<number>("Long", 40000, "The alternative timeout number when slowPath is on")
  /** allows baritone to save bed waypoints when interacting with beds */
  public readonly doBedWaypoints: Setting<boolean> = define<boolean>("Boolean", true, "allows baritone to save bed waypoints when interacting with beds")
  /** allows baritone to save death waypoints */
  public readonly doDeathWaypoints: Setting<boolean> = define<boolean>("Boolean", true, "allows baritone to save death waypoints")
  /** The big one. Download all chunks in simplified 2-bit format and save them for better very-long-distance pathing. */
  public readonly chunkCaching: Setting<boolean> = define<boolean>("Boolean", true, "The big one. Download all chunks in simplified 2-bit format and save them for better very-long-distance pathing.")
  /** On save, delete from RAM any cached regions that are more than 1024 blocks away from the player
<p>
Temporarily disabled
<p>
Temporarily reenabled

@see <a href="https://github.com/cabaletta/baritone/issues/248">Issue #248</a> */
  public readonly pruneRegionsFromRAM: Setting<boolean> = define<boolean>("Boolean", true, "On save, delete from RAM any cached regions that are more than 1024 blocks away from the player\n<p>\nTemporarily disabled\n<p>\nTemporarily reenabled\n\n@see <a href=\"https://github.com/cabaletta/baritone/issues/248\">Issue #248</a>")
  /** The chunk packer queue can never grow to larger than this, if it does, the oldest chunks are discarded
<p>
The newest chunks are kept, so that if you're moving in a straight line quickly then stop, your immediate render distance is still included */
  public readonly chunkPackerQueueMaxSize: Setting<number> = define<number>("Integer", 2000, "The chunk packer queue can never grow to larger than this, if it does, the oldest chunks are discarded\n<p>\nThe newest chunks are kept, so that if you're moving in a straight line quickly then stop, your immediate render distance is still included")
  /** Fill in blocks behind you */
  public readonly backfill: Setting<boolean> = define<boolean>("Boolean", false, "Fill in blocks behind you")
  /** Shows popup message in the upper right corner, similarly to when you make an advancement */
  public readonly logAsToast: Setting<boolean> = define<boolean>("Boolean", false, "Shows popup message in the upper right corner, similarly to when you make an advancement")
  /** Print all the debug messages to chat */
  public readonly chatDebug: Setting<boolean> = define<boolean>("Boolean", false, "Print all the debug messages to chat")
  /** Allow chat based control of Baritone. Most likely should be disabled when Baritone is imported for use in
something else */
  public readonly chatControl: Setting<boolean> = define<boolean>("Boolean", true, "Allow chat based control of Baritone. Most likely should be disabled when Baritone is imported for use in\nsomething else")
  /** Some clients like Impact try to force chatControl to off, so here's a second setting to do it anyway */
  public readonly chatControlAnyway: Setting<boolean> = define<boolean>("Boolean", false, "Some clients like Impact try to force chatControl to off, so here's a second setting to do it anyway")
  /** Render the path */
  public readonly renderPath: Setting<boolean> = define<boolean>("Boolean", true, "Render the path")
  /** Render the path as a line instead of a frickin thingy */
  public readonly renderPathAsLine: Setting<boolean> = define<boolean>("Boolean", false, "Render the path as a line instead of a frickin thingy")
  /** Render the goal */
  public readonly renderGoal: Setting<boolean> = define<boolean>("Boolean", true, "Render the goal")
  /** Render the goal as a sick animated thingy instead of just a box
(also controls animation of GoalXZ if {@link #renderGoalXZBeacon} is enabled) */
  public readonly renderGoalAnimated: Setting<boolean> = define<boolean>("Boolean", true, "Render the goal as a sick animated thingy instead of just a box\n(also controls animation of GoalXZ if {@link #renderGoalXZBeacon} is enabled)")
  /** Render selection boxes */
  public readonly renderSelectionBoxes: Setting<boolean> = define<boolean>("Boolean", true, "Render selection boxes")
  /** Ignore depth when rendering the goal */
  public readonly renderGoalIgnoreDepth: Setting<boolean> = define<boolean>("Boolean", true, "Ignore depth when rendering the goal")
  /** Renders X/Z type Goals with the vanilla beacon beam effect. Combining this with
{@link #renderGoalIgnoreDepth} will cause strange render clipping. */
  public readonly renderGoalXZBeacon: Setting<boolean> = define<boolean>("Boolean", false, "Renders X/Z type Goals with the vanilla beacon beam effect. Combining this with\n{@link #renderGoalIgnoreDepth} will cause strange render clipping.")
  /** Ignore depth when rendering the selection boxes (to break, to place, to walk into) */
  public readonly renderSelectionBoxesIgnoreDepth: Setting<boolean> = define<boolean>("Boolean", true, "Ignore depth when rendering the selection boxes (to break, to place, to walk into)")
  /** Ignore depth when rendering the path */
  public readonly renderPathIgnoreDepth: Setting<boolean> = define<boolean>("Boolean", true, "Ignore depth when rendering the path")
  /** Line width of the path when rendered, in pixels */
  public readonly pathRenderLineWidthPixels: Setting<number> = define<number>("Float", 5, "Line width of the path when rendered, in pixels")
  /** Line width of the goal when rendered, in pixels */
  public readonly goalRenderLineWidthPixels: Setting<number> = define<number>("Float", 3, "Line width of the goal when rendered, in pixels")
  /** Start fading out the path at 20 movements ahead, and stop rendering it entirely 30 movements ahead.
Improves FPS. */
  public readonly fadePath: Setting<boolean> = define<boolean>("Boolean", false, "Start fading out the path at 20 movements ahead, and stop rendering it entirely 30 movements ahead.\nImproves FPS.")
  /** Move without having to force the client-sided rotations */
  public readonly freeLook: Setting<boolean> = define<boolean>("Boolean", true, "Move without having to force the client-sided rotations")
  /** Break and place blocks without having to force the client-sided rotations. Requires {@link #freeLook}. */
  public readonly blockFreeLook: Setting<boolean> = define<boolean>("Boolean", false, "Break and place blocks without having to force the client-sided rotations. Requires {@link #freeLook}.")
  /** Automatically elytra fly without having to force the client-sided rotations. */
  public readonly elytraFreeLook: Setting<boolean> = define<boolean>("Boolean", true, "Automatically elytra fly without having to force the client-sided rotations.")
  /** Forces the client-sided yaw rotation to an average of the last {@link #smoothLookTicks} of server-sided rotations. */
  public readonly smoothLook: Setting<boolean> = define<boolean>("Boolean", false, "Forces the client-sided yaw rotation to an average of the last {@link #smoothLookTicks} of server-sided rotations.")
  /** Same as {@link #smoothLook} but for elytra flying. */
  public readonly elytraSmoothLook: Setting<boolean> = define<boolean>("Boolean", false, "Same as {@link #smoothLook} but for elytra flying.")
  /** The number of ticks to average across for {@link #smoothLook}; */
  public readonly smoothLookTicks: Setting<number> = define<number>("Integer", 5, "The number of ticks to average across for {@link #smoothLook};")
  /** When true, the player will remain with its existing look direction as often as possible.
Although, in some cases this can get it stuck, hence this setting to disable that behavior. */
  public readonly remainWithExistingLookDirection: Setting<boolean> = define<boolean>("Boolean", true, "When true, the player will remain with its existing look direction as often as possible.\nAlthough, in some cases this can get it stuck, hence this setting to disable that behavior.")
  /** Will cause some minor behavioral differences to ensure that Baritone works on anticheats.
<p>
At the moment this will silently set the player's rotations when using freeLook so you're not sprinting in
directions other than forward, which is picken up by more "advanced" anticheats like AAC, but not NCP. */
  public readonly antiCheatCompatibility: Setting<boolean> = define<boolean>("Boolean", true, "Will cause some minor behavioral differences to ensure that Baritone works on anticheats.\n<p>\nAt the moment this will silently set the player's rotations when using freeLook so you're not sprinting in\ndirections other than forward, which is picken up by more \"advanced\" anticheats like AAC, but not NCP.")
  /** Exclusively use cached chunks for pathing
<p>
Never turn this on */
  public readonly pathThroughCachedOnly: Setting<boolean> = define<boolean>("Boolean", false, "Exclusively use cached chunks for pathing\n<p>\nNever turn this on")
  /** Continue sprinting while in water */
  public readonly sprintInWater: Setting<boolean> = define<boolean>("Boolean", true, "Continue sprinting while in water")
  /** Actually swim through water instead of bobbing along the bottom of it
<p>
Swimming works the same way it does for a player: hold sprint (ctrl) while in water to enter the swim
state, then steer with yaw and pitch towards the goal. Since sprinting is what keeps the swim state
alive, this requires {@link #allowSprint} and enough hunger to sprint; without it, baritone falls back
to the normal walk-on-the-bottom behavior.
<p>
Water traversal is also costed at swim speed when this is on, unless depth strider makes walking the
bottom the faster option. */
  public readonly allowSwimming: Setting<boolean> = define<boolean>("Boolean", false, "Actually swim through water instead of bobbing along the bottom of it\n<p>\nSwimming works the same way it does for a player: hold sprint (ctrl) while in water to enter the swim\nstate, then steer with yaw and pitch towards the goal. Since sprinting is what keeps the swim state\nalive, this requires {@link #allowSprint} and enough hunger to sprint; without it, baritone falls back\nto the normal walk-on-the-bottom behavior.\n<p>\nWater traversal is also costed at swim speed when this is on, unless depth strider makes walking the\nbottom the faster option.")
  /** When GetToBlockProcess or MineProcess fails to calculate a path, instead of just giving up, mark the closest instance
of that block as "unreachable" and go towards the next closest. GetToBlock expands this search to the whole "vein"; MineProcess does not.
This is because MineProcess finds individual impossible blocks (like one block in a vein that has gravel on top then lava, so it can't break)
Whereas GetToBlock should blacklist the whole "vein" if it can't get to any of them. */
  public readonly blacklistClosestOnFailure: Setting<boolean> = define<boolean>("Boolean", true, "When GetToBlockProcess or MineProcess fails to calculate a path, instead of just giving up, mark the closest instance\nof that block as \"unreachable\" and go towards the next closest. GetToBlock expands this search to the whole \"vein\"; MineProcess does not.\nThis is because MineProcess finds individual impossible blocks (like one block in a vein that has gravel on top then lava, so it can't break)\nWhereas GetToBlock should blacklist the whole \"vein\" if it can't get to any of them.")
  /** 😎 Render cached chunks as semitransparent. Doesn't work with OptiFine 😭 Rarely randomly crashes, see <a href="https://github.com/cabaletta/baritone/issues/327">this issue</a>.
<p>
Can be very useful on servers with low render distance. After enabling, you may need to reload the world in order for it to have an effect
(e.g. disconnect and reconnect, enter then exit the nether, die and respawn, etc). This may literally kill your FPS and CPU because
every chunk gets recompiled twice as much as normal, since the cached version comes into range, then the normal one comes from the server for real.
<p>
Note that flowing water is cached as AVOID, which is rendered as lava. As you get closer, you may therefore see lava falls being replaced with water falls.
<p>
SOLID is rendered as stone in the overworld, netherrack in the nether, and end stone in the end */
  public readonly renderCachedChunks: Setting<boolean> = define<boolean>("Boolean", false, "😎 Render cached chunks as semitransparent. Doesn't work with OptiFine 😭 Rarely randomly crashes, see <a href=\"https://github.com/cabaletta/baritone/issues/327\">this issue</a>.\n<p>\nCan be very useful on servers with low render distance. After enabling, you may need to reload the world in order for it to have an effect\n(e.g. disconnect and reconnect, enter then exit the nether, die and respawn, etc). This may literally kill your FPS and CPU because\nevery chunk gets recompiled twice as much as normal, since the cached version comes into range, then the normal one comes from the server for real.\n<p>\nNote that flowing water is cached as AVOID, which is rendered as lava. As you get closer, you may therefore see lava falls being replaced with water falls.\n<p>\nSOLID is rendered as stone in the overworld, netherrack in the nether, and end stone in the end")
  /** 0.0f = not visible, fully transparent (instead of setting this to 0, turn off renderCachedChunks)
1.0f = fully opaque */
  public readonly cachedChunksOpacity: Setting<number> = define<number>("Float", 0.5, "0.0f = not visible, fully transparent (instead of setting this to 0, turn off renderCachedChunks)\n1.0f = fully opaque")
  /** Whether or not to allow you to run Baritone commands with the prefix */
  public readonly prefixControl: Setting<boolean> = define<boolean>("Boolean", true, "Whether or not to allow you to run Baritone commands with the prefix")
  /** The command prefix for chat control */
  public readonly prefix: Setting<string> = define<string>("String", "#", "The command prefix for chat control")
  /** Use a short Baritone prefix [B] instead of [Baritone] when logging to chat */
  public readonly shortBaritonePrefix: Setting<boolean> = define<boolean>("Boolean", false, "Use a short Baritone prefix [B] instead of [Baritone] when logging to chat")
  /** Use a modern message tag instead of a prefix when logging to chat */
  public readonly useMessageTag: Setting<boolean> = define<boolean>("Boolean", false, "Use a modern message tag instead of a prefix when logging to chat")
  /** Echo commands to chat when they are run */
  public readonly echoCommands: Setting<boolean> = define<boolean>("Boolean", true, "Echo commands to chat when they are run")
  /** Censor coordinates in goals and block positions */
  public readonly censorCoordinates: Setting<boolean> = define<boolean>("Boolean", false, "Censor coordinates in goals and block positions")
  /** Censor arguments to ran commands, to hide, for example, coordinates to #goal */
  public readonly censorRanCommands: Setting<boolean> = define<boolean>("Boolean", false, "Censor arguments to ran commands, to hide, for example, coordinates to #goal")
  /** Stop using tools just before they are going to break. */
  public readonly itemSaver: Setting<boolean> = define<boolean>("Boolean", false, "Stop using tools just before they are going to break.")
  /** Durability to leave on the tool when using itemSaver */
  public readonly itemSaverThreshold: Setting<number> = define<number>("Integer", 10, "Durability to leave on the tool when using itemSaver")
  /** Always prefer silk touch tools over regular tools. This will not sacrifice speed, but it will always prefer silk
touch tools over other tools of the same speed. This includes always choosing ANY silk touch tool over your hand. */
  public readonly preferSilkTouch: Setting<boolean> = define<boolean>("Boolean", false, "Always prefer silk touch tools over regular tools. This will not sacrifice speed, but it will always prefer silk\ntouch tools over other tools of the same speed. This includes always choosing ANY silk touch tool over your hand.")
  /** Don't stop walking forward when you need to break blocks in your way */
  public readonly walkWhileBreaking: Setting<boolean> = define<boolean>("Boolean", true, "Don't stop walking forward when you need to break blocks in your way")
  /** When a new segment is calculated that doesn't overlap with the current one, but simply begins where the current segment ends,
splice it on and make a longer combined path. If this setting is off, any planned segment will not be spliced and will instead
be the "next path" in PathingBehavior, and will only start after this one ends. Turning this off hurts planning ahead,
because the next segment will exist even if it's very short.

@see #planningTickLookahead */
  public readonly splicePath: Setting<boolean> = define<boolean>("Boolean", true, "When a new segment is calculated that doesn't overlap with the current one, but simply begins where the current segment ends,\nsplice it on and make a longer combined path. If this setting is off, any planned segment will not be spliced and will instead\nbe the \"next path\" in PathingBehavior, and will only start after this one ends. Turning this off hurts planning ahead,\nbecause the next segment will exist even if it's very short.\n\n@see #planningTickLookahead")
  /** If we are more than 300 movements into the current path, discard the oldest segments, as they are no longer useful */
  public readonly maxPathHistoryLength: Setting<number> = define<number>("Integer", 300, "If we are more than 300 movements into the current path, discard the oldest segments, as they are no longer useful")
  /** If the current path is too long, cut off this many movements from the beginning. */
  public readonly pathHistoryCutoffAmount: Setting<number> = define<number>("Integer", 50, "If the current path is too long, cut off this many movements from the beginning.")
  /** Rescan for the goal once every 5 ticks.
Set to 0 to disable. */
  public readonly mineGoalUpdateInterval: Setting<number> = define<number>("Integer", 5, "Rescan for the goal once every 5 ticks.\nSet to 0 to disable.")
  /** After finding this many instances of the target block in the cache, it will stop expanding outward the chunk search. */
  public readonly maxCachedWorldScanCount: Setting<number> = define<number>("Integer", 10, "After finding this many instances of the target block in the cache, it will stop expanding outward the chunk search.")
  /** Mine will not scan for or remember more than this many target locations.
Note that the number of locations retrieved from cache is additionaly
limited by {@link #maxCachedWorldScanCount}. */
  public readonly mineMaxOreLocationsCount: Setting<number> = define<number>("Integer", 64, "Mine will not scan for or remember more than this many target locations.\nNote that the number of locations retrieved from cache is additionaly\nlimited by {@link #maxCachedWorldScanCount}.")
  /** Sets the minimum y level whilst mining - set to 0 to turn off.
if world has negative y values, subtract the min world height to get the value to put here */
  public readonly minYLevelWhileMining: Setting<number> = define<number>("Integer", 0, "Sets the minimum y level whilst mining - set to 0 to turn off.\nif world has negative y values, subtract the min world height to get the value to put here")
  /** Sets the maximum y level to mine ores at. */
  public readonly maxYLevelWhileMining: Setting<number> = define<number>("Integer", 2031, "Sets the maximum y level to mine ores at.")
  /** This will only allow baritone to mine exposed ores, can be used to stop ore obfuscators on servers that use them. */
  public readonly allowOnlyExposedOres: Setting<boolean> = define<boolean>("Boolean", false, "This will only allow baritone to mine exposed ores, can be used to stop ore obfuscators on servers that use them.")
  /** When allowOnlyExposedOres is enabled this is the distance around to search.
<p>
It is recommended to keep this value low, as it dramatically increases calculation times. */
  public readonly allowOnlyExposedOresDistance: Setting<number> = define<number>("Integer", 1, "When allowOnlyExposedOres is enabled this is the distance around to search.\n<p>\nIt is recommended to keep this value low, as it dramatically increases calculation times.")
  /** When GetToBlock or non-legit Mine doesn't know any locations for the desired block, explore randomly instead of giving up. */
  public readonly exploreForBlocks: Setting<boolean> = define<boolean>("Boolean", true, "When GetToBlock or non-legit Mine doesn't know any locations for the desired block, explore randomly instead of giving up.")
  /** While exploring the world, offset the closest unloaded chunk by this much in both axes.
<p>
This can result in more efficient loading, if you set this to the render distance. */
  public readonly worldExploringChunkOffset: Setting<number> = define<number>("Integer", 0, "While exploring the world, offset the closest unloaded chunk by this much in both axes.\n<p>\nThis can result in more efficient loading, if you set this to the render distance.")
  /** Take the 10 closest chunks, even if they aren't strictly tied for distance metric from origin. */
  public readonly exploreChunkSetMinimumSize: Setting<number> = define<number>("Integer", 10, "Take the 10 closest chunks, even if they aren't strictly tied for distance metric from origin.")
  /** Attempt to maintain Y coordinate while exploring
<p>
-1 to disable */
  public readonly exploreMaintainY: Setting<number> = define<number>("Integer", 64, "Attempt to maintain Y coordinate while exploring\n<p>\n-1 to disable")
  /** Replant normal Crops while farming and leave cactus and sugarcane to regrow */
  public readonly replantCrops: Setting<boolean> = define<boolean>("Boolean", true, "Replant normal Crops while farming and leave cactus and sugarcane to regrow")
  /** Replant nether wart while farming. This setting only has an effect when replantCrops is also enabled */
  public readonly replantNetherWart: Setting<boolean> = define<boolean>("Boolean", false, "Replant nether wart while farming. This setting only has an effect when replantCrops is also enabled")
  /** Farming will scan for at most this many blocks that can be harvested, planted or bonemealed. */
  public readonly farmMaxScanSize: Setting<number> = define<number>("Integer", 256, "Farming will scan for at most this many blocks that can be harvested, planted or bonemealed.")
  /** Keep the farm process active when crops are present but none are mature
enough to harvest yet. Disabled by default to preserve legacy behavior. */
  public readonly farmWaitForGrowth: Setting<boolean> = define<boolean>("Boolean", false, "Keep the farm process active when crops are present but none are mature\nenough to harvest yet. Disabled by default to preserve legacy behavior.")
  /** When the cache scan gives less blocks than the maximum threshold (but still above zero), scan the main world too.
<p>
Only if you have a beefy CPU and automatically mine blocks that are in cache */
  public readonly extendCacheOnThreshold: Setting<boolean> = define<boolean>("Boolean", false, "When the cache scan gives less blocks than the maximum threshold (but still above zero), scan the main world too.\n<p>\nOnly if you have a beefy CPU and automatically mine blocks that are in cache")
  /** Don't consider the next layer in builder until the current one is done */
  public readonly buildInLayers: Setting<boolean> = define<boolean>("Boolean", false, "Don't consider the next layer in builder until the current one is done")
  /** false = build from bottom to top
<p>
true = build from top to bottom */
  public readonly layerOrder: Setting<boolean> = define<boolean>("Boolean", false, "false = build from bottom to top\n<p>\ntrue = build from top to bottom")
  /** How high should the individual layers be? */
  public readonly layerHeight: Setting<number> = define<number>("Integer", 1, "How high should the individual layers be?")
  /** Start building the schematic at a specific layer.
Can help on larger builds when schematic wants to break things its already built */
  public readonly startAtLayer: Setting<number> = define<number>("Integer", 0, "Start building the schematic at a specific layer.\nCan help on larger builds when schematic wants to break things its already built")
  /** If a layer is unable to be constructed, just skip it. */
  public readonly skipFailedLayers: Setting<boolean> = define<boolean>("Boolean", false, "If a layer is unable to be constructed, just skip it.")
  /** Only build the selected part of schematics */
  public readonly buildOnlySelection: Setting<boolean> = define<boolean>("Boolean", false, "Only build the selected part of schematics")
  /** How far to move before repeating the build. 0 to disable repeating on a certain axis, 0,0,0 to disable entirely */
  public readonly buildRepeat: Setting<Vec3i> = define<Vec3i>("Vec3i", new Vec3i(0, 0, 0), "How far to move before repeating the build. 0 to disable repeating on a certain axis, 0,0,0 to disable entirely")
  /** How many times to buildrepeat. -1 for infinite. */
  public readonly buildRepeatCount: Setting<number> = define<number>("Integer", -1, "How many times to buildrepeat. -1 for infinite.")
  /** Don't notify schematics that they are moved.
e.g. replacing will replace the same spots for every repetition
Mainly for backward compatibility. */
  public readonly buildRepeatSneaky: Setting<boolean> = define<boolean>("Boolean", true, "Don't notify schematics that they are moved.\ne.g. replacing will replace the same spots for every repetition\nMainly for backward compatibility.")
  /** Allow standing above a block while mining it, in BuilderProcess
<p>
Experimental */
  public readonly breakFromAbove: Setting<boolean> = define<boolean>("Boolean", false, "Allow standing above a block while mining it, in BuilderProcess\n<p>\nExperimental")
  /** As well as breaking from above, set a goal to up and to the side of all blocks to break.
<p>
Never turn this on without also turning on breakFromAbove. */
  public readonly goalBreakFromAbove: Setting<boolean> = define<boolean>("Boolean", false, "As well as breaking from above, set a goal to up and to the side of all blocks to break.\n<p>\nNever turn this on without also turning on breakFromAbove.")
  /** Build in map art mode, which makes baritone only care about the top block in each column */
  public readonly mapArtMode: Setting<boolean> = define<boolean>("Boolean", false, "Build in map art mode, which makes baritone only care about the top block in each column")
  /** Override builder's behavior to not attempt to correct blocks that are currently water */
  public readonly okIfWater: Setting<boolean> = define<boolean>("Boolean", false, "Override builder's behavior to not attempt to correct blocks that are currently water")
  /** The set of incorrect blocks can never grow beyond this size */
  public readonly incorrectSize: Setting<number> = define<number>("Integer", 100, "The set of incorrect blocks can never grow beyond this size")
  /** Multiply the cost of breaking a block that's correct in the builder's schematic by this coefficient */
  public readonly breakCorrectBlockPenaltyMultiplier: Setting<number> = define<number>("Double", 10, "Multiply the cost of breaking a block that's correct in the builder's schematic by this coefficient")
  /** Multiply the cost of placing a block that's incorrect in the builder's schematic by this coefficient */
  public readonly placeIncorrectBlockPenaltyMultiplier: Setting<number> = define<number>("Double", 2, "Multiply the cost of placing a block that's incorrect in the builder's schematic by this coefficient")
  /** When this setting is true, build a schematic with the highest X coordinate being the origin, instead of the lowest */
  public readonly schematicOrientationX: Setting<boolean> = define<boolean>("Boolean", false, "When this setting is true, build a schematic with the highest X coordinate being the origin, instead of the lowest")
  /** When this setting is true, build a schematic with the highest Y coordinate being the origin, instead of the lowest */
  public readonly schematicOrientationY: Setting<boolean> = define<boolean>("Boolean", false, "When this setting is true, build a schematic with the highest Y coordinate being the origin, instead of the lowest")
  /** When this setting is true, build a schematic with the highest Z coordinate being the origin, instead of the lowest */
  public readonly schematicOrientationZ: Setting<boolean> = define<boolean>("Boolean", false, "When this setting is true, build a schematic with the highest Z coordinate being the origin, instead of the lowest")
  /** Rotates the schematic before building it.
Possible values are
<ul>
 <li> NONE - No rotation </li>
 <li> CLOCKWISE_90 - Rotate 90° clockwise </li>
 <li> CLOCKWISE_180 - Rotate 180° clockwise </li>
 <li> COUNTERCLOCKWISE_90 - Rotate 270° clockwise </li>
</ul> */
  public readonly buildSchematicRotation: Setting<SchematicRotation> = define<SchematicRotation>("Rotation", 'NONE', "Rotates the schematic before building it.\nPossible values are\n<ul>\n <li> NONE - No rotation </li>\n <li> CLOCKWISE_90 - Rotate 90° clockwise </li>\n <li> CLOCKWISE_180 - Rotate 180° clockwise </li>\n <li> COUNTERCLOCKWISE_90 - Rotate 270° clockwise </li>\n</ul>")
  /** Mirrors the schematic before building it.
Possible values are
<ul>
 <li> FRONT_BACK - mirror the schematic along its local x axis </li>
 <li> LEFT_RIGHT - mirror the schematic along its local z axis </li>
</ul> */
  public readonly buildSchematicMirror: Setting<SchematicMirror> = define<SchematicMirror>("Mirror", 'NONE', "Mirrors the schematic before building it.\nPossible values are\n<ul>\n <li> FRONT_BACK - mirror the schematic along its local x axis </li>\n <li> LEFT_RIGHT - mirror the schematic along its local z axis </li>\n</ul>")
  /** The fallback used by the build command when no extension is specified. This may be useful if schematics of a
particular format are used often, and the user does not wish to have to specify the extension with every usage. */
  public readonly schematicFallbackExtension: Setting<string> = define<string>("String", "schematic", "The fallback used by the build command when no extension is specified. This may be useful if schematics of a\nparticular format are used often, and the user does not wish to have to specify the extension with every usage.")
  /** Distance to scan every tick for updates. Expanding this beyond player reach distance (i.e. setting it to 6 or above)
is only necessary in very large schematics where rescanning the whole thing is costly. */
  public readonly builderTickScanRadius: Setting<number> = define<number>("Integer", 5, "Distance to scan every tick for updates. Expanding this beyond player reach distance (i.e. setting it to 6 or above)\nis only necessary in very large schematics where rescanning the whole thing is costly.")
  /** While mining, should it also consider dropped items of the correct type as a pathing destination. */
  public readonly mineScanDroppedItems: Setting<boolean> = define<boolean>("Boolean", true, "While mining, should it also consider dropped items of the correct type as a pathing destination.")
  /** While mining, should it also consider dropped items of the correct type as if they were broken with silk touch as a pathing destination. */
  public readonly mineDropsConsiderSilkTouch: Setting<boolean> = define<boolean>("Boolean", true, "While mining, should it also consider dropped items of the correct type as if they were broken with silk touch as a pathing destination.")
  /** While mining, wait this number of milliseconds after mining an ore to see if it will drop an item
instead of immediately going onto the next one
<p>
Thanks Louca */
  public readonly mineDropLoiterDurationMSThanksLouca: Setting<number> = define<number>("Long", 250, "While mining, wait this number of milliseconds after mining an ore to see if it will drop an item\ninstead of immediately going onto the next one\n<p>\nThanks Louca")
  /** Trim incorrect positions too far away, helps performance but hurts reliability in very large schematics */
  public readonly distanceTrim: Setting<boolean> = define<boolean>("Boolean", true, "Trim incorrect positions too far away, helps performance but hurts reliability in very large schematics")
  /** Cancel the current path if the goal has changed, and the path originally ended in the goal but doesn't anymore.
<p>
Currently only runs when either MineBehavior or FollowBehavior is active.
<p>
For example, if Baritone is doing "mine iron_ore", the instant it breaks the ore (and it becomes air), that location
is no longer a goal. This means that if this setting is true, it will stop there. If this setting were off, it would
continue with its path, and walk into that location. The tradeoff is if this setting is true, it mines ores much faster
since it doesn't waste any time getting into locations that no longer contain ores, but on the other hand, it misses
some drops, and continues on without ever picking them up.
<p>
Also on cosmic prisons this should be set to true since you don't actually mine the ore it just gets replaced with stone. */
  public readonly cancelOnGoalInvalidation: Setting<boolean> = define<boolean>("Boolean", true, "Cancel the current path if the goal has changed, and the path originally ended in the goal but doesn't anymore.\n<p>\nCurrently only runs when either MineBehavior or FollowBehavior is active.\n<p>\nFor example, if Baritone is doing \"mine iron_ore\", the instant it breaks the ore (and it becomes air), that location\nis no longer a goal. This means that if this setting is true, it will stop there. If this setting were off, it would\ncontinue with its path, and walk into that location. The tradeoff is if this setting is true, it mines ores much faster\nsince it doesn't waste any time getting into locations that no longer contain ores, but on the other hand, it misses\nsome drops, and continues on without ever picking them up.\n<p>\nAlso on cosmic prisons this should be set to true since you don't actually mine the ore it just gets replaced with stone.")
  /** The "axis" command (aka GoalAxis) will go to a axis, or diagonal axis, at this Y level. */
  public readonly axisHeight: Setting<number> = define<number>("Integer", 120, "The \"axis\" command (aka GoalAxis) will go to a axis, or diagonal axis, at this Y level.")
  /** Disconnect from the server upon arriving at your goal */
  public readonly disconnectOnArrival: Setting<boolean> = define<boolean>("Boolean", false, "Disconnect from the server upon arriving at your goal")
  /** Disallow MineBehavior from using X-Ray to see where the ores are. Turn this option on to force it to mine "legit"
where it will only mine an ore once it can actually see it, so it won't do or know anything that a normal player
couldn't. If you don't want it to look like you're X-Raying, turn this on
This will always explore, regardless of exploreForBlocks */
  public readonly legitMine: Setting<boolean> = define<boolean>("Boolean", false, "Disallow MineBehavior from using X-Ray to see where the ores are. Turn this option on to force it to mine \"legit\"\nwhere it will only mine an ore once it can actually see it, so it won't do or know anything that a normal player\ncouldn't. If you don't want it to look like you're X-Raying, turn this on\nThis will always explore, regardless of exploreForBlocks")
  /** What Y level to go to for legit strip mining */
  public readonly legitMineYLevel: Setting<number> = define<number>("Integer", -59, "What Y level to go to for legit strip mining")
  /** Magically see ores that are separated diagonally from existing ores. Basically like mining around the ores that it finds
in case there's one there touching it diagonally, except it checks it un-legit-ly without having the mine blocks to see it.
You can decide whether this looks plausible or not.
<p>
This is disabled because it results in some weird behavior. For example, it can """see""" the top block of a vein of iron_ore
through a lava lake. This isn't an issue normally since it won't consider anything touching lava, so it just ignores it.
However, this setting expands that and allows it to see the entire vein so it'll mine under the lava lake to get the iron that
it can reach without mining blocks adjacent to lava. This really defeats the purpose of legitMine since a player could never
do that lol, so thats one reason why its disabled */
  public readonly legitMineIncludeDiagonals: Setting<boolean> = define<boolean>("Boolean", false, "Magically see ores that are separated diagonally from existing ores. Basically like mining around the ores that it finds\nin case there's one there touching it diagonally, except it checks it un-legit-ly without having the mine blocks to see it.\nYou can decide whether this looks plausible or not.\n<p>\nThis is disabled because it results in some weird behavior. For example, it can \"\"\"see\"\"\" the top block of a vein of iron_ore\nthrough a lava lake. This isn't an issue normally since it won't consider anything touching lava, so it just ignores it.\nHowever, this setting expands that and allows it to see the entire vein so it'll mine under the lava lake to get the iron that\nit can reach without mining blocks adjacent to lava. This really defeats the purpose of legitMine since a player could never\ndo that lol, so thats one reason why its disabled")
  /** When mining block of a certain type, try to mine two at once instead of one.
If the block above is also a goal block, set GoalBlock instead of GoalTwoBlocks
If the block below is also a goal block, set GoalBlock to the position one down instead of GoalTwoBlocks */
  public readonly forceInternalMining: Setting<boolean> = define<boolean>("Boolean", true, "When mining block of a certain type, try to mine two at once instead of one.\nIf the block above is also a goal block, set GoalBlock instead of GoalTwoBlocks\nIf the block below is also a goal block, set GoalBlock to the position one down instead of GoalTwoBlocks")
  /** Modification to the previous setting, only has effect if forceInternalMining is true
If true, only apply the previous setting if the block adjacent to the goal isn't air. */
  public readonly internalMiningAirException: Setting<boolean> = define<boolean>("Boolean", true, "Modification to the previous setting, only has effect if forceInternalMining is true\nIf true, only apply the previous setting if the block adjacent to the goal isn't air.")
  /** The actual GoalNear is set this distance away from the entity you're following
<p>
For example, set followOffsetDistance to 5 and followRadius to 0 to always stay precisely 5 blocks north of your follow target. */
  public readonly followOffsetDistance: Setting<number> = define<number>("Double", 0, "The actual GoalNear is set this distance away from the entity you're following\n<p>\nFor example, set followOffsetDistance to 5 and followRadius to 0 to always stay precisely 5 blocks north of your follow target.")
  /** The actual GoalNear is set in this direction from the entity you're following. This value is in degrees. */
  public readonly followOffsetDirection: Setting<number> = define<number>("Float", 0, "The actual GoalNear is set in this direction from the entity you're following. This value is in degrees.")
  /** The radius (for the GoalNear) of how close to your target position you actually have to be */
  public readonly followRadius: Setting<number> = define<number>("Integer", 3, "The radius (for the GoalNear) of how close to your target position you actually have to be")
  /** The maximum distance to the entity you're following */
  public readonly followTargetMaxDistance: Setting<number> = define<number>("Integer", 0, "The maximum distance to the entity you're following")
  /** Turn this on if your exploration filter is enormous, you don't want it to check if it's done,
and you are just fine with it just hanging on completion */
  public readonly disableCompletionCheck: Setting<boolean> = define<boolean>("Boolean", false, "Turn this on if your exploration filter is enormous, you don't want it to check if it's done,\nand you are just fine with it just hanging on completion")
  /** Cached chunks (regardless of if they're in RAM or saved to disk) expire and are deleted after this number of seconds
-1 to disable
<p>
I would highly suggest leaving this setting disabled (-1).
<p>
The only valid reason I can think of enable this setting is if you are extremely low on disk space and you play on multiplayer,
and can't take (average) 300kb saved for every 512x512 area. (note that more complicated terrain is less compressible and will take more space)
<p>
However, simply discarding old chunks because they are old is inadvisable. Baritone is extremely good at correcting
itself and its paths as it learns new information, as new chunks load. There is no scenario in which having an
incorrect cache can cause Baritone to get stuck, take damage, or perform any action it wouldn't otherwise, everything
is rechecked once the real chunk is in range.
<p>
Having a robust cache greatly improves long distance pathfinding, as it's able to go around large scale obstacles
before they're in render distance. In fact, when the chunkCaching setting is disabled and Baritone starts anew
every time, or when you enter a completely new and very complicated area, it backtracks far more often because it
has to build up that cache from scratch. But after it's gone through an area just once, the next time will have zero
backtracking, since the entire area is now known and cached. */
  public readonly cachedChunksExpirySeconds: Setting<number> = define<number>("Long", -1, "Cached chunks (regardless of if they're in RAM or saved to disk) expire and are deleted after this number of seconds\n-1 to disable\n<p>\nI would highly suggest leaving this setting disabled (-1).\n<p>\nThe only valid reason I can think of enable this setting is if you are extremely low on disk space and you play on multiplayer,\nand can't take (average) 300kb saved for every 512x512 area. (note that more complicated terrain is less compressible and will take more space)\n<p>\nHowever, simply discarding old chunks because they are old is inadvisable. Baritone is extremely good at correcting\nitself and its paths as it learns new information, as new chunks load. There is no scenario in which having an\nincorrect cache can cause Baritone to get stuck, take damage, or perform any action it wouldn't otherwise, everything\nis rechecked once the real chunk is in range.\n<p>\nHaving a robust cache greatly improves long distance pathfinding, as it's able to go around large scale obstacles\nbefore they're in render distance. In fact, when the chunkCaching setting is disabled and Baritone starts anew\nevery time, or when you enter a completely new and very complicated area, it backtracks far more often because it\nhas to build up that cache from scratch. But after it's gone through an area just once, the next time will have zero\nbacktracking, since the entire area is now known and cached.")
  /** The function that is called when Baritone will log to chat. This function can be added to
via {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting
{@link Setting#value}; */
  public readonly logger: Setting<(msg: unknown) => void> = define<(msg: unknown) => void>("Consumer<Component>", (_msg: unknown) => {}, "The function that is called when Baritone will log to chat. This function can be added to\nvia {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting\n{@link Setting#value};", { javaOnly: true })
  /** The function that is called when Baritone will send a desktop notification. This function can be added to
via {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting
{@link Setting#value}; */
  public readonly notifier: Setting<(msg: string, important: boolean) => void> = define<(msg: string, important: boolean) => void>("BiConsumer<String, Boolean>", (_msg: string, _important: boolean) => {}, "The function that is called when Baritone will send a desktop notification. This function can be added to\nvia {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting\n{@link Setting#value};", { javaOnly: true })
  /** The function that is called when Baritone will show a toast. This function can be added to
via {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting
{@link Setting#value}; */
  public readonly toaster: Setting<(title: unknown, subtitle: unknown) => void> = define<(title: unknown, subtitle: unknown) => void>("BiConsumer<Component, Component>", (_title: unknown, _subtitle: unknown) => {}, "The function that is called when Baritone will show a toast. This function can be added to\nvia {@link Consumer#andThen(Consumer)} or it can completely be overriden via setting\n{@link Setting#value};", { javaOnly: true })
  /** Print out ALL command exceptions as a stack trace to stdout, even simple syntax errors */
  public readonly verboseCommandExceptions: Setting<boolean> = define<boolean>("Boolean", false, "Print out ALL command exceptions as a stack trace to stdout, even simple syntax errors")
  /** The size of the box that is rendered when the current goal is a GoalYLevel */
  public readonly yLevelBoxSize: Setting<number> = define<number>("Double", 15, "The size of the box that is rendered when the current goal is a GoalYLevel")
  /** The color of the current path */
  public readonly colorCurrentPath: Setting<Color> = define<Color>("Color", Color.RED, "The color of the current path")
  /** The color of the next path */
  public readonly colorNextPath: Setting<Color> = define<Color>("Color", Color.MAGENTA, "The color of the next path")
  /** The color of the blocks to break */
  public readonly colorBlocksToBreak: Setting<Color> = define<Color>("Color", Color.RED, "The color of the blocks to break")
  /** The color of the blocks to place */
  public readonly colorBlocksToPlace: Setting<Color> = define<Color>("Color", Color.GREEN, "The color of the blocks to place")
  /** The color of the blocks to walk into */
  public readonly colorBlocksToWalkInto: Setting<Color> = define<Color>("Color", Color.MAGENTA, "The color of the blocks to walk into")
  /** The color of the best path so far */
  public readonly colorBestPathSoFar: Setting<Color> = define<Color>("Color", Color.BLUE, "The color of the best path so far")
  /** The color of the path to the most recent considered node */
  public readonly colorMostRecentConsidered: Setting<Color> = define<Color>("Color", Color.CYAN, "The color of the path to the most recent considered node")
  /** The color of the goal box */
  public readonly colorGoalBox: Setting<Color> = define<Color>("Color", Color.GREEN, "The color of the goal box")
  /** The color of the goal box when it's inverted */
  public readonly colorInvertedGoalBox: Setting<Color> = define<Color>("Color", Color.RED, "The color of the goal box when it's inverted")
  /** The color of all selections */
  public readonly colorSelection: Setting<Color> = define<Color>("Color", Color.CYAN, "The color of all selections")
  /** The color of the selection pos 1 */
  public readonly colorSelectionPos1: Setting<Color> = define<Color>("Color", Color.BLACK, "The color of the selection pos 1")
  /** The color of the selection pos 2 */
  public readonly colorSelectionPos2: Setting<Color> = define<Color>("Color", Color.ORANGE, "The color of the selection pos 2")
  /** The opacity of the selection. 0 is completely transparent, 1 is completely opaque */
  public readonly selectionOpacity: Setting<number> = define<number>("Float", 0.5, "The opacity of the selection. 0 is completely transparent, 1 is completely opaque")
  /** Line width of the goal when rendered, in pixels */
  public readonly selectionLineWidth: Setting<number> = define<number>("Float", 2, "Line width of the goal when rendered, in pixels")
  /** Render selections */
  public readonly renderSelection: Setting<boolean> = define<boolean>("Boolean", true, "Render selections")
  /** Ignore depth when rendering selections */
  public readonly renderSelectionIgnoreDepth: Setting<boolean> = define<boolean>("Boolean", true, "Ignore depth when rendering selections")
  /** Render selection corners */
  public readonly renderSelectionCorners: Setting<boolean> = define<boolean>("Boolean", true, "Render selection corners")
  /** Use sword to mine. */
  public readonly useSwordToMine: Setting<boolean> = define<boolean>("Boolean", true, "Use sword to mine.")
  /** Desktop notifications */
  public readonly desktopNotifications: Setting<boolean> = define<boolean>("Boolean", false, "Desktop notifications")
  /** Desktop notification on path complete */
  public readonly notificationOnPathComplete: Setting<boolean> = define<boolean>("Boolean", true, "Desktop notification on path complete")
  /** Desktop notification on farm fail */
  public readonly notificationOnFarmFail: Setting<boolean> = define<boolean>("Boolean", true, "Desktop notification on farm fail")
  /** Desktop notification on build finished */
  public readonly notificationOnBuildFinished: Setting<boolean> = define<boolean>("Boolean", true, "Desktop notification on build finished")
  /** Desktop notification on explore finished */
  public readonly notificationOnExploreFinished: Setting<boolean> = define<boolean>("Boolean", true, "Desktop notification on explore finished")
  /** Desktop notification on mine fail */
  public readonly notificationOnMineFail: Setting<boolean> = define<boolean>("Boolean", true, "Desktop notification on mine fail")
  /** The number of ticks of elytra movement to simulate while firework boost is not active. Higher values are
computationally more expensive. */
  public readonly elytraSimulationTicks: Setting<number> = define<number>("Integer", 20, "The number of ticks of elytra movement to simulate while firework boost is not active. Higher values are\ncomputationally more expensive.")
  /** The maximum allowed deviation in pitch from a direct line-of-sight to the flight target. Higher values are
computationally more expensive. */
  public readonly elytraPitchRange: Setting<number> = define<number>("Integer", 25, "The maximum allowed deviation in pitch from a direct line-of-sight to the flight target. Higher values are\ncomputationally more expensive.")
  /** The minimum speed that the player can drop to (in blocks/tick) before a firework is automatically deployed. */
  public readonly elytraFireworkSpeed: Setting<number> = define<number>("Double", 1.2, "The minimum speed that the player can drop to (in blocks/tick) before a firework is automatically deployed.")
  /** The delay after the player's position is set-back by the server that a firework may be automatically deployed.
Value is in ticks. */
  public readonly elytraFireworkSetbackUseDelay: Setting<number> = define<number>("Integer", 15, "The delay after the player's position is set-back by the server that a firework may be automatically deployed.\nValue is in ticks.")
  /** The minimum padding value that is added to the player's hitbox when considering which point to fly to on the
path, and when simulating the flight there. High values can result in points not being considered which are
otherwise safe to fly to. Low values can result in flight paths which are extremely tight, and there's the
possibility of crashing due to getting too low to the ground. */
  public readonly elytraMinimumAvoidance: Setting<number> = define<number>("Double", 0.2, "The minimum padding value that is added to the player's hitbox when considering which point to fly to on the\npath, and when simulating the flight there. High values can result in points not being considered which are\notherwise safe to fly to. Low values can result in flight paths which are extremely tight, and there's the\npossibility of crashing due to getting too low to the ground.")
  /** If enabled, avoids using fireworks when descending along the flight path. */
  public readonly elytraConserveFireworks: Setting<boolean> = define<boolean>("Boolean", false, "If enabled, avoids using fireworks when descending along the flight path.")
  /** Renders the raytraces that are performed by the elytra fly calculation. */
  public readonly elytraRenderRaytraces: Setting<boolean> = define<boolean>("Boolean", false, "Renders the raytraces that are performed by the elytra fly calculation.")
  /** Renders the raytraces that are used in the hitbox part of the elytra fly calculation.
Requires {@link #elytraRenderRaytraces}. */
  public readonly elytraRenderHitboxRaytraces: Setting<boolean> = define<boolean>("Boolean", false, "Renders the raytraces that are used in the hitbox part of the elytra fly calculation.\nRequires {@link #elytraRenderRaytraces}.")
  /** Renders the best elytra flight path that was simulated each tick. */
  public readonly elytraRenderSimulation: Setting<boolean> = define<boolean>("Boolean", true, "Renders the best elytra flight path that was simulated each tick.")
  /** Automatically path to and jump off of ledges to initiate elytra flight when grounded. */
  public readonly elytraAutoJump: Setting<boolean> = define<boolean>("Boolean", false, "Automatically path to and jump off of ledges to initiate elytra flight when grounded.")
  /** The seed used to generate chunks for long distance elytra path-finding in the nether.
Defaults to 2b2t's nether seed. */
  public readonly elytraNetherSeed: Setting<number | bigint> = define<number | bigint>("Long", 146008555100680, "The seed used to generate chunks for long distance elytra path-finding in the nether.\nDefaults to 2b2t's nether seed.")
  /** Whether nether-pathfinder should generate terrain based on {@link #elytraNetherSeed}.
If false all chunks that haven't been loaded are assumed to be air. */
  public readonly elytraPredictTerrain: Setting<boolean> = define<boolean>("Boolean", false, "Whether nether-pathfinder should generate terrain based on {@link #elytraNetherSeed}.\nIf false all chunks that haven't been loaded are assumed to be air.")
  /** Automatically swap the current elytra with a new one when the durability gets too low */
  public readonly elytraAutoSwap: Setting<boolean> = define<boolean>("Boolean", true, "Automatically swap the current elytra with a new one when the durability gets too low")
  /** The minimum durability an elytra can have before being swapped */
  public readonly elytraMinimumDurability: Setting<number> = define<number>("Integer", 5, "The minimum durability an elytra can have before being swapped")
  /** The minimum fireworks before landing early for safety */
  public readonly elytraMinFireworksBeforeLanding: Setting<number> = define<number>("Integer", 5, "The minimum fireworks before landing early for safety")
  /** Automatically land when elytra is almost out of durability, or almost out of fireworks */
  public readonly elytraAllowEmergencyLand: Setting<boolean> = define<boolean>("Boolean", true, "Automatically land when elytra is almost out of durability, or almost out of fireworks")
  /** Time between culling far away chunks from the nether pathfinder chunk cache */
  public readonly elytraTimeBetweenCacheCullSecs: Setting<number> = define<number>("Long", 180, "Time between culling far away chunks from the nether pathfinder chunk cache")
  /** Maximum distance chunks can be before being culled from the nether pathfinder chunk cache */
  public readonly elytraCacheCullDistance: Setting<number> = define<number>("Integer", 5000, "Maximum distance chunks can be before being culled from the nether pathfinder chunk cache")
  /** Should elytra consider nether brick a valid landing block */
  public readonly elytraAllowLandOnNetherFortress: Setting<boolean> = define<boolean>("Boolean", false, "Should elytra consider nether brick a valid landing block")
  /** Has the user read and understood the elytra terms and conditions */
  public readonly elytraTermsAccepted: Setting<boolean> = define<boolean>("Boolean", false, "Has the user read and understood the elytra terms and conditions")
  /** Verbose chat logging in elytra mode */
  public readonly elytraChatSpam: Setting<boolean> = define<boolean>("Boolean", false, "Verbose chat logging in elytra mode")
  /** Allow the pathfinder to attempt flight in tighter spaces, useful in caves but can be dangerous. */
  public readonly elytraAllowTightSpaces: Setting<boolean> = define<boolean>("Boolean", false, "Allow the pathfinder to attempt flight in tighter spaces, useful in caves but can be dangerous.")
  /** Allow the pathfinder to fly above y 128 in the nether. */
  public readonly elytraAllowAboveRoof: Setting<boolean> = define<boolean>("Boolean", false, "Allow the pathfinder to fly above y 128 in the nether.")
  /** Allow the pathfinder to access the baritone cache to improve pathing */
  public readonly elytraUseCache: Setting<boolean> = define<boolean>("Boolean", true, "Allow the pathfinder to access the baritone cache to improve pathing")
  /** Allow the pathfinder to fly above the build limit in the overworld and end. */
  public readonly elytraAllowAboveBuildLimit: Setting<boolean> = define<boolean>("Boolean", true, "Allow the pathfinder to fly above the build limit in the overworld and end.")
  /** Minimum distance in blocks of an elytra trip before the pathfinder will try to fly above build limit. (Minimum: 32). Requires {@link #elytraAllowAboveBuildLimit} to be enabled. */
  public readonly elytraLongDistanceThreshold: Setting<number> = define<number>("Integer", 500, "Minimum distance in blocks of an elytra trip before the pathfinder will try to fly above build limit. (Minimum: 32). Requires {@link #elytraAllowAboveBuildLimit} to be enabled.")
  /** Sneak when magma blocks are under feet */
  public readonly allowWalkOnMagmaBlocks: Setting<boolean> = define<boolean>("Boolean", false, "Sneak when magma blocks are under feet")

  /** A map of lowercase setting field names to their respective setting */
  public readonly byLowerName: ReadonlyMap<string, Setting<unknown>>

  /** A list of all settings */
  public readonly allSettings: Setting<unknown>[]

  constructor () {
    const byLowerName = new Map<string, Setting<unknown>>()
    const all: Setting<unknown>[] = []
    for (const [key, value] of Object.entries(this)) {
      if (value instanceof Setting) {
        const setting = value as Setting<unknown>
        settingNames.set(setting, key)
        const lower = key.toLowerCase()
        if (byLowerName.has(lower)) {
          throw new Error('Duplicate setting name')
        }
        byLowerName.set(lower, setting)
        all.push(setting)
      }
    }
    this.byLowerName = byLowerName
    this.allSettings = Object.freeze(all) as Setting<unknown>[]
  }

  getAllValuesByType<T> (type: SettingType): Setting<T>[] {
    return this.allSettings.filter(setting => setting.getType() === type) as Setting<T>[]
  }
}
