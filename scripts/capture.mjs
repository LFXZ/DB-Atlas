import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electronPath from 'electron';

const out = mkdtempSync(path.join(tmpdir(), 'db-atlas-shots-'));
const userData = mkdtempSync(path.join(tmpdir(), 'db-atlas-userdata-'));
mkdirSync(out, { recursive: true });
console.log('[capture] output:', out);
console.log('[capture] userData:', userData);

const child = spawn(electronPath, ['.'], {
  stdio: 'inherit',
  env: { ...process.env, DBX_CAPTURE_SHOTS: out, DBX_USER_DATA: userData }
});

child.on('close', (code) => {
  console.log('[capture] electron exited with', code);
  process.exit(0);
});
