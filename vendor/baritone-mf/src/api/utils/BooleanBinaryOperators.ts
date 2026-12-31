// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BooleanBinaryOperators.java

import type { BooleanBinaryOperator } from './BooleanBinaryOperator'

export const BooleanBinaryOperators = Object.freeze({
  OR: ((a: boolean, b: boolean) => a || b) as BooleanBinaryOperator,
  AND: ((a: boolean, b: boolean) => a && b) as BooleanBinaryOperator,
  XOR: ((a: boolean, b: boolean) => a !== b) as BooleanBinaryOperator
})
