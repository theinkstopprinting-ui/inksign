// Sign symbol library (Objects › Sign symbols): simple, original geometric symbols drawn as cuttable
// shapes — arrows, no / prohibition, warning, check and cross, an accessible-parking style wheelchair,
// restroom figures — plus ready-made text layouts (store hours, parking, no trespassing). Every symbol
// is one or more closed paths in mm, about 100 mm tall, at the origin.

const circle = (cx, cy, r, n = 72) => { const p = []; for (let i = 0; i <= n; i++) { const a = (i / n) * 2 * Math.PI; p.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }); } return p; };
const rev = (p) => [...p].reverse();
const poly = (pts) => { const p = pts.map(([x, y]) => ({ x, y })); p.push({ ...p[0] }); return p; };
const rect = (x, y, w, h) => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const rot = (p, deg, cx, cy) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return p.map((q) => ({ x: cx + (q.x - cx) * c - (q.y - cy) * s, y: cy + (q.x - cx) * s + (q.y - cy) * c })); };
const arcBand = (cx, cy, r0, r1, a0, a1, n = 48) => {
  const out = [], inn = [];
  for (let i = 0; i <= n; i++) { const a = ((a0 + (a1 - a0) * (i / n)) * Math.PI) / 180; out.push({ x: cx + r1 * Math.cos(a), y: cy + r1 * Math.sin(a) }); inn.push({ x: cx + r0 * Math.cos(a), y: cy + r0 * Math.sin(a) }); }
  const p = [...out, ...inn.reverse()]; p.push({ ...p[0] }); return p;
};
// a straight bar between two points, w wide
const bar = (x0, y0, x1, y1, w) => { const L = Math.hypot(x1 - x0, y1 - y0), nx = (-(y1 - y0) / L) * (w / 2), ny = ((x1 - x0) / L) * (w / 2); return poly([[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]]); };

const arrow = (deg) => [rot(poly([[0, 35], [60, 35], [60, 10], [100, 50], [60, 90], [60, 65], [0, 65]]), deg, 50, 50)];

export const SYMBOLS = [
  { id: 'arrow-r', name: 'Arrow →', group: 'Arrows', parts: () => [{ paths: arrow(0) }] },
  { id: 'arrow-l', name: 'Arrow ←', group: 'Arrows', parts: () => [{ paths: arrow(180) }] },
  { id: 'arrow-u', name: 'Arrow ↑', group: 'Arrows', parts: () => [{ paths: arrow(-90) }] },
  { id: 'arrow-d', name: 'Arrow ↓', group: 'Arrows', parts: () => [{ paths: arrow(90) }] },
  { id: 'arrow-ur', name: 'Arrow ↗', group: 'Arrows', parts: () => [{ paths: arrow(-45) }] },
  { id: 'arrow-2', name: 'Double arrow ↔', group: 'Arrows', parts: () => [{ paths: [poly([[0, 50], [30, 15], [30, 37], [70, 37], [70, 15], [100, 50], [70, 85], [70, 63], [30, 63], [30, 85]])] }] },
  { id: 'chevron', name: 'Chevron ›', group: 'Arrows', parts: () => [{ paths: [poly([[20, 0], [50, 0], [85, 50], [50, 100], [20, 100], [55, 50]])] }] },
  { id: 'turn', name: 'Turn arrow ↱', group: 'Arrows', parts: () => [{ paths: [poly([[10, 100], [10, 45], [25, 25], [60, 25], [60, 5], [95, 37.5], [60, 70], [60, 50], [35, 50], [35, 100]])] }] },
  { id: 'no', name: 'No (circle & slash)', group: 'Signs', color: '#d0202e', parts: () => [{ paths: [circle(50, 50, 50), rev(circle(50, 50, 40))] }, { paths: [rot(rect(50 - 41, 45, 82, 10), 45, 50, 50)] }] },
  { id: 'warning', name: 'Warning triangle', group: 'Signs', color: '#111111', parts: () => [
    { paths: [poly([[50, 2], [100, 92], [0, 92]]), rev(poly([[50, 18], [87, 84], [13, 84]]))], color: '#111111' },
    { paths: [poly([[46, 35], [54, 35], [52.5, 64], [47.5, 64]]), circle(50, 73, 4.5, 36)], color: '#111111' }] },
  { id: 'check', name: 'Check mark ✓', group: 'Signs', color: '#1a8f3c', parts: () => [{ paths: [poly([[5, 55], [18, 42], [38, 62], [85, 15], [98, 28], [38, 88]])] }] },
  { id: 'cross', name: 'Cross ✕', group: 'Signs', color: '#d0202e', parts: () => [{ paths: [rot(rect(-5, 42, 110, 16), 45, 50, 50)] }, { paths: [rot(rect(-5, 42, 110, 16), -45, 50, 50)] }] },
  { id: 'access', name: 'Wheelchair (accessible)', group: 'People', color: '#1f4fa0', parts: () => [
    { paths: [circle(43, 11, 9, 48)] },
    { paths: [bar(41, 25, 45, 58, 9)] },
    { paths: [bar(45, 54, 70, 54, 8)] },
    { paths: [bar(70, 54, 80, 80, 8)] },
    { paths: [bar(43, 37, 63, 37, 6)] },
    { paths: [arcBand(42, 66, 23, 30, 110, 395)] }] },
  { id: 'man', name: 'Restroom — man', group: 'People', parts: () => [
    { paths: [circle(50, 10, 9, 48)] }, { paths: [rect(36, 22, 28, 38)] }, { paths: [rect(25, 22, 9, 32)] }, { paths: [rect(66, 22, 9, 32)] },
    { paths: [rect(37, 62, 11, 38)] }, { paths: [rect(52, 62, 11, 38)] }] },
  { id: 'woman', name: 'Restroom — woman', group: 'People', parts: () => [
    { paths: [circle(50, 10, 9, 48)] }, { paths: [poly([[40, 22], [60, 22], [74, 70], [26, 70]])] }, { paths: [rect(25, 24, 9, 28)] }, { paths: [rect(66, 24, 9, 28)] },
    { paths: [rect(39, 72, 9, 28)] }, { paths: [rect(52, 72, 9, 28)] }] },
  { id: 'divider', name: 'Restroom divider bar', group: 'People', parts: () => [{ paths: [rect(46, 0, 8, 100)] }] },
];

// Text layouts: lines of [text, size mm, bold?] stacked and centred
export const LAYOUTS = [
  { id: 'hours', name: 'Store hours', lines: [['HOURS', 30], ['MON – FRI   9 AM – 5 PM', 12], ['SATURDAY   10 AM – 2 PM', 12], ['SUNDAY   CLOSED', 12]] },
  { id: 'reserved', name: 'Reserved parking', lines: [['RESERVED', 28], ['PARKING', 28], ['VIOLATORS WILL BE TOWED', 9]] },
  { id: 'trespass', name: 'No trespassing', lines: [['NO', 34], ['TRESPASSING', 22], ['VIOLATORS WILL BE PROSECUTED', 8]] },
  { id: 'open', name: 'Open / welcome', lines: [['WELCOME', 30], ['COME IN, WE\'RE OPEN', 12]] },
  { id: 'employees', name: 'Employees only', lines: [['EMPLOYEES', 22], ['ONLY', 30]] },
];
