// Internal factories for Mask default operations. Kept separate from AbstractMask
// so concrete mask classes never extend a module that imports them.

import { BooleanBinaryOperators } from '../../utils/BooleanBinaryOperators'
import type { Mask } from './Mask'
import type { StaticMask } from './StaticMask'
import { NotMask } from './operator/NotMask'
import { BinaryOperatorMask } from './operator/BinaryOperatorMask'
import { PreComputedMask } from './PreComputedMask'

export function notMask (source: Mask): Mask {
  return new NotMask(source)
}

export function unionMask (a: Mask, b: Mask): Mask {
  return new BinaryOperatorMask(a, b, BooleanBinaryOperators.OR)
}

export function intersectionMask (a: Mask, b: Mask): Mask {
  return new BinaryOperatorMask(a, b, BooleanBinaryOperators.AND)
}

export function xorMask (a: Mask, b: Mask): Mask {
  return new BinaryOperatorMask(a, b, BooleanBinaryOperators.XOR)
}

export function notStaticMask (source: StaticMask): StaticMask {
  return new NotMask.Static(source)
}

export function unionStaticMask (a: StaticMask, b: StaticMask): StaticMask {
  return new BinaryOperatorMask.Static(a, b, BooleanBinaryOperators.OR)
}

export function intersectionStaticMask (a: StaticMask, b: StaticMask): StaticMask {
  return new BinaryOperatorMask.Static(a, b, BooleanBinaryOperators.AND)
}

export function xorStaticMask (a: StaticMask, b: StaticMask): StaticMask {
  return new BinaryOperatorMask.Static(a, b, BooleanBinaryOperators.XOR)
}

export function computeStaticMask (source: StaticMask): StaticMask {
  return new PreComputedMask(source)
}
