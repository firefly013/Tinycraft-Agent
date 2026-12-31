// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/IBaritone.java
//
// Process getters for modules that have not landed yet are added when those modules land.

import type { IPathingBehavior } from './behavior/IPathingBehavior'
import type { ISelectionManager } from './selection/ISelectionManager'
import type { ILookBehavior } from './behavior/ILookBehavior'
import type { IInputOverrideHandler } from './utils/IInputOverrideHandler'
import type { IPlayerContext } from './utils/IPlayerContext'
import type { IWorldProvider } from './cache/IWorldProvider'
import type { IPathingControlManager } from './pathing/calc/IPathingControlManager'
import type { ICustomGoalProcess } from './process/ICustomGoalProcess'
import type { IGetToBlockProcess } from './process/IGetToBlockProcess'
import type { IMineProcess } from './process/IMineProcess'
import type { IFollowProcess } from './process/IFollowProcess'
import type { IFarmProcess } from './process/IFarmProcess'
import type { IExploreProcess } from './process/IExploreProcess'
import type { IBuilderProcess } from './process/IBuilderProcess'
import type { IEventBus } from './event/listener/IEventBus'
import type { ICommandManager } from './command/ICommandManager'
import type { BlockStateInterface } from '../utils/BlockStateInterface'
import type { Settings } from './Settings'
import type { Goal } from './pathing/goals/Goal'
import type { IElytraProcess } from './process/IElytraProcess'
import type { InventoryBehavior } from '../behavior/InventoryBehavior'
import type { BreakGuard } from '../pathing/BreakGuard'
import type { PreflightPathOptions, PreflightPathResult } from '../pathing/PathPreflight'

export interface IBaritone {
  getPathingBehavior(): IPathingBehavior
  getLookBehavior(): ILookBehavior
  getCustomGoalProcess(): ICustomGoalProcess
  getWorldProvider(): IWorldProvider
  getPathingControlManager(): IPathingControlManager
  getInputOverrideHandler(): IInputOverrideHandler
  getPlayerContext(): IPlayerContext
  getGameEventHandler(): IEventBus
  getCommandManager(): ICommandManager
  /** Main-thread BlockStateInterface refreshed at TickEvent IN (upstream Baritone#bsi). */
  bsi: BlockStateInterface | null
  /** Per-bot settings (upstream's static Baritone.settings()). */
  settings(): Settings
  /** Optional pre-break guard for this instance (falls back to registerBreakGuard on main thread). */
  getBreakGuard?(): BreakGuard | null
  /** Fatal path-worker initialization/startup error, or null when the worker is healthy. */
  getFatalError?(): string | null
  /** Optional read-only route preflight (concrete Baritone exposes this). */
  preflightPath?(goal: Goal, options?: PreflightPathOptions): Promise<PreflightPathResult>
  /** Logging hooks replacing upstream Helper's static chat/console logging. */
  logDirect(message: string): void
  logNotification(message: string, error?: boolean): void
  logDebug(message: string): void
  /**
   * InventoryBehavior for this bot (wired by the concrete Baritone; optional so minimal test
   * doubles without inventory behavior still satisfy IBaritone). Callers fail loudly when absent.
   */
  getInventoryBehavior?(): InventoryBehavior
  /** The selection manager for this Baritone instance. */
  getSelectionManager(): ISelectionManager
  getGetToBlockProcess(): IGetToBlockProcess
  /** Mine process (Phase 2). */
  getMineProcess(): IMineProcess
  getFollowProcess(): IFollowProcess
  getFarmProcess(): IFarmProcess
  getExploreProcess(): IExploreProcess
  getElytraProcess(): IElytraProcess
  /** Concrete Baritone exposes this like upstream (InventoryBehavior's stationary-move hook). */
  getInventoryPauserProcess?(): { stationaryForInventoryMove(): boolean }
  /**
   * BuilderProcess (Phase 3B). Optional until T18/core Baritone wires the process; once wired
   * there, the implementation should implement this method and the optional marker can be
   * removed.
   */
  getBuilderProcess(): IBuilderProcess
}
