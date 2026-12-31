// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/calc/openset/IOpenSet.java

import type { PathNode } from '../PathNode'

export interface IOpenSet {
  insert(node: PathNode): void
  isEmpty(): boolean
  removeLowest(): PathNode | null
  update(node: PathNode): void
}
