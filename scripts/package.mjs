import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

function runNode(scriptPath, args = []) {
  console.log(`\n> node ${scriptPath} ${args.join(' ')}`);
  execFileSync(process.execPath, [scriptPath, ...args], { stdio: 'inherit', shell: false });
}

function runNpm(args) {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && existsSync(npmExecPath)) {
    runNode(npmExecPath, args);
    return;
  }
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmCmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
}

runNpm(['run', 'typecheck']);
runNpm(['run', 'lint']);
runNpm(['test']);
runNpm(['run', 'build:prod']);
runNode(resolve('scripts/license-audit.mjs'));
runNode(resolve('scripts/security-audit.mjs'));

const vsceBin = resolve('node_modules/@vscode/vsce/vsce');
runNode(vsceBin, ['package', '--no-dependencies']);
console.log('\n[package] VSIX packaged successfully.');
