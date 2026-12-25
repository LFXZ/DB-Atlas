import esbuild from 'esbuild';
import { build as viteBuild } from 'vite';
import { rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');

rmSync('dist-electron', { recursive: true, force: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' }
};

await esbuild.build({
  ...common,
  entryPoints: ['electron/main.ts'],
  outfile: 'dist-electron/main.js'
});

await esbuild.build({
  ...common,
  entryPoints: ['electron/preload.ts'],
  outfile: 'dist-electron/preload.js'
});

if (!watch) {
  await viteBuild({ configFile: 'vite.config.ts', mode: 'production' });
}
