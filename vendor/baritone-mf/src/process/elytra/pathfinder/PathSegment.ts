// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/PathSegment.java
import { BlockPos } from '../../../api/utils/BlockPos'

export class PathSegment {
  constructor (
    public readonly finished: boolean,
    public readonly blocks: BlockPos[]
  ) {}
}
