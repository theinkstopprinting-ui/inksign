// Vinyl color libraries for the Design palette. Screen colors are close approximations of each vinyl
// (a printed swatch card is the only true reference). A color picked from a library keeps the vinyl's
// name on the shape, so cut jobs are named "Oracal 651 · 031 Red" instead of "#c8102e".
const O651 = [
  ['010', 'White', '#ffffff'], ['070', 'Black', '#0a0a0a'], ['019', 'Signal Yellow', '#f5c400'], ['020', 'Golden Yellow', '#f0b400'],
  ['021', 'Yellow', '#ffd500'], ['022', 'Light Yellow', '#fbe96a'], ['025', 'Brimstone Yellow', '#fff04f'], ['030', 'Dark Red', '#8e1b21'],
  ['031', 'Red', '#c8102e'], ['032', 'Light Red', '#e2231a'], ['047', 'Orange Red', '#e4402a'], ['034', 'Orange', '#f26d21'],
  ['035', 'Pastel Orange', '#f58a1f'], ['040', 'Purple', '#5b2a86'], ['042', 'Violet', '#6a3d9a'], ['043', 'Lavender', '#8d6bb8'],
  ['041', 'Pink', '#e4007c'], ['045', 'Soft Pink', '#f2a7c3'], ['046', 'Telemagenta', '#c4007a'], ['049', 'King Blue', '#1f3a93'],
  ['050', 'Dark Blue', '#11285e'], ['051', 'Gentian Blue', '#003e8a'], ['086', 'Brilliant Blue', '#0067b1'], ['057', 'Traffic Blue', '#005387'],
  ['067', 'Blue', '#0055a5'], ['052', 'Azure Blue', '#0075b8'], ['053', 'Light Blue', '#4fa3e0'], ['056', 'Ice Blue', '#a8d8ea'],
  ['066', 'Turquoise', '#00a19a'], ['060', 'Dark Green', '#00573f'], ['061', 'Green', '#00843d'], ['068', 'Grass Green', '#3a9b3c'],
  ['064', 'Yellow Green', '#78be20'], ['062', 'Light Green', '#6cc04a'], ['063', 'Lime-tree Green', '#b5d334'], ['080', 'Brown', '#5b3a1e'],
  ['083', 'Nut Brown', '#6b3f1d'], ['081', 'Light Brown', '#8a5a2b'], ['082', 'Beige', '#d8c39a'], ['073', 'Dark Grey', '#4d4d4d'],
  ['074', 'Middle Grey', '#6e6e6e'], ['071', 'Grey', '#8c8c8c'], ['076', 'Telegrey', '#9c9fa3'], ['072', 'Light Grey', '#b9b9b9'],
  ['090', 'Silver Grey', '#a7a9ac'], ['091', 'Gold', '#b08d2e'], ['092', 'Copper', '#b06a3b'],
];
const O751 = ['010', '070', '020', '021', '025', '030', '031', '032', '034', '040', '041', '049', '050', '052', '053', '057', '060', '061', '063', '071', '072', '073', '080', '082', '090', '091'];

export const VINYL_LIBRARIES = {
  'Oracal 651': O651.map(([no, name, hex]) => ({ hex, name: `Oracal 651 · ${no} ${name}`, short: `${no} ${name}` })),
  'Oracal 751': O651.filter(([no]) => O751.includes(no)).map(([no, name, hex]) => ({ hex, name: `Oracal 751 · ${no} ${name}`, short: `${no} ${name}` })),
};

/** The vinyl name for a color on a shape, or the color itself */
export function vinylName(fill) {
  return (fill && fill.vinyl) || null;
}
