// Serialize/deserialize BlockOptionalMetaLookup state sets across the worker boundary.

import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import type { ScanFilterEntry } from './protocol'

export function serializeScanFilter (filter: BlockOptionalMetaLookup): ScanFilterEntry[] {
  return filter.blocks().map(bom => ({
    block: bom.getBlock().name,
    stateIds: [...bom.stateHashes()]
  }))
}
