#!/usr/bin/env node
// Generates src/utils/generated/blockOutlineShapes.ts from the vanilla 1.21.4 server jar.
//
// Usage:
//   node scripts/generateBlockOutlineShapes.mjs /path/to/server-1.21.4.jar /path/to/libraries
//
// server-1.21.4.jar is the obfuscated 1.21.4 dedicated server jar (e.g. from a Mojang server
// distribution's versions/1.21.4/ directory); libraries is the sibling libraries directory
// containing the server's dependency jars. scripts/BlockOutlineShapesDump.java bootstraps the
// vanilla registries and dumps, for every BlockState id in Block.BLOCK_STATE_REGISTRY, the
// boxes of BlockState#getShape(BlockGetter, BlockPos, CollisionContext) (ClipContext.Block.
// OUTLINE) and BlockState#getCollisionShape(...) (ClipContext.Block.COLLIDER), both evaluated
// with vanilla's EmptyBlockGetter (returns air everywhere) and CollisionContext.empty() at
// BlockPos.ZERO.
//
// The script cross-checks every dumped vanilla collision shape against prismarine-block's
// 1.21.4 collision shape table (all states must match exactly; this also validates that state
// ids and box ordering match the TS registry). It then emits only the states whose outline
// shape differs from prismarine-block's collision shape, with shapes interned and boxes in
// [x1, y1, z1, x2, y2, z2] block-local order.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const registryFactory = require('prismarine-registry')
const blockLoader = require('prismarine-block')

const [serverJarArg, librariesArg] = process.argv.slice(2)
if (!serverJarArg || !librariesArg) {
  console.error('Usage: node scripts/generateBlockOutlineShapes.mjs /path/to/server-1.21.4.jar /path/to/libraries')
  process.exit(2)
}
const serverJar = resolve(serverJarArg)
const librariesDir = resolve(librariesArg)
if (!existsSync(serverJar)) {
  console.error(`Server jar not found: ${serverJar}`)
  process.exit(2)
}
if (!existsSync(librariesDir)) {
  console.error(`Libraries directory not found: ${librariesDir}`)
  process.exit(2)
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const JAVA_SOURCE = join(SCRIPT_DIR, 'BlockOutlineShapesDump.java')
const OUT_PATH = resolve(SCRIPT_DIR, '../src/utils/generated/blockOutlineShapes.ts')
const JAVA_CLASS = 'baritone.tools.BlockOutlineShapesDump'

function fail (message) {
  throw new Error(message)
}

function sha256 (data) {
  return createHash('sha256').update(data).digest('hex')
}

function findJars (dir) {
  const jars = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) jars.push(...findJars(full))
    else if (entry.isFile() && entry.name.endsWith('.jar')) jars.push(full)
  }
  return jars.sort()
}

function parseBoxes (text) {
  if (text === '') return []
  return text.split(';').map(boxText => {
    const parts = boxText.split(',').map(Number)
    if (parts.length !== 6 || parts.some(v => !Number.isFinite(v))) {
      fail(`Invalid box: ${boxText}`)
    }
    return parts
  })
}

function boxesEqual (a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const boxA = a[i]
    const boxB = b[i]
    for (let j = 0; j < 6; j++) {
      if (boxA[j] !== boxB[j]) return false
    }
  }
  return true
}

const jarHash = sha256(readFileSync(serverJar))
const jars = [serverJar, ...findJars(librariesDir)]
const classpath = jars.join(':')
const workDir = mkdtempSync(join(tmpdir(), 'baritone-outline-'))
const dumpPath = join(workDir, 'shapes.tsv')
const classesDir = join(workDir, 'classes')
mkdirSync(classesDir)

