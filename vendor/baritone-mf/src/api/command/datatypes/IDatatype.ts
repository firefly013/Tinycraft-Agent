// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/IDatatype.java

import type { IDatatypeContext } from './IDatatypeContext'

export interface IDatatype {
  tabComplete(ctx: IDatatypeContext): string[]
}
