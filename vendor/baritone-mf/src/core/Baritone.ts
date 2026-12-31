// Ported from Baritone (LGPL-3.0): src/main/java/baritone/Baritone.java
//
// Per-bot Baritone instance (upstream Baritone is a JVM-wide singleton; this port keeps
// Settings, workers, behaviors and world cache per bot). The mineflayer plugin
// (src/mineflayer/plugin.ts) constructs this, installs the tick driver and wires bot events.

import { EventEmitter } from 'node:events'
import { dirname, join } from 'node:path'
import type { Bot } from 'mineflayer'
import type { IBaritone } from '../api/IBaritone'
import type { IBaritoneCommandHost } from '../api/command/IBaritoneCommandHost'
import type { ICommand } from '../api/command/ICommand'
import type { ICommandArgument } from '../api/command/argument/ICommandArgument'
import { ChatFormatting } from '../api/command/ChatFormatting'
import { Settings } from '../api/Settings'
import { SETTINGS_DEFAULT_NAME, SettingsUtil } from '../api/utils/SettingsUtil'
import { withGoalSettings } from '../api/pathing/goals/Goal'
import type { BlockStateInterface } from '../utils/BlockStateInterface'
import { GameEventHandler } from '../event/GameEventHandler'
import { LookBehavior } from '../behavior/LookBehavior'
import { PathingBehavior } from '../behavior/PathingBehavior'
import { InventoryBehavior } from '../behavior/InventoryBehavior'
import { WaypointBehavior } from '../behavior/WaypointBehavior'
import { InputOverrideHandler } from '../utils/InputOverrideHandler'
import { PathingControlManager } from '../utils/PathingControlManager'
import { CustomGoalProcess } from '../process/CustomGoalProcess'
import { FollowProcess } from '../process/FollowProcess'
import { MineProcess } from '../process/MineProcess'
import { GetToBlockProcess } from '../process/GetToBlockProcess'
import { ExploreProcess } from '../process/ExploreProcess'
import { FarmProcess } from '../process/FarmProcess'
import { InventoryPauserProcess } from '../process/InventoryPauserProcess'
import { BackfillProcess } from '../process/BackfillProcess'
import { ElytraProcess } from '../process/ElytraProcess'
import { BuilderProcess } from '../process/BuilderProcess'
import type { IElytraProcess } from '../api/process/IElytraProcess'
import { SelectionManager } from '../selection/SelectionManager'
import { FasterWorldScanner } from '../cache/FasterWorldScanner'
import { CommandManager } from '../command/manager/CommandManager'
import { WorldProvider, type InitWorldOptions } from '../cache/WorldProvider'
import type { WorldData } from '../cache/WorldData'
import { parseDimensionName, worldHeight, type DimensionInfo } from '../cache/DimensionInfo'
import { MineflayerPlayerContext } from '../mineflayer/MineflayerPlayerContext'
import { WorldBorderTracker, type WorldBorderPacketSource } from '../mineflayer/worldBorder'
import { resolveOptions, type BaritonePluginOptions, type ResolvedBaritonePluginOptions } from '../mineflayer/options'
import { BaritoneLogger } from '../mineflayer/logger'
import { PathWorkerClient } from '../worker/pathWorkerClient'
import { PackerClient } from '../worker/packerClient'
import { chunkToCacheMessage } from '../worker/cacheSerialize'
import { getRegisteredBreakGuard, type BreakGuard } from '../pathing/BreakGuard'
import { preflightPath, type PreflightPathOptions, type PreflightPathResult } from '../pathing/PathPreflight'
import type { Goal } from '../api/pathing/goals/Goal'
import type { ChunkSnapshot } from '../utils/WorldView'

/**
 * CommandManager wrapper that binds the bot's per-instance goal settings around every command
 * entry point (commands like `goto` log goals whose censoring reads the ambient goal settings).
 */
class GoalSettingsCommandManager extends CommandManager {
  private readonly goalSettings: Settings

  constructor (host: IBaritoneCommandHost, settings: Settings) {
    super(host)
    this.goalSettings = settings
  }

  override execute (input: string): ICommand | null {
    return withGoalSettings(this.goalSettings, () => super.execute(input))
  }

  override executeArgs (args: readonly string[]): ICommand | null {
    return withGoalSettings(this.goalSettings, () => super.executeArgs(args))
  }

