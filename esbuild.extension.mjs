import * as esbuild from 'esbuild';
import { readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const isWatch = process.argv.includes('--watch');
const isProd = process.argv.includes('--prod');

function collectEntries(subDir, outDir) {
  const full = join(process.cwd(), 'src', subDir);
  if (!existsSync(full)) return [];
  return readdirSync(full)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => ({
      in: join('src', subDir, f),
      out: join(outDir, basename(f, '.ts')),
    }));
}

const workerEntries = collectEntries('workers', 'workers');
const lazyEntries = collectEntries('lazy', 'lazy');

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
  entryPoints: [{ in: 'src/extension.ts', out: 'extension' }, ...workerEntries, ...lazyEntries],
  outdir: 'dist',
});

if (isWatch) {
  await extensionCtx.watch();
  console.log('[esbuild] Watching extension + workers + lazy bundles...');
} else {
  await extensionCtx.rebuild();
  await extensionCtx.dispose();
}
