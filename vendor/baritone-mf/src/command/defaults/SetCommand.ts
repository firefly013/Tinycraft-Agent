// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/SetCommand.java

import { dirname } from 'node:path'
import type { Setting } from '../../api/Settings'
import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { CommandInvalidTypeException } from '../../api/command/exception/CommandInvalidTypeException'
import { ChatFormatting } from '../../api/command/ChatFormatting'
import { Paginator } from '../../api/command/helpers/Paginator'
import { TabCompleteHelper, caseInsensitiveCompare } from '../../api/command/helpers/TabCompleteHelper'
import { FORCE_COMMAND_PREFIX } from '../../api/command/IBaritoneChatControl'
import { SETTINGS_DEFAULT_NAME, SettingsUtil } from '../../api/utils/SettingsUtil'
import { RelativeFile } from '../datatypes/RelativeFile'
import { Command } from '../Command'

export class SetCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'set', 'setting', 'settings')
  }

  execute (_label: string, args: IArgConsumer): void {
    const settings = this.baritone.settings()
    const arg = args.hasAny() ? args.getString().toLowerCase() : 'list'
    if (['s', 'save'].includes(arg)) {
      this.baritone.saveSettings()
      this.logDirect('Settings saved')
      return
    }
    if (['load', 'ld'].includes(arg)) {
      let file = SETTINGS_DEFAULT_NAME
      if (args.hasAny()) {
        file = args.getString()
      }
      // reset to defaults
      SettingsUtil.modifiedSettings(settings).forEach(setting => setting.reset())
      // then load from disk
      SettingsUtil.readAndApply(settings, this.baritone.settingsFile(file), msg => this.logDirect(msg))
      this.logDirect(`Settings reloaded from ${file}`)
      return
    }
    const viewModified = ['m', 'mod', 'modified'].includes(arg)
    const viewAll = ['all', 'l', 'list'].includes(arg)
    const paginate = viewModified || viewAll
    if (paginate) {
      const search = args.hasAny() && args.peekAsOrNull(ArgType.Integer) === null ? args.getString() : ''
      args.requireMax(1)
      const toPaginate = (viewModified ? SettingsUtil.modifiedSettings(settings) : settings.allSettings)
        .filter(setting => !setting.isJavaOnly())
        .filter(setting => setting.getName().toLowerCase().includes(search.toLowerCase()))
        .sort((s1, s2) => caseInsensitiveCompare(s1.getName(), s2.getName()))
      const heading = search.length > 0
        ? `All ${viewModified ? 'modified ' : ''}settings containing the string '${search}':`
        : `All ${viewModified ? 'modified ' : ''}settings:`
      Paginator.paginate(
        args,
        new Paginator(toPaginate),
        () => this.logDirect(heading),
        setting => `${setting.getName()} (${SettingsUtil.settingTypeToString(setting)})`,
        FORCE_COMMAND_PREFIX + `set ${arg} ${search}`,
        (message, color) => this.logDirect(message, color)
      )
      return
    }
    args.requireMax(1)
    const resetting = arg === 'reset'
    const toggling = arg === 'toggle'
    const doingSomething = resetting || toggling
    if (resetting) {
      if (!args.hasAny()) {
        this.logDirect("Please specify 'all' as an argument to reset to confirm you'd really like to do this")
        this.logDirect("ALL settings will be reset. Use the 'set modified' or 'modified' commands to see what will be reset.")
        this.logDirect("Specify a setting name instead of 'all' to only reset one setting")
        return
      } else if (args.peekString().toLowerCase() === 'all') {
        SettingsUtil.modifiedSettings(settings).forEach(setting => setting.reset())
        this.logDirect('All settings have been reset to their default values')
        this.baritone.saveSettings()
        return
      }
    }
    if (toggling) {
      args.requireMin(1)
    }
    const settingName = doingSomething ? args.getString() : arg
    const setting = settings.allSettings.find(
      candidate => candidate.getName().toLowerCase() === settingName.toLowerCase()
    ) ?? null
    if (setting === null) {
      throw new CommandInvalidTypeException(args.consumed(), 'a valid setting')
    }
    if (setting.isJavaOnly()) {
      // ideally it would act as if the setting didn't exist
      // but users will see it in Settings.java or its javadoc
      // so at some point we have to tell them or they will see it as a bug
      throw new CommandInvalidStateException(`Setting ${setting.getName()} can only be used via the api.`)
    }
    if (!doingSomething && !args.hasAny()) {
      this.logDirect(`Value of setting ${setting.getName()}:`)
      this.logDirect(SettingsUtil.settingValueToString(setting))
    } else {
      const oldValue = SettingsUtil.settingValueToString(setting)
      if (resetting) {
        setting.reset()
      } else if (toggling) {
        if (setting.getType() !== 'Boolean') {
          throw new CommandInvalidTypeException(args.consumed(), 'a toggleable setting', 'some other setting')
        }
        const asBoolSetting = setting as Setting<boolean>
        asBoolSetting.value = !asBoolSetting.value
        this.logDirect(`Toggled setting ${setting.getName()} to ${String(asBoolSetting.value)}`)
      } else {
        const newValue = args.getString()
        try {
          SettingsUtil.parseAndApply(settings, arg, newValue)
        } catch (t) {
          console.error(t)
          throw new CommandInvalidTypeException(args.consumed(), 'a valid value', t)
        }
      }
      if (!toggling) {
        this.logDirect(
          `Successfully ${resetting ? 'reset' : 'set'} ${setting.getName()} to ${SettingsUtil.settingValueToString(setting)}`
        )
      }
      this.logDirect(`Old value: ${oldValue}`)
      if (
        (setting.getName() === 'chatControl' && !(setting.value as boolean) && !settings.chatControlAnyway.value) ||
        (setting.getName() === 'chatControlAnyway' && !(setting.value as boolean) && !settings.chatControl.value)
      ) {
        this.logDirect(
          'Warning: Chat commands will no longer work. If you want to revert this change, use prefix control (if enabled) or click the old value listed above.',
          ChatFormatting.RED
        )
      } else if (setting.getName() === 'prefixControl' && !(setting.value as boolean)) {
        this.logDirect(
          'Warning: Prefixed commands will no longer work. If you want to revert this change, use chat control (if enabled) or click the old value listed above.',
          ChatFormatting.RED
        )
      }
    }
    this.baritone.saveSettings()
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    const settings = this.baritone.settings()
    if (args.hasAny()) {
      const arg = args.getString()
      if (args.hasExactlyOne() && !['s', 'save'].includes(args.peekString().toLowerCase())) {
        if (arg.toLowerCase() === 'reset') {
          return new TabCompleteHelper()
            .addModifiedSettings(settings)
            .prepend('all')
            .filterPrefix(args.getString())
            .stream()
        } else if (arg.toLowerCase() === 'toggle') {
          return new TabCompleteHelper()
            .addToggleableSettings(settings)
            .filterPrefix(args.getString())
            .stream()
        } else if (['ld', 'load'].includes(arg.toLowerCase())) {
          // settings always use the directory of the main Minecraft instance
          return RelativeFile.tabComplete(args, dirname(this.baritone.settingsFile()))
        }
        const setting = settings.byLowerName.get(arg.toLowerCase())
        if (setting !== undefined) {
          if (setting.getType() === 'Boolean') {
            const helper = new TabCompleteHelper()
            if (setting.value as boolean) {
              helper.append('true', 'false')
            } else {
              helper.append('false', 'true')
            }
            return helper.filterPrefix(args.getString()).stream()
          } else {
            return [SettingsUtil.settingValueToString(setting)]
          }
        }
      } else if (!args.hasAny()) {
        return new TabCompleteHelper()
          .addSettings(settings)
          .sortAlphabetically()
          .prepend('list', 'modified', 'reset', 'toggle', 'save', 'load')
          .filterPrefix(arg)
          .stream()
      }
    }
    return []
  }

  getShortDesc (): string {
    return 'View or change settings'
  }

  getLongDesc (): string[] {
    return [
      'Using the set command, you can manage all of Baritone\'s settings. Almost every aspect is controlled by these settings - go wild!',
      '',
      'Usage:',
      '> set - Same as `set list`',
      '> set list [page] - View all settings',
      '> set modified [page] - View modified settings',
      '> set <setting> - View the current value of a setting',
      '> set <setting> <value> - Set the value of a setting',
      '> set reset all - Reset ALL SETTINGS to their defaults',
      '> set reset <setting> - Reset a setting to its default',
      '> set toggle <setting> - Toggle a boolean setting',
      '> set save - Save all settings (this is automatic tho)',
      '> set load - Load settings from settings.txt',
      '> set load [filename] - Load settings from another file in your minecraft/baritone'
    ]
  }
}
