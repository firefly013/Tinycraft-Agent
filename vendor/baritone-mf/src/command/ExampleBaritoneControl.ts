// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/ExampleBaritoneControl.java
//
// Headless port notes:
// - Clickable/hover chat components have no headless equivalent; echoed commands are logged as
//   plain text (" > command") with the same censorRanCommands handling.
// - Tab-complete events are not part of this port's event surface, so onPreTabComplete/tabComplete
//   are omitted.
// - `orderpizza` cannot open a desktop URI; it is left as a no-op that returns false.

import { Behavior } from '../behavior/Behavior'
import type { IBaritone } from '../api/IBaritone'
import type { IBaritoneCommandHost } from '../api/command/IBaritoneCommandHost'
import type { ICommandManager } from '../api/command/ICommandManager'
import { FORCE_COMMAND_PREFIX } from '../api/command/IBaritoneChatControl'
import { CommandNotFoundException } from '../api/command/exception/CommandNotFoundException'
import type { ChatEvent } from '../api/event/events/ChatEvent'
import { ArgConsumer } from './argument/ArgConsumer'
import { CommandManager } from './manager/CommandManager'

export class ExampleBaritoneControl extends Behavior {
  private readonly manager: ICommandManager

  constructor (baritone: IBaritone) {
    super(baritone)
    this.manager = baritone.getCommandManager()
  }

  override onSendChatMessage (event: ChatEvent): void {
    const msg = event.getMessage()
    const settings = this.baritone.settings()
    const prefix = settings.prefix.value
    const forceRun = msg.startsWith(FORCE_COMMAND_PREFIX)
    if ((settings.prefixControl.value && msg.startsWith(prefix)) || forceRun) {
      event.cancel()
      const commandStr = msg.substring(forceRun ? FORCE_COMMAND_PREFIX.length : prefix.length)
      if (!this.runCommand(commandStr) && commandStr.trim().length > 0) {
        new CommandNotFoundException(CommandManager.expand(commandStr)[0]).handle(
          null,
          null,
          this.baritone as unknown as IBaritoneCommandHost
        )
      }
    } else if ((settings.chatControl.value || settings.chatControlAnyway.value) && this.runCommand(msg)) {
      event.cancel()
    }
  }

  private logRanCommand (command: string, rest: string): void {
    if (!this.baritone.settings().echoCommands.value) {
      return
    }
    const msg = command + rest
    const toDisplay = this.baritone.settings().censorRanCommands.value ? command + ' ...' : msg
    this.baritone.logDirect(`> ${toDisplay}`)
  }

  runCommand (msg: string): boolean {
    if (msg.trim().toLowerCase() === 'damn') {
      this.baritone.logDirect('daniel')
      return false
    }
    if (msg.trim().toLowerCase() === 'orderpizza') {
      // Upstream opens a desktop URI here; there is no URI opener in the headless port.
      return false
    }
    if (msg.length === 0) {
      return this.runCommand('help')
    }
    const [label, args] = CommandManager.expand(msg)
    const command = label
    const rest = msg.substring(command.length)
    const argc = new ArgConsumer(this.manager, args)
    if (!argc.hasAny()) {
      const settings = this.baritone.settings()
      const settingName = command.toLowerCase()
      const setting = settings.byLowerName.get(settingName)
      if (setting != null) {
        this.logRanCommand(command, rest)
        if (setting.getType() === 'Boolean') {
          this.manager.execute(`set toggle ${setting.getName()}`)
        } else {
          this.manager.execute(`set ${setting.getName()}`)
        }
        return true
      }
    } else if (argc.hasExactlyOne()) {
      for (const setting of this.baritone.settings().allSettings) {
        if (setting.isJavaOnly()) {
          continue
        }
        if (setting.getName().toLowerCase() !== command.toLowerCase()) {
          continue
        }
        this.logRanCommand(command, rest)
        this.manager.execute(`set ${setting.getName()} ${argc.getString()}`)
        return true
      }
    }
    if (this.manager.getCommand(command) !== null) {
      this.logRanCommand(command, rest)
    }
    return this.manager.executeExpanded(label, args) !== null
  }
}