  override executeExpanded (label: string, args: ICommandArgument[]): ICommand | null {
    return withGoalSettings(this.goalSettings, () => super.executeExpanded(label, args))
  }

  override tabComplete (prefix: string): string[] {
    return withGoalSettings(this.goalSettings, () => super.tabComplete(prefix))
  }

  override tabCompleteExpanded (label: string, args: ICommandArgument[]): string[] {
    return withGoalSettings(this.goalSettings, () => super.tabCompleteExpanded(label, args))
  }
}

export class Baritone extends EventEmitter implements IBaritone, IBaritoneCommandHost {
  readonly bot: Bot
  readonly options: ResolvedBaritonePluginOptions
  readonly logger: BaritoneLogger
  readonly settingsInstance: Settings

  /** Main-thread BlockStateInterface refreshed at TickEvent IN; null outside a tick. */
  bsi: BlockStateInterface | null = null

  readonly worldBorder: WorldBorderTracker
  readonly playerContext: MineflayerPlayerContext
  readonly gameEventHandler: GameEventHandler

  readonly lookBehavior: LookBehavior
  readonly pathingBehavior: PathingBehavior
  readonly inventoryBehavior: InventoryBehavior
  readonly inputOverrideHandler: InputOverrideHandler
  readonly waypointBehavior: WaypointBehavior

  readonly pathingControlManager: PathingControlManager
  readonly followProcess: FollowProcess
  readonly mineProcess: MineProcess
  readonly customGoalProcess: CustomGoalProcess
  readonly getToBlockProcess: GetToBlockProcess
  readonly builderProcess: BuilderProcess
  readonly exploreProcess: ExploreProcess
  readonly farmProcess: FarmProcess
  readonly inventoryPauserProcess: InventoryPauserProcess
  readonly elytraProcess: IElytraProcess
  readonly backfillProcess: BackfillProcess

  readonly worldProvider: WorldProvider
  readonly selectionManager: SelectionManager
  readonly commandManager: CommandManager

  /** Path calculation worker for the current dimension; replaced on world/dimension change. */
  pathWorker: PathWorkerClient | null = null
  /**
   * Packer worker client for the current dimension. Attached to the current CachedWorld via
   * setPacker(), drained on world change/shutdown and terminated per dimension.
   */
  packerClient: PackerClient | null = null

  private readonly shutdownHooks: Array<() => void> = []
  private readonly unsubscribeLog: () => void
  private isShutdown = false
  private cachedWorldListenerTarget: WorldData | null = null

  constructor (bot: Bot, options: BaritonePluginOptions = {}) {
    super()
    this.bot = bot
    this.options = resolveOptions(options)
    this.settingsInstance = new Settings()
    this.logger = new BaritoneLogger(this.options.logger)
    this.unsubscribeLog = this.logger.onLog(record => {
      this.emit('log', record)
    })

    // Load settings before behaviors/commands read them (upstream BaritoneAPI static init).
    SettingsUtil.readAndApply(this.settingsInstance, this.settingsFile(), msg => this.logDirect(msg))

    this.worldBorder = new WorldBorderTracker()
    this.worldBorder.attach(bot as unknown as WorldBorderPacketSource)

    // Defined before behaviors try and get it, or else it will be null and the builds will fail.
    this.gameEventHandler = new GameEventHandler(this)
    this.playerContext = new MineflayerPlayerContext(this, bot, {
      getWorldBorder: () => this.worldBorder
    })

    this.worldProvider = new WorldProvider(this.settingsInstance)

    // Behaviors in upstream registration order: Look -> Pathing -> Inventory -> InputOverride -> Waypoint.
    this.lookBehavior = new LookBehavior(this)
    this.pathingBehavior = new PathingBehavior(this)
    this.inventoryBehavior = new InventoryBehavior(this)
    this.inputOverrideHandler = new InputOverrideHandler(this)
    this.waypointBehavior = new WaypointBehavior(this)
    this.gameEventHandler.registerEventListener(this.lookBehavior)
    this.gameEventHandler.registerEventListener(this.pathingBehavior)
    this.gameEventHandler.registerEventListener(this.inventoryBehavior)
    this.gameEventHandler.registerEventListener(this.inputOverrideHandler)
    this.gameEventHandler.registerEventListener(this.waypointBehavior)

    // Processes in upstream registration order (Baritone.java constructor).
    this.pathingControlManager = new PathingControlManager(this)
    this.followProcess = this.registerProcess(new FollowProcess(this))
    this.mineProcess = this.registerProcess(new MineProcess(this))
    this.customGoalProcess = this.registerProcess(new CustomGoalProcess(this))
    this.getToBlockProcess = this.registerProcess(new GetToBlockProcess(this))
    this.builderProcess = this.registerProcess(new BuilderProcess(this))
    this.exploreProcess = this.registerProcess(new ExploreProcess(this))
    this.farmProcess = this.registerProcess(new FarmProcess(this))
    this.inventoryPauserProcess = this.registerProcess(new InventoryPauserProcess(this))
    this.elytraProcess = this.registerProcess(ElytraProcess.create(this))
    this.backfillProcess = this.registerProcess(new BackfillProcess(this))

    this.selectionManager = new SelectionManager(this)
    this.commandManager = new GoalSettingsCommandManager(this, this.settingsInstance)

    ;(bot as unknown as { baritone?: Baritone }).baritone = this
  }

