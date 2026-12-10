// Bundle the server into one CommonJS file for the desktop app, so the app
// does not need tsx, esbuild or the TypeScript source at runtime.
import { build } from 'esbuild';
import fs from 'node:fs';

fs.rmSync('dist-server', { recursive: true, force: true });

await build({
  entryPoints: ['server/index.ts'],
  outfile: 'dist-server/server.cjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  // Vite is only imported in development mode.
  external: ['vite'],
  logLevel: 'info',
});
