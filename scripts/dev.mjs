import esbuild from 'esbuild';
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import electronPath from 'electron';
import { rmSync } from 'node:fs';

rmSync('dist-electron', { recursive: true, force: true });

await esbuild.build({
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  packages: 'external',
  sourcemap: true,
  entryPoints: ['electron/main.ts', 'electron/preload.ts'],
  outdir: 'dist-electron',
  define: { 'process.env.NODE_ENV': '"development"' }
});

const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls?.local?.[0];

const child = spawn(electronPath, ['.', '--no-sandbox'], {
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: url || 'http://localhost:5183/' }
});

child.on('close', async () => {
  await server.close();
  process.exit(0);
});