  // ---- IBaritone ----

  getPathingBehavior (): PathingBehavior {
    return this.pathingBehavior
  }

  getLookBehavior (): LookBehavior {
    return this.lookBehavior
  }

  getCustomGoalProcess (): CustomGoalProcess {
    return this.customGoalProcess
  }

  getFollowProcess (): FollowProcess {
    return this.followProcess
  }

  getMineProcess (): MineProcess {
    return this.mineProcess
  }

  getGetToBlockProcess (): GetToBlockProcess {
    return this.getToBlockProcess
  }

  getBuilderProcess (): BuilderProcess {
    return this.builderProcess
  }

  getExploreProcess (): ExploreProcess {
    return this.exploreProcess
  }

  getFarmProcess (): FarmProcess {
    return this.farmProcess
  }

  getInventoryPauserProcess (): InventoryPauserProcess {
    return this.inventoryPauserProcess
  }

  getElytraProcess (): IElytraProcess {
    return this.elytraProcess
  }

  getSelectionManager (): SelectionManager {
    return this.selectionManager
  }

  /** Upstream BaritoneAPI.getProvider().getWorldScanner(). */
  getWorldScanner (): FasterWorldScanner {
    return FasterWorldScanner.INSTANCE
  }

  /** Upstream Minecraft.gameDirectory (the data directory lives in <gameDirectory>/baritone). */
  getGameDirectory (): string {
    return dirname(this.options.dataDir)
  }

  getWorldProvider (): WorldProvider {
    return this.worldProvider
  }

  getPathingControlManager (): PathingControlManager {
    return this.pathingControlManager
  }

  getInputOverrideHandler (): InputOverrideHandler {
    return this.inputOverrideHandler
  }

  getPlayerContext (): MineflayerPlayerContext {
    return this.playerContext
  }

  getGameEventHandler (): GameEventHandler {
    return this.gameEventHandler
  }

  getCommandManager (): CommandManager {
    return this.commandManager
  }

  getInventoryBehavior (): InventoryBehavior {
    return this.inventoryBehavior
  }

  getWaypointBehavior (): WaypointBehavior {
    return this.waypointBehavior
  }

  settings (): Settings {
    return this.settingsInstance
  }

  /** Pre-break guard configured for this instance, falling back to the registered guard. */
  getBreakGuard (): BreakGuard | null {
    return this.options.canBreak ?? getRegisteredBreakGuard()
  }

  /**
   * Fatal path-worker initialization error (worker failed before ready / setup module failed),
   * or null when healthy. Delegates to the current per-dimension worker client; a dimension
   * switch replaces the client and thereby resets the state.
   */
  getFatalError (): string | null {
    const worker = this.pathWorker as (PathWorkerClient & { getFatalError?: () => string | null }) | null
    return worker?.getFatalError?.() ?? null
  }

  /** Bump the main-thread world view revision (chunk/block/cache changes invalidate guard caches). */
  private bumpWorldRevision (): void {
    const world = this.playerContext.world() as { bumpRevision?: () => void }
    world.bumpRevision?.()
  }

