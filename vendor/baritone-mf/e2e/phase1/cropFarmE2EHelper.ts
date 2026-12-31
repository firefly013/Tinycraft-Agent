import { Vec3 } from 'vec3'
import type { ServerHarness } from '../harness/server'
import { clearArena, FLOOR_Y, STAND_Y } from './terrain'

export interface WheatCropFarmArena {
  start: Vec3
  /** Mature wheat[age=7] on farmland at (4, 99, 0); crop cell y = STAND_Y. */
  matureCrop: Vec3
  /** Immature wheat[age=0] on farmland at (3, 99, 0); crop cell y = STAND_Y. */
  immatureCrop: Vec3
  matureFarmland: Vec3
  immatureFarmland: Vec3
}

/**
 * Two-cell wheat patch on the usual stone arena floor: mature wheat on one farmland cell and
 * immature wheat on the other, with wheat seeds and a single bone meal in the inventory.
 * The caller disables random ticks so crop ages only change through the bot's bone meal click,
 * and restores randomTickSpeed in a finally covering this setup. One bone meal always leaves
 * wheat immature (vanilla bonemeal growth is +2..5 age). The patch is at x = 3/4, z = 0 so the
 * dropped items (spawned around x = 4.5 with horizontal pop/drift) stay well outside the bot's
 * pickup reach from its (0.5, 100, 0.5) start while it waits for them to land.
 */
export function wheatCropFarmArena(server: ServerHarness, player: string): WheatCropFarmArena {
  const arena = clearArena(server, player)
  server.sendCommand('kill @e[type=!player]')

  const immatureFarmland = new Vec3(3, FLOOR_Y, 0)
  const matureFarmland = new Vec3(4, FLOOR_Y, 0)
  const immatureCrop = new Vec3(3, STAND_Y, 0)
  const matureCrop = new Vec3(4, STAND_Y, 0)

  for (const farmland of [matureFarmland, immatureFarmland]) {
    server.sendCommand(`setblock ${farmland.x} ${FLOOR_Y - 1} ${farmland.z} stone`)
    server.sendCommand(`setblock ${farmland.x} ${farmland.y} ${farmland.z} farmland[moisture=7]`)
  }
  server.sendCommand(`setblock ${matureCrop.x} ${matureCrop.y} ${matureCrop.z} wheat[age=7]`)
  server.sendCommand(`setblock ${immatureCrop.x} ${immatureCrop.y} ${immatureCrop.z} wheat[age=0]`)
  server.sendCommand(`give ${player} wheat_seeds 8`)
  server.sendCommand(`give ${player} bone_meal 1`)

  return { start: arena.start, matureCrop, immatureCrop, matureFarmland, immatureFarmland }
}
