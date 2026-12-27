import * as esbuild from 'esbuild';
import { readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const isWatch = process.argv.includes('--watch');
const isProd = process.argv.includes('--prod');

const workerDir = join(process.cwd(), 'src', 'workers');
const workerEntries = existsSync(workerDir)
  ? readdirSync(workerDir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
      .map((f) => ({
        in: join('src', 'workers', f),
        out: join('workers', basename(f, '.ts')),
      }))
  : [];

const commonOptions = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: !isProd,
  minify: isProd,
  external: ['vscode'],
  logLevel: 'info',
};

const extensionCtx = await esbuild.context({
  ...commonOptions,
  entryPoints: [{ in: 'src/extension.ts', out: 'extension' }, ...workerEntries],
  outdir: 'dist',
});

if (isWatch) {
  await extensionCtx.watch();
  console.log('[esbuild] Watching extension + workers...');
} else {
  await extensionCtx.rebuild();
  await extensionCtx.dispose();
}
