#!/usr/bin/env node
// One command for the Windows installer: npm run dist:win
//  1. builds the page (vite)
//  2. builds the NSIS installer — on Linux with scripts/nsis-linux-build.js (no Wine; fixes the
//     uninstaller checksum), on Windows natively
//  3. runs scripts/verify-installer.js and fails if anything is wrong
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'release');
const run = (cmd, args, env = {}) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } });
  if (r.status !== 0) { console.error(`\n${cmd} failed (exit ${r.status}).`); process.exit(r.status || 1); }
};

fs.rmSync(out, { recursive: true, force: true });
run(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build']);
const builder = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
const pre = process.platform === 'win32' ? [] : ['-r', path.join(__dirname, 'nsis-linux-build.js')];
run(process.execPath, [...pre, builder, '--win', 'nsis', '--publish', 'never'], { CSC_IDENTITY_AUTO_DISCOVERY: 'false', WINEDEBUG: '-all' });
run(process.execPath, [path.join(__dirname, 'verify-installer.js'), out]);