try {
  const javac = process.env.JAVAC ?? 'javac'
  const java = process.env.JAVA ?? 'java'
  try {
    execFileSync(javac, ['-proc:none', '-cp', classpath, '-d', classesDir, JAVA_SOURCE], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    fail(`javac failed: ${error.stderr ?? error.message}`)
  }
  try {
    execFileSync(java, ['-cp', `${classesDir}:${classpath}`, JAVA_CLASS, dumpPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    fail(`java dump failed: ${error.stderr ?? error.message}\n${error.stdout ?? ''}`)
  }

  const lines = readFileSync(dumpPath, 'utf8').replace(/\r/g, '').trimEnd().split('\n')
  const registry = registryFactory('1.21.4')
  const Block = blockLoader(registry)
  const prismarineStateCount = Object.keys(registry.blocksByStateId).length
  if (lines.length !== prismarineStateCount) {
    fail(`State count mismatch: vanilla dump has ${lines.length}, prismarine registry has ${prismarineStateCount}`)
  }

  const outlineShapes = []
  const shapeIndexByKey = new Map()
  const entries = []
  let outlineDiffCount = 0
  let collisionMatches = 0
  const mismatchedBlocks = new Set()

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const parts = line.split('\t')
    if (parts.length !== 3) fail(`Malformed dump line ${index}: ${JSON.stringify(line)}`)
    const id = Number(parts[0])
    if (id !== index) fail(`Non-sequential state id at line ${index}: ${parts[0]}`)
    const outline = parseBoxes(parts[1])
    const collision = parseBoxes(parts[2])

    const block = Block.fromStateId(id, 0)
    const prismarineCollision = (block.shapes ?? []).map(box => box.map(Number))
    if (!boxesEqual(collision, prismarineCollision)) {
      fail(
        `Vanilla collision shape differs from prismarine-block for state ${id} (${block.name}): ` +
        `vanilla=${JSON.stringify(collision)} prismarine=${JSON.stringify(prismarineCollision)}`
      )
    }
    collisionMatches++

    for (const box of outline) {
      if (box[0] > box[3] || box[1] > box[4] || box[2] > box[5]) {
        fail(`Inverted outline box for state ${id} (${block.name}): ${JSON.stringify(box)}`)
      }
    }

    if (!boxesEqual(outline, prismarineCollision)) {
      outlineDiffCount++
      mismatchedBlocks.add(block.name)
      const key = JSON.stringify(outline)
      let shapeIndex = shapeIndexByKey.get(key)
      if (shapeIndex === undefined) {
        shapeIndex = outlineShapes.length
        outlineShapes.push(outline)
        shapeIndexByKey.set(key, shapeIndex)
      }
      entries.push([id, shapeIndex])
    }
  }

  const canonicalTable = JSON.stringify(entries.map(([id, shapeIndex]) => [id, outlineShapes[shapeIndex]]))
  const tableHash = sha256(canonicalTable)
  const header = [
    '// Generated by scripts/generateBlockOutlineShapes.mjs from the vanilla 1.21.4 server jar.',
    '// Do not edit manually; regenerate with:',
    '//   node scripts/generateBlockOutlineShapes.mjs /path/to/server-1.21.4.jar /path/to/libraries',
    `// server jar sha256: ${jarHash}`,
    `// vanilla block states: ${lines.length}; states with outline != prismarine collision shape: ${outlineDiffCount} (${mismatchedBlocks.size} blocks);`,
    `// unique outline shapes: ${outlineShapes.length}; outline table sha256: ${tableHash}`,
    '//',
    '// Vanilla BlockState#getShape(BlockGetter, BlockPos, CollisionContext) (ClipContext.Block.OUTLINE)',
    '// evaluated with the empty BlockGetter (air everywhere) and CollisionContext.empty() at BlockPos.ZERO.',
    '// Prismarine-block collision shapes match vanilla getCollisionShape under the same convention for',
    '// all states, so only states whose outline differs are stored. Boxes are [x1, y1, z1, x2, y2, z2]',
    '// in block-local coordinates, preserving vanilla box order; shapes are interned.',
    '',
    'const SHAPES: readonly (readonly (readonly number[])[])[] = [',
    ...outlineShapes.map(shape => `  ${JSON.stringify(shape)},`),
    ']',
    '',
    'const ENTRIES: readonly (readonly [number, number])[] = [',
    ...formatEntries(entries),
    ']',
    '',
    'export const BLOCK_OUTLINE_SHAPES: ReadonlyMap<number, readonly (readonly number[])[]> = new Map(',
    '  ENTRIES.map(([stateId, shapeIndex]) => [stateId, SHAPES[shapeIndex]!] as const)',
    ')',
    ''
  ].join('\n')

  mkdirSync(dirname(OUT_PATH), { recursive: true })
  writeFileSync(OUT_PATH, header)

  console.log(`server jar sha256: ${jarHash}`)
  console.log(`states: ${lines.length}`)
  console.log(`vanilla collision == prismarine collision: ${collisionMatches}/${lines.length}`)
  console.log(`states with outline != prismarine collision: ${outlineDiffCount} (${mismatchedBlocks.size} blocks)`)
  console.log(`unique outline shapes: ${outlineShapes.length}`)
  console.log(`outline table sha256: ${tableHash}`)
  console.log(`wrote ${OUT_PATH} (${header.length} bytes)`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}

function formatEntries (pairs) {
  const lines = []
  const perLine = 8
  for (let i = 0; i < pairs.length; i += perLine) {
    const chunk = pairs.slice(i, i + perLine).map(([id, shapeIndex]) => `[${id}, ${shapeIndex}]`)
    lines.push(`  ${chunk.join(', ')},`)
  }
  return lines
}
