// TypeScript port host contract for the command system.
//
// Upstream commands call methods on IBaritone and extend Helper for logging/settings. In this
// headless port there is no global Minecraft/BaritoneAPI instance, so the command layer consumes
// this narrower, per-Baritone host shape instead. Task 18's Baritone implements it.
// Process getters and openClick/gameDirectory hooks are optional until those processes land.
// (getGetToBlockProcess() is inherited from IBaritone, which requires it.)

import type { IBaritone } from '../IBaritone'
import type { IPlayerContext } from '../utils/IPlayerContext'
import type { ICommandManager } from './ICommandManager'
import type { ChatFormatting } from './ChatFormatting'

export interface IBaritoneCommandHost extends IBaritone {

  getCommandManager(): ICommandManager

  /** Mirrors Helper.logDirect(String, ChatFormatting) after the multiline split. */
  logDirect(message: string, color?: ChatFormatting): void

  /** Mirrors Helper.logNotification(String, boolean). */
  logNotification(message: string, error?: boolean): void

  /** Resolves `<dataDir>/<name>` for settings load/save (default: SETTINGS_DEFAULT_NAME). */
  settingsFile(name?: string): string

  /** Persists the current settings to the default settings file via SettingsUtil.save. */
  saveSettings(): void


  /** Phase 2 hook: upstream IBaritone.openClick() used by `click`. */
  openClick?(): void

  /** Phase 2 hook: upstream Minecraft.gameDirectory used by `explorefilter`. */
  getGameDirectory?(): string | undefined

  /** Phase 2 hook: upstream BaritoneAPI.getProvider().getWorldScanner() used by `path` and `mine`. */
  getWorldScanner?(): { repack(ctx: IPlayerContext): number } | undefined
}
