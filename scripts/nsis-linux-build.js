// Windows installer build in a Linux container where Wine crashes.
// 1) electron-builder normally runs the NSIS "uninstaller writer" under Wine. Pretending to be
//    macOS Catalina+ makes it use its pure-JS extractor (UninstallerReader) instead.
// 2) That extractor copies the installer's stub in front of the uninstaller data, so the NSIS
//    checksum stored at the end no longer matches and Windows says "Installer integrity check has
//    failed" when the uninstaller runs (this broke updates from InkSign 1.16.0 and earlier).
//    After extracting we recompute the checksum the way NSIS checks it: CRC32 of the file from
//    byte 512 up to the stored CRC (firstheader offset + length_of_all_following_data - 4).
const fs = require('fs');
const zlib = require('zlib');
const Module = require('module');
const orig = Module.prototype.require;

function fixNsisCrc(file) {
  const b = fs.readFileSync(file);
  const sig = Buffer.from([0xef, 0xbe, 0xad, 0xde, 0x4e, 0x75, 0x6c, 0x6c, 0x73, 0x6f, 0x66, 0x74, 0x49, 0x6e, 0x73, 0x74]);
  let pos = -1;
  for (let off = 0; off + 28 <= b.length; off += 512) if (b.subarray(off + 4, off + 20).equals(sig)) { pos = off; break; }
  if (pos < 0) throw new Error(`No NSIS header in ${file}`);
  const end = pos + b.readUInt32LE(pos + 24) - 4;
  const crc = zlib.crc32(b.subarray(512, end)) >>> 0;
  if (b.readUInt32LE(end) !== crc) { b.writeUInt32LE(crc, end); fs.writeFileSync(file, b); }
  console.log(`  • uninstaller checksum ok  file=${file} crc=0x${crc.toString(16)}`);
}

Module.prototype.require = function (id) {
  const m = orig.apply(this, arguments);
  if (/macosVersion$/.test(id) && m && typeof m.isMacOsCatalina === 'function') m.isMacOsCatalina = () => true;
  if (/nsisUtil$/.test(id) && m && m.UninstallerReader && !m.UninstallerReader.__inkCrc) {
    const exec = m.UninstallerReader.exec;
    m.UninstallerReader.exec = async (installerPath, uninstallerPath) => { await exec(installerPath, uninstallerPath); fixNsisCrc(uninstallerPath); };
    m.UninstallerReader.__inkCrc = true;
  }
  return m;
};
