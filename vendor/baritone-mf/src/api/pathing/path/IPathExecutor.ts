// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/path/IPathExecutor.java

import type { IPath } from '../calc/IPath'

export interface IPathExecutor {
  getPath(): IPath
  getPosition(): number
}
