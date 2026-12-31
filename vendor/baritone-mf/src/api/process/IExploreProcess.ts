// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IExploreProcess.java
//
// Adaptation: upstream's java.nio.file.Path parameter maps to a Node file path string.

import type { IBaritoneProcess } from './IBaritoneProcess'

export interface IExploreProcess extends IBaritoneProcess {
  explore(centerX: number, centerZ: number): void

  applyJsonFilter(path: string, invert: boolean): void
}
