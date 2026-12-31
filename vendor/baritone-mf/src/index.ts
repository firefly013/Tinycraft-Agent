import type { IPlayerContext as IPlayerContextType } from './api/utils/IPlayerContext'

export const VERSION = '0.1.0'
export { resolveWorkerEntry } from './worker/resolve'
export type { WorkerName } from './worker/resolve'

// Plugin entry and Baritone core
export { Baritone } from './core/Baritone'
export { baritone, createBaritonePlugin, getBaritone } from './mineflayer/plugin'
export type { BaritonePluginOptions, ResolvedBaritonePluginOptions } from './mineflayer/options'
export type { LoggerListener, LoggerSink, LogLevel, LogRecord } from './mineflayer/logger'
export type { IBaritone } from './api/IBaritone'
export type IPlayerContext = IPlayerContextType

// Behaviors and event bus
export { PathingBehavior, RemotePath } from './behavior/PathingBehavior'
export type { PathWorkerSearchLike, PathingBehaviorOptions } from './behavior/PathingBehavior'
export { LookBehavior } from './behavior/LookBehavior'
export { InventoryBehavior } from './behavior/InventoryBehavior'
export { WaypointBehavior } from './behavior/WaypointBehavior'
export { CustomGoalProcess } from './process/CustomGoalProcess'
export { GameEventHandler } from './event/GameEventHandler'
export { PathEvent } from './api/event/events/PathEvent'
export { TickEvent, TickType } from './api/event/events/TickEvent'
export type { IGameEventListener } from './api/event/listener/IGameEventListener'

// Goals (all 11 + codec + per-bot settings binding)
export {
  GoalBlock,
  GoalTwoBlocks,
  GoalXZ,
  GoalYLevel,
  GoalNear,
  GoalAxis,
  GoalGetToBlock,
  GoalComposite,
  GoalInverted,
  GoalRunAway,
  GoalStrictDirection,
  GoalPlaceBlock,
  registerGoalCodec,
  goalFromJSON,
  goalIsInGoal,
  withGoalSettings,
  setGoalSettings,
  getGoalSettings
} from './api/pathing/goals'
export type { Goal, GoalJSON, WorldAwareGoal, GoalPlaceBlockOptions } from './api/pathing/goals'

// Settings
export { Settings, Setting, Color, Vec3i } from './api/Settings'
export type { SettingType, SettingOptions, SchematicRotation, SchematicMirror } from './api/Settings'
export { SettingsUtil, SETTINGS_DEFAULT_NAME } from './api/utils/SettingsUtil'
export type { PathFailureReason } from './api/utils/PathCalculationResult'

// Pre-break guard and read-only preflight
export { registerBreakGuard, getRegisteredBreakGuard } from './pathing/BreakGuard'
export type { BreakGuard, BreakGuardBlockInfo, BreakGuardWorld } from './pathing/BreakGuard'
export { preflightPath } from './pathing/PathPreflight'
export type { PreflightPathOptions, PreflightPathResult } from './pathing/PathPreflight'
export type {
  PathPreflightHandlers,
  PathPreflightOutcome,
  PreflightWorkerLike
} from './worker/pathWorkerClient'

// Builder / schematic (Phase 3)
export {
  BuilderProcess,
  BuilderCalculationContext,
  Placement
} from './process/BuilderProcess'
export type { IBuilderProcess } from './api/process/IBuilderProcess'
export { SelectionSchematic } from './api/schematic/SelectionSchematic'
export {
  GoalAdjacent,
  GoalPlace,
  GoalBreak,
  GoalBreakFromAbove,
  JankyGoalComposite,
  GoalThreeBlocks,
  GoalRunAwayNoGoal,
  GoalXZMaintainY
} from './api/pathing/goals'
export type { ISchematic } from './api/schematic/ISchematic'

// Processes
export { MineProcess } from './process/MineProcess'
export type { IMineProcess } from './api/process/IMineProcess'
export { FollowProcess } from './process/FollowProcess'
export type { IFollowProcess } from './api/process/IFollowProcess'
export { FarmProcess } from './process/FarmProcess'
export type { IFarmProcess } from './api/process/IFarmProcess'
export { ExploreProcess } from './process/ExploreProcess'
export type { IExploreProcess } from './api/process/IExploreProcess'
export { GetToBlockProcess } from './process/GetToBlockProcess'
export type { IGetToBlockProcess } from './api/process/IGetToBlockProcess'
export { BackfillProcess } from './process/BackfillProcess'
export { InventoryPauserProcess } from './process/InventoryPauserProcess'
export { ElytraProcess } from './process/ElytraProcess'
export type { IElytraProcess } from './api/process/IElytraProcess'
export { PathingCommand } from './api/process/PathingCommand'
export { PathingCommandType } from './api/process/PathingCommandType'
export { PathingCommandContext } from './utils/PathingCommandContext'

// Selection and commands
export { Selection } from './selection/Selection'
export { SelectionManager } from './selection/SelectionManager'
export { CommandManager } from './command/manager/CommandManager'
export { DefaultCommands } from './command/defaults/DefaultCommands'
export { Command } from './command/Command'

// World cache, blocks and settings helpers
export { WorldProvider } from './cache/WorldProvider'
export { CachedWorld } from './cache/CachedWorld'
export { CachedRegion } from './cache/CachedRegion'
export { CachedChunk } from './cache/CachedChunk'
export { BlockOptionalMeta } from './api/utils/BlockOptionalMeta'
export { BlockOptionalMetaLookup } from './api/utils/BlockOptionalMetaLookup'
export { BlockPos } from './api/utils/BlockPos'
export { BetterBlockPos } from './api/utils/BetterBlockPos'
export { BlockState } from './utils/BlockState'
export { Blocks } from './utils/Blocks'
export { Vec3 } from 'vec3'
