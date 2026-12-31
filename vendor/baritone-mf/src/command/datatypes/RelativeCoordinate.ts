// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/RelativeCoordinate.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'

const SCALES_ALIAS_REGEX = /[kKmM]/g
const PATTERN = /^(~?)([+-]?(?:\d+(?:\.\d*)?|\.\d+)[kKmM]?|)$/

export class RelativeCoordinate implements IDatatypePost<number, number | null> {
  static readonly INSTANCE = new RelativeCoordinate()

  apply (ctx: IDatatypeContext, origin: number | null): number {
    const originValue = origin ?? 0.0
    const matcher = PATTERN.exec(ctx.getConsumer().getString())
    if (matcher === null) {
      throw new Error("pattern doesn't match")
    }
    const isRelative = matcher[1]!.length > 0
    const rawOffset = matcher[2]!
    let offset = rawOffset.length === 0 ? 0 : Number(rawOffset.replace(SCALES_ALIAS_REGEX, ''))
    if (rawOffset.toLowerCase().includes('k')) {
      offset *= 1000
    }
    if (rawOffset.toLowerCase().includes('m')) {
      offset *= 1000000
    }
    if (isRelative) {
      return originValue + offset
    }
    return offset
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    const consumer = ctx.getConsumer()
    if (!consumer.has(2) && /^(~|)$/.test(consumer.getString())) {
      return ['~']
    }
    return []
  }
}
