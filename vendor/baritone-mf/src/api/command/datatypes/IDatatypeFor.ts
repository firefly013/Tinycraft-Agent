// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/IDatatypeFor.java

import type { IDatatype } from './IDatatype'
import type { IDatatypeContext } from './IDatatypeContext'

export interface IDatatypeFor<T> extends IDatatype {
  get(ctx: IDatatypeContext): T
}
