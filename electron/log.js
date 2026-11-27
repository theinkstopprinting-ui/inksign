// A plain log file (userData/logs/inksign.log): errors, notices and job problems, so a support file can
// show what happened. Kept under 2 MB (the older half moves to inksign.old.log).
const fs = require('fs');
const path = require('path');

let file = null;
function init(dir) {
  const d = path.join(dir, 'logs');
  fs.mkdirSync(d, { recursive: true });
  file = path.join(d, 'inksign.log');
}
function log(level, ...parts) {
  if (!file) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${parts.map((p) => (p instanceof Error ? (p.stack || p.message) : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, file.replace(/\.log$/, '.old.log'));
    fs.appendFileSync(file, line);
  } catch { /* logging must never break anything */ }
}
function tail(lines = 400) {
  try {
    const parts = [file.replace(/\.log$/, '.old.log'), file].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8'));
    return parts.join('').split('\n').slice(-lines).join('\n');
  } catch { return ''; }
}
module.exports = { init, log, tail, file: () => file };
