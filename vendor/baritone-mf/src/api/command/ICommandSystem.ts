// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/ICommandSystem.java

import type { IArgParserManager } from './argparser/IArgParserManager'

export interface ICommandSystem {
  getParserManager(): IArgParserManager
}
