// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/IDatatypePost.java

import type { IDatatype } from './IDatatype'
import type { IDatatypeContext } from './IDatatypeContext'

export interface IDatatypePost<T, O> extends IDatatype {
  apply(ctx: IDatatypeContext, original: O | null): T
}