  /**
   * Read-only route preflight using the path worker/A* without touching the live goal, path,
   * process or inputs. Defaults to the current settings snapshot; see PreflightPathOptions.
   */
  async preflightPath (goal: Goal, options: PreflightPathOptions = {}): Promise<PreflightPathResult> {
    return await preflightPath(this, goal, options)
  }

  private registerProcess<T extends { priority(): number }> (process: T): T {
    this.pathingControlManager.registerProcess(process as unknown as Parameters<PathingControlManager['registerProcess']>[0])
    return process
  }

  // ---- IBaritoneCommandHost ----

  settingsFile (name: string = SETTINGS_DEFAULT_NAME): string {
    return join(this.options.dataDir, name)
  }

  saveSettings (): void {
    SettingsUtil.save(this.settingsInstance, this.settingsFile(), msg => this.logDirect(msg, ChatFormatting.GRAY))
  }

  logDirect (message: string, _color?: ChatFormatting): void {
    this.logger.direct(message)
  }

  logNotification (message: string, error: boolean = false): void {
    this.logger.notification(message, error)
  }

  logDebug (message: string): void {
    if (!this.settingsInstance.chatDebug.value) {
      return
    }
    this.logDirect(message)
  }

  /** Convenience entry point wrapping command execution with the bot's goal settings binding. */
  executeCommand (text: string): ICommand | null {
    return withGoalSettings(this.settingsInstance, () => this.commandManager.execute(text))
  }

  // ---- workers & world lifecycle ----

  /**
   * Called from wireBotEvents' onWorldChanged hook after GameEventHandler.onWorldEvent POST
   * closed the old world cache and initialized the new one.
   */
  handleWorldChanged (descriptor: InitWorldOptions): void {
    this.bumpWorldRevision()
    const { name } = parseDimensionName(descriptor.dimensionName)
    const dimension: DimensionInfo = {
      name,
      logicalHeight: descriptor.dimensionHeight,
      minY: descriptor.minY
    }
    const hadWorker = this.pathWorker !== null
    if (hadWorker) {
      // Dimension/world change: upstream ticks TickEvent OUT with no world, cancelling all pathing.
      this.pathingBehavior.forceCancel()
    }
    const oldWorld = this.cachedWorldListenerTarget
    if (oldWorld !== null) {
      oldWorld.cache.setChunkListener(null)
      oldWorld.cache.setEvictionListener(null)
      this.cachedWorldListenerTarget = null
    }
    const oldPathWorker = this.pathWorker
    const oldPackerClient = this.packerClient
    this.pathWorker = new PathWorkerClient({
      minY: descriptor.minY,
      height: worldHeight(dimension),
      dimension,
      ...(this.options.workerSetupModule === undefined ? {} : { workerSetupModule: this.options.workerSetupModule })
    })
    this.packerClient = new PackerClient(dimension, undefined, this.settingsInstance)
    const currentWorld = this.worldProvider.getCurrentWorld()
    if (currentWorld !== null) {
      currentWorld.cache.setPositionProvider(() => this.playerContext.playerFeet())
      // All queued chunks (fresh packs, tracked-block repacks, repack commands, disk region loads)
      // are packed asynchronously by this worker; the listener mirrors results into the path worker.
      currentWorld.cache.setPacker(this.packerClient)
      currentWorld.cache.setChunkListener(chunk => {
        if (this.worldProvider.getCurrentWorld() === currentWorld) {
          this.bumpWorldRevision()
          this.pathWorker?.cacheChunk(chunkToCacheMessage(chunk))
        }
      })
      currentWorld.cache.setEvictionListener(event => {
        if (this.worldProvider.getCurrentWorld() !== currentWorld) {
          return
        }
        this.bumpWorldRevision()
        if (event.type === 'chunk') {
          this.pathWorker?.cacheChunkEvict(event.chunkX, event.chunkZ)
        } else {
          this.pathWorker?.cacheRegionEvict(event.regionX, event.regionZ)
        }
      })
      this.cachedWorldListenerTarget = currentWorld
      for (const chunk of currentWorld.cache.getAllCachedChunks()) {
        this.pathWorker.cacheChunk(chunkToCacheMessage(chunk))
      }
      this.bumpWorldRevision()
    }
    if (oldPathWorker !== null) {
      void oldPathWorker.terminate().catch(error => {
        console.error('Baritone: failed to terminate old path worker: ' + String(error))
      })
    }
    if (oldPackerClient !== null) {
      const oldCache = oldWorld?.cache ?? null
      const terminateOld = (): void => {
        void Promise.resolve(oldPackerClient.terminate()).catch(error => {
          console.error('Baritone: failed to terminate old packer worker: ' + String(error))
        })
      }
      if (oldCache === null || !oldCache.hasPendingWork()) {
        oldCache?.save()
        terminateOld()
      } else {
        const flushOldPacker = async (): Promise<void> => {
          try {
            await oldCache.whenIdle()
            oldCache.save()
            await oldPackerClient.terminate()
          } catch (error) {
            console.error('Baritone: failed to flush/terminate old packer worker: ' + String(error))
            terminateOld()
          }
        }
        void flushOldPacker()
      }
    }
  }

