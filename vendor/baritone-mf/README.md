# baritone-mf

Baritone (Minecraft Java 1.21.4, [cabaletta/baritone](https://github.com/cabaletta/baritone)) ported to
[Mineflayer](https://github.com/PrismarineJS/mineflayer) as a TypeScript library / plugin.

Licensed under LGPL-3.0. Derived from cabaletta/baritone — see NOTICE.

## Usage

```ts
import mineflayer from 'mineflayer'
import baritone, { GoalBlock } from 'baritone-mf'

const bot = mineflayer.createBot({ host: 'localhost', username: 'bot', version: '1.21.4' })
bot.loadPlugin(baritone)

bot.once('spawn', async () => {
  // Programmatic API (upstream Baritone semantics)
  bot.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(100, 64, 200))

  // Or via commands
  bot.baritone.getCommandManager().execute('goto 100 64 200')
  bot.baritone.getCommandManager().execute('mine diamond_ore')
  bot.baritone.getCommandManager().execute('set allowParkour true')
})
```

Options per bot: `bot.loadPlugin(createBaritonePlugin({ dataDir, chatControl, logger, workerSetupModule }))`.
A bot can only have one Baritone instance; loading twice is a no-op. Shutdown happens on the bot's
`end`/`kicked` events (workers are terminated, listeners detached, held inputs released).

## What is implemented

- Pathfinding core: A* (segmented, incremental timeout backoff, splicing / cutoff), the full movement
  set (traverse, ascend/descend, diagonal, pillar, parkour + parkour place, downward, fall, bridge,
  swim), Look/Input override behaviors, PathExecutor, PathingBehavior with worker-backed search.
- Processes: CustomGoal, GetToBlock, Mine, Follow, Farm, Explore, Backfill, InventoryPauser, Builder
  (schematic placement), Elytra (nether pathfinder + flight behavior in a worker).
- Goals: the upstream goal set (`GoalBlock`, `GoalXZ`, `GoalNear`, `GoalComposite`, ...) plus the
  serializable goal codecs used across the worker boundary. Custom goals can be registered with
  `registerGoalCodec`.
- Commands: the Baritone command system with upstream command set (`goto`, `goal`, `mine`, `explore`,
  `follow`, `farm`, `build`, `tunnel`, `surface`, `litematica`, `sel`, `waypoints`, `elytra`, `set`,
  `pause`/`resume`/`cancel`, ...), argument autocompletion and `chatControl` (`#goto ...` in chat).
- Settings: all upstream settings, per-bot values, load/save to `<dataDir>/settings.txt`, `set`/`set save`.
- World cache: 2-bit chunk cache (packed from loaded chunks), disk persistence, `repack`/`saveall`/
  `reloadall`, waypoints, selection.
- Schematics: Sponge v1/v2, MCEdit, Litematica v7 readers and schematic wrappers/masks.

## Architecture notes

- Per-bot `Baritone` instance: settings, behaviors, processes, workers, cache and command manager are
  all per bot (no process-wide state besides caches keyed by world).
- Search runs in a `worker_threads` worker (world mirror + 2-bit cache mirror, snapshot semantics);
  PathingBehavior consumes worker-authoritative movement steps. Elytra pathfinding runs in its own
  worker; the per-tick flight solver runs on the main thread (see Known limitations).
- Block state / registry data comes from prismarine-registry / prismarine-block / minecraft-data for
  1.21.4; vanilla 1.21.4 semantics (block shapes, tool speeds, loot-table drops, block-state
  rotate/mirror) are reproduced by generated tables and dedicated modules.
- Chunk packing and world scanning run on dedicated `worker_threads` workers: `CachedWorld` packs
  snapshots asynchronously through `PackerClient`, and `MineProcess`/`GetToBlockProcess` scans run in
  a separate scan worker (mirrored world/cache snapshot, periodic rescans while exploring, automatic
  main-thread fallback when the worker fails).
- Block shapes: movement/collision uses prismarine's collision shapes; ray-target/outline shapes come
  from a generated 1.21.4 table (`scripts/BlockOutlineShapesDump.java` +
  `scripts/generateBlockOutlineShapes.mjs`) so crops, torches, flowers, etc. are targetable like
  vanilla.
- Mineflayer physics is extended at runtime (wrap of `bot.physics.simulatePlayer` + entity state
  patches) for swimming, pose/eye-height/collision-box changes, sprinting, exact 1.21.4 water depth
  strider/slow-falling/ground-jump/climbable travel and the `start_fall_flying` bridge used by
  Elytra auto-jump — no fork or npm override needed. The bot must be running with mineflayer's
  built-in physics enabled.
- Inventory/throwaway selection goes through `InventoryBehavior` (with `requestSwapWithHotBar` for
  `allowInventory`); `LookBehavior` tracks the server rotation from outgoing `look`/`position_look`
  packets for SERVER/free-look modes.

## Known limitations

- **Elytra flight solver** runs on the main thread once per flying tick (measured on a real server:
  ~6–14 ms average, p95 ~14–36 ms, spikes up to ~100 ms under load). Nether pathfinding/terrain
  generation runs in its own worker. Moving the solver to a worker would need a second mirrored
  raytrace state, so it was left synchronous.
- **Nether terrain prediction** (upstream `ChunkGeneratorHell` port) is bit-identical to the
  upstream Java implementation, but that implementation itself does not model modern 1.21.4 nether
  terrain: against real loaded nether chunks it matches ~96% of solid bits over all heights / ~89%
  in the active y33–127 range, missing biomes/surface/features/bedrock. `elytraPredictTerrain`
  keeps its upstream default `false`; enabling it is a collision risk where predictions say air.
- **`click` command / `openClick`**: upstream opens a client GUI screen; headless has no screen, so
  the command reports `openClick is not available`. **`SchematicaCommand`** is ported but registered
  commented-out exactly like upstream.
- **Seed / Long settings**: 64-bit values outside JS integer range are stored as `bigint`
  (`elytraNetherSeed` is typed `number | bigint`); parsing/saving round-trips exact 64-bit values.
- **Builder placement** predictions cover all 955 BlockItems without throwing, but are bounded by
  prismarine's static collision/support shape data (no per-context shape overrides). The builder
  snapshot cache invalidates through Baritone's own event bus (disabled if no bus is attached).
- **Physics residuals** (prismarine-physics is not forked): fluid-current ordering/flow formula,
  prismarine's legacy water-box detection, and some flying / minor-collision sprint / lava / land
  approximations remain documented in `src/mineflayer/physicsExtension.ts`.
- **Block outline table** was generated with an empty world/context (`BlockState#getShape`), so
  entity-sensitive shapes (e.g. light-block/scaffolding/shulker/moving-piston context overrides) are
  not modelled. `VecUtils.calculateBlockCenter` uses collision shapes like upstream; `RotationUtils`
  uses the outline (`getShape`) shape like upstream.
- **Tracked entities' `onGround`** is derived from velocity and a support-block check (mineflayer
  doesn't simulate non-player entities); this is accurate for dropped items/mobs in normal play but
  is not a full entity physics simulation.
- E2E suites share `e2e/.runtime` per worktree; run them serially in one worktree (do not run two
  suites against the same runtime directory concurrently).

## Development

```sh
npm test                      # unit tests (vitest)
npm run typecheck
npm run build                 # ESM + CJS + d.ts + dist/worker/*.mjs
npx vitest run --config vitest.e2e.config.ts e2e/phase1/terrainSmoke.test.ts
npx vitest run --config vitest.e2e.config.ts e2e/phase1/*.e2e.test.ts e2e/phase1/terrainSmoke.test.ts
```

E2E acceptance tests run against a real 1.21.4 dedicated server (`e2e/harness`, Java 21 required) —
see `e2e/phase1/SCENARIOS.md`.

Design and plans live in `docs/superpowers/`.
