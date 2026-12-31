// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/HelpCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { CommandNotFoundException } from '../../api/command/exception/CommandNotFoundException'
import { Paginator } from '../../api/command/helpers/Paginator'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { FORCE_COMMAND_PREFIX } from '../../api/command/IBaritoneChatControl'
import { Command } from '../Command'

export class HelpCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'help', '?')
  }

  execute (label: string, args: IArgConsumer): void {
    args.requireMax(1)
    if (!args.hasAny() || args.is(ArgType.Integer)) {
      Paginator.paginate(
        args,
        new Paginator(
          this.baritone.getCommandManager().getRegistry().descendingStream()
            .filter(command => !command.hiddenFromHelp())
        ),
        () => this.logDirect('All Baritone commands (clickable):'),
        command => `${command.getNames()[0]!} - ${command.getShortDesc()}`,
        FORCE_COMMAND_PREFIX + label,
        (message, color) => this.logDirect(message, color)
      )
    } else {
      const commandName = args.getString().toLowerCase()
      const command = this.baritone.getCommandManager().getCommand(commandName)
      if (command === null) {
        throw new CommandNotFoundException(commandName)
      }
      this.logDirect(`${command.getNames().join(' / ')} - ${command.getShortDesc()}`)
      this.logDirect('')
      command.getLongDesc().forEach(line => this.logDirect(line))
      this.logDirect('')
      this.logDirect('Click to return to the help menu')
    }
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    if (args.hasExactlyOne()) {
      return new TabCompleteHelper()
        .addCommands(this.baritone.getCommandManager())
        .filterPrefix(args.getString())
        .stream()
    }
    return []
  }

  getShortDesc (): string {
    return 'View all commands or help on specific ones'
  }

  getLongDesc (): string[] {
    return [
      'Using this command, you can view detailed help information on how to use certain commands of Baritone.',
      '',
      'Usage:',
      '> help - Lists all commands and their short descriptions.',
      '> help <command> - Displays help information on a specific command.'
    ]
  }
}