  /**
   * Called with the snapshot captured once for a chunkColumnLoad event, before GameEventHandler
   * queues it for packing; the CachedWorld listener mirrors the packed chunk into the path
   * worker when the packer finishes (asynchronously in production).
   */
  handleChunkColumnLoad (snapshot: ChunkSnapshot | null, _chunkX: number, _chunkZ: number): void {
    this.bumpWorldRevision()
    if (snapshot !== null) {
      this.pathWorker?.chunkLoad(snapshot)
    }
  }

  handleChunkColumnUnload (chunkX: number, chunkZ: number): void {
    this.bumpWorldRevision()
    this.pathWorker?.chunkUnload(chunkX, chunkZ)
  }

  handleBlockUpdate (x: number, y: number, z: number, stateId: number): void {
    this.bumpWorldRevision()
    this.pathWorker?.blockUpdate(x, y, z, stateId)
  }

  // ---- lifecycle ----

  /** Registers a cleanup hook run by shutdown() (used by the plugin for its bot wiring). */
  onShutdown (handler: () => void): void {
    this.shutdownHooks.push(handler)
  }

  shutdown (): void {
    if (this.isShutdown) {
      return
    }
    this.isShutdown = true
    // Cancel pathing and release owned controlState keys before uninstalling the tick driver.
    try {
      this.pathingBehavior.forceCancel()
    } catch (error) {
      console.error('Baritone shutdown: failed to cancel pathing: ' + String(error))
    }
    try {
      this.inputOverrideHandler.clearAllKeys()
      this.inputOverrideHandler.releaseOwnedControls()
    } catch (error) {
      console.error('Baritone shutdown: failed to release controls: ' + String(error))
    }
    for (const hook of this.shutdownHooks.splice(0)) {
      hook()
    }
    this.worldBorder.detach()
    const pathWorker = this.pathWorker
    const packerClient = this.packerClient
    this.pathWorker = null
    this.packerClient = null
    if (this.cachedWorldListenerTarget !== null) {
      this.cachedWorldListenerTarget.cache.setChunkListener(null)
      this.cachedWorldListenerTarget.cache.setEvictionListener(null)
      this.cachedWorldListenerTarget = null
    }
    const currentWorld = this.worldProvider.getCurrentWorld()
    const currentCache = currentWorld?.cache ?? null
    if (pathWorker !== null) {
      void pathWorker.terminate().catch(error => {
        console.error('Baritone shutdown: failed to terminate path worker: ' + String(error))
      })
    }
    // Save the closed world once, then wait for in-flight packs, save their chunks, and terminate
    // the packer worker so shutdown does not drop queued cache work.
    this.worldProvider.closeWorld()
    if (packerClient !== null) {
      const terminatePacker = (): void => {
        void Promise.resolve(packerClient.terminate()).catch(error => {
          console.error('Baritone shutdown: failed to terminate packer worker: ' + String(error))
        })
      }
      if (currentCache === null || !currentCache.hasPendingWork()) {
        terminatePacker()
      } else {
        const flushPacker = async (): Promise<void> => {
          try {
            await currentCache.whenIdle()
            currentCache.save()
            await packerClient.terminate()
          } catch (error) {
            console.error('Baritone shutdown: failed to flush packer worker: ' + String(error))
            terminatePacker()
          }
        }
        void flushPacker()
      }
    }
    this.unsubscribeLog()
    const target = this.bot as unknown as { baritone?: Baritone }
    if (target.baritone === this) {
      delete target.baritone
    }
  }
}
