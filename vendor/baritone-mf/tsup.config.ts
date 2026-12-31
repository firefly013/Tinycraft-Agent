import { defineConfig } from 'tsup'

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    clean: true,
    sourcemap: true,
    target: 'node22',
    outDir: 'dist',
    outExtension ({ format }) {
      return { js: format === 'cjs' ? '.cjs' : '.js' }
    }
  },
  {
    entry: {
      'worker/pathWorker': 'src/worker/pathWorker.ts',
      'worker/packerWorker': 'src/worker/packerWorker.ts',
      'worker/elytraWorker': 'src/process/elytra/elytraWorker.ts'
    },
    format: ['esm'],
    dts: false,
    sourcemap: true,
    target: 'node22',
    outDir: 'dist',
    outExtension () {
      return { js: '.mjs' }
    }
  }
])
