// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ElytraCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { ChatFormatting } from '../../api/command/ChatFormatting'
import type { Goal } from '../../api/pathing/goals/Goal'
import { Command } from '../Command'
import { seedToBigInt } from '../../process/elytra/seed'

const OLD_2B2T_SEED = -4100785268875389365n
const NEW_2B2T_SEED = 146008555100680n

export class ElytraCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'elytra')
  }

  execute (_label: string, args: IArgConsumer): void {
    const customGoalProcess = this.baritone.getCustomGoalProcess()
    const elytra = this.baritone.getElytraProcess()
    const settings = this.baritone.settings()
    if (args.hasExactlyOne() && args.peekString() === 'supported') {
      this.logDirect(elytra.isLoaded() ? 'yes' : ElytraCommand.unsupportedSystemMessage())
      return
    }
    if (!elytra.isLoaded()) {
      throw new CommandInvalidStateException(ElytraCommand.unsupportedSystemMessage())
    }

    if (!args.hasAny()) {
      if (settings.elytraTermsAccepted.value) {
        if (this.detectOn2b2t()) {
          this.warn2b2t()
        }
      } else {
        this.gatekeep()
      }
      const iGoal: Goal | null = customGoalProcess.mostRecentGoal()
      if (iGoal === null) {
        throw new CommandInvalidStateException('No goal has been set')
      }
      try {
        elytra.pathTo(iGoal)
      } catch (error) {
        throw new CommandInvalidStateException(error instanceof Error ? error.message : String(error))
      }
      return
    }

    const action = args.getString()
    switch (action) {
      case 'reset': {
        try {
          elytra.resetState()
        } catch (error) {
          throw new CommandInvalidStateException(error instanceof Error ? error.message : String(error))
        }
        this.logDirect('Reset state but still flying to same goal')
        break
      }
      case 'repack': {
        elytra.repackChunks()
        this.logDirect('Queued all loaded chunks for repacking')
        break
      }
      default: {
        throw new CommandInvalidStateException('Invalid action')
      }
    }
  }

  private warn2b2t (): void {
    const settings = this.baritone.settings()
    if (settings.elytraPredictTerrain.value) {
      const seed = seedToBigInt(settings.elytraNetherSeed.value)
      if (seed !== NEW_2B2T_SEED && seed !== OLD_2B2T_SEED) {
        this.logDirect("It looks like you're on 2b2t, but elytraNetherSeed is incorrect.")
        this.logDirect(this.suggest2b2tSeeds())
      }
    }
  }

  private suggest2b2tSeeds (): string {
    return 'Within a few hundred blocks of spawn/axis/highways/etc, the terrain is too fragmented to be predictable. ' +
      'Baritone Elytra will still work, just with backtracking. ' +
      'However, once you get more than a few thousand blocks out, you should try the older seed (click here). ' +
      "Once you're further out into newer terrain generation (this includes everything up through 1.12), you should try the newer seed (click here). " +
      'Once you get into 1.19 terrain, the terrain becomes unpredictable again, due to custom non-vanilla generation, and you should set #elytraPredictTerrain to false. '
  }

  private gatekeep (): void {
    const settings = this.baritone.settings()
    const prefix = settings.prefix.value
    let gatekeep = ''
    gatekeep += 'To disable this message, enable the setting elytraTermsAccepted\n'
    gatekeep += 'Baritone Elytra is an experimental feature. It is intended for long distance travel in the Nether but will also work in the Overworld, using fireworks for vanilla boost. It will not work with any other mods ("hacks") for non-vanilla boost. '
    gatekeep += 'If you want Baritone to attempt to take off from the ground for you, you can enable the elytraAutoJump setting (not advisable on laggy servers!). '
    gatekeep += 'If you want Baritone to go slower, enable the elytraConserveFireworks setting and/or decrease the elytraFireworkSpeed setting. '
    gatekeep += 'Baritone Elytra for use in the '
    gatekeep += 'Nether'
    gatekeep += ', '
    gatekeep += 'wants to know the seed'
    gatekeep += ' of the world you are in. If it doesn\'t have the correct seed, it will frequently backtrack. It uses the seed to generate terrain far beyond what you can see, since terrain obstacles in the Nether can be much larger than your render distance. '
    gatekeep += '\n'
    if (this.detectOn2b2t()) {
      let gatekeep5 = "It looks like you're on 2b2t. Terrain prediction can be used but new nether terrain can not be predicted on 2b2t. "
      gatekeep5 += this.suggest2b2tSeeds()
      if (!settings.elytraPredictTerrain.value) {
        gatekeep5 += prefix + 'elytraPredictTerrain is currently disabled. '
      } else {
        const currentSeed = seedToBigInt(settings.elytraNetherSeed.value)
        if (currentSeed === NEW_2B2T_SEED) {
          gatekeep5 += 'You are using the newer seed. '
        } else if (currentSeed === OLD_2B2T_SEED) {
          gatekeep5 += 'You are using the older seed. '
        } else {
          gatekeep5 += 'Defaulting to the newer seed. '
          settings.elytraNetherSeed.value = NEW_2B2T_SEED
        }
      }
      gatekeep += gatekeep5
    } else {
      if (seedToBigInt(settings.elytraNetherSeed.value) === NEW_2B2T_SEED) {
        let gatekeep5 = "Baritone doesn't know the seed of your world. Set it with: " + prefix + 'set elytraNetherSeed seedgoeshere\n'
        gatekeep5 += 'For the time being, elytraPredictTerrain is defaulting to false since the seed is unknown.'
        gatekeep += gatekeep5
        settings.elytraPredictTerrain.value = false
      } else {
        if (settings.elytraPredictTerrain.value) {
          const gatekeep5 = 'Baritone Elytra is predicting terrain assuming that ' + settings.elytraNetherSeed.value +
            ' is the correct seed. Change that with ' + prefix + 'set elytraNetherSeed seedgoeshere, or disable it with ' +
            prefix + 'set elytraPredictTerrain false'
          gatekeep += gatekeep5
        } else {
          const gatekeep5 = "Baritone Elytra is not predicting terrain. If you don't know the seed, this is the correct thing to do. If you do know the seed, input it with " +
            prefix + 'set elytraNetherSeed seedgoeshere, and then enable it with ' + prefix + 'set elytraPredictTerrain true'
          gatekeep += gatekeep5
        }
      }
    }
    this.logDirect(gatekeep)
  }

  private detectOn2b2t (): boolean {
    const ip = this.ctx.currentServerIp?.() ?? null
    return ip !== null && ip.toLowerCase().includes('2b2t.org')
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    const helper = new TabCompleteHelper()
    if (args.hasExactlyOne()) {
      helper.append('reset', 'repack', 'supported')
    }
    return helper.filterPrefix(args.getString()).stream()
  }

  getShortDesc (): string {
    return 'elytra time'
  }

  getLongDesc (): string[] {
    return [
      'The elytra command tells baritone to, in the nether, automatically fly to the current goal.',
      '',
      'Usage:',
      '> elytra - fly to the current goal',
      '> elytra reset - Resets the state of the process, but will try to keep flying to the same goal.',
      '> elytra repack - Queues all of the chunks in render distance to be given to the native library.',
      '> elytra supported - Tells you if baritone ships a native library that is compatible with your PC.'
    ]
  }

  private static unsupportedSystemMessage (): string {
    const osArch = process.arch === 'x64' ? 'amd64' : process.arch === 'ia32' ? 'x86' : process.arch
    const osName = process.platform === 'linux'
      ? 'Linux'
      : process.platform === 'win32'
        ? 'Windows 10'
        : process.platform === 'darwin' ? 'Mac OS X' : process.platform
    return `Failed loading native library. Your CPU is ${osArch} and your operating system is ${osName}. Supported architectures are 64 bit x86, and 64 bit ARM. Supported operating systems are Windows, Linux, and Mac`
  }
}
