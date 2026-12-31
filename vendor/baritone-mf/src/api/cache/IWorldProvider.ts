// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/IWorldProvider.java

import type { IWorldData } from './IWorldData'

export interface IWorldProvider {
  getCurrentWorld(): IWorldData | null
  ifWorldLoaded(callback: (worldData: IWorldData) => void): void
}
