// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/CommandSystem.java

import type { ICommandSystem } from '../api/command/ICommandSystem'
import type { IArgParserManager } from '../api/command/argparser/IArgParserManager'
import { ArgParserManager } from './argparser/ArgParserManager'

export class CommandSystem implements ICommandSystem {
  static readonly INSTANCE = new CommandSystem()

  getParserManager (): IArgParserManager {
    return ArgParserManager.INSTANCE
  }
}
