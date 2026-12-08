#!/usr/bin/env node
// Checks a freshly built Windows installer before anyone gets it. Fails (exit 1) when:
//  - the installer is missing or far too small (a failed build leaves a ~190 KB stub)
//  - its NSIS checksum is wrong (Windows would say "Installer integrity check has failed")
//  - the packaged app is missing the page, the theme kit / fonts, the main process or runtime packages
//  - the packaged version doesn't match package.json
// Usage: node scripts/verify-installer.js [release-folder]
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const out = path.resolve(process.argv[2] || path.join(root, pkg.build?.directories?.output || 'release'));
const problems = [];
const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg) => { problems.push(msg); console.log(`  ✗ ${msg}`); };

// NSIS checks: CRC32 of the file from byte 512 up to the stored CRC, which sits at
// firstheader offset + length_of_all_following_data - 4 (see NSIS exehead/fileform.c).
function nsisChecksum(file) {
  const b = fs.readFileSync(file);
  const sig = Buffer.from([0xef, 0xbe, 0xad, 0xde, 0x4e, 0x75, 0x6c, 0x6c, 0x73, 0x6f, 0x66, 0x74, 0x49, 0x6e, 0x73, 0x74]);
  for (let off = 0; off + 28 <= b.length; off += 512) {
    if (!b.subarray(off + 4, off + 20).equals(sig)) continue;
    const end = off + b.readUInt32LE(off + 24) - 4;
    if (end + 4 > b.length) return { ok: false, why: 'NSIS data is cut short' };
    const computed = zlib.crc32(b.subarray(512, end)) >>> 0;
    const stored = b.readUInt32LE(end);
    return { ok: computed === stored, why: `stored 0x${stored.toString(16)}, computed 0x${computed.toString(16)}` };
  }
  return { ok: false, why: 'no NSIS header found' };
}

console.log(`Checking the InkSign ${pkg.version} installer in ${out}`);
const exeName = (pkg.build?.nsis?.artifactName || '${productName} Setup ${version}.exe').replace('${version}', pkg.version).replace('${productName}', pkg.build?.productName || pkg.productName);
const exe = path.join(out, exeName);
if (!fs.existsSync(exe)) bad(`${exeName} was not built`);
else {
  const mb = fs.statSync(exe).size / 1e6;
  if (mb < 80) bad(`${exeName} is only ${mb.toFixed(1)} MB — the build failed part way`);
  else ok(`${exeName} is ${mb.toFixed(1)} MB`);
  const c = nsisChecksum(exe);
  if (c.ok) ok(`installer checksum is right (${c.why})`); else bad(`installer checksum is wrong: ${c.why}`);
}
const uninst = fs.readdirSync(out).find((f) => f.endsWith('__uninstaller.exe'));
if (uninst) {
  const c = nsisChecksum(path.join(out, uninst));
  if (c.ok) ok(`uninstaller checksum is right (${c.why})`); else bad(`uninstaller checksum is wrong: ${c.why}`);
}

const asarFile = path.join(out, 'win-unpacked', 'resources', 'app.asar');
if (!fs.existsSync(asarFile)) bad('win-unpacked/resources/app.asar is missing');
else {
  const asar = require('@electron/asar');
  const files = new Set(asar.listPackage(asarFile).map((f) => f.replace(/\\/g, '/')));
  const need = [
    '/package.json', '/electron/main.js', '/electron/preload.js', '/dist/index.html',
    '/dist/theme/themes.css', '/dist/theme/midnight.css', '/dist/theme/theme-picker.js',
    '/dist/theme/fonts/poppins-latin-400-normal.woff2', '/dist/theme/fonts/poppins-latin-600-normal.woff2',
    '/dist/theme/fonts/jetbrains-mono-latin-wght-normal.woff2',
    '/node_modules/pdf-lib/package.json', '/node_modules/qrcode-generator/package.json', '/node_modules/electron-updater/package.json',
  ];
  const missing = need.filter((f) => !files.has(f));
  if (missing.length) bad(`the app is missing: ${missing.join(', ')}`); else ok(`the app has its page, theme kit, fonts and runtime packages (${files.size} files)`);
  if (![...files].some((f) => /^\/dist\/assets\/.+\.js$/.test(f))) bad('the app has no built scripts in dist/assets');
  const html = asar.extractFile(asarFile, 'dist/index.html').toString();
  if (!/theme\/themes\.css/.test(html) || !/theme\/theme-picker\.js/.test(html)) bad('dist/index.html does not load the theme kit');
  const inner = JSON.parse(asar.extractFile(asarFile, 'package.json').toString());
  if (inner.version !== pkg.version) bad(`the packaged app says ${inner.version}, package.json says ${pkg.version}`); else ok(`packaged version is ${inner.version}`);
}

if (problems.length) { console.log(`\nInstaller check FAILED (${problems.length} problem${problems.length > 1 ? 's' : ''}). Do not hand this installer out.`); process.exit(1); }
console.log('\nInstaller check passed.');
