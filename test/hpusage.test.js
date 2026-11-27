const test = require('node:test');
const assert = require('node:assert/strict');
const { parseProductUsage } = require('../electron/lib/hpStatus');

test('HP lifetime ink counters are read per color in ml, and the printed area in sq ft', () => {
  const xml = `<pudyn:ProductUsageDyn xmlns:dd="x"><pudyn:ConsumableSubunit>
    <pudyn:ConsumableUsage><dd:MarkerColor>Cyan</dd:MarkerColor><dd:CumulativeMarkingAgentUsed><dd:ValueFloat>812.5</dd:ValueFloat><dd:Unit>milliliters</dd:Unit></dd:CumulativeMarkingAgentUsed></pudyn:ConsumableUsage>
    <pudyn:ConsumableUsage><dd:MarkerColor>Black</dd:MarkerColor><dd:CumulativeMarkingAgentUsed><dd:ValueFloat>1.2</dd:ValueFloat><dd:Unit>liters</dd:Unit></dd:CumulativeMarkingAgentUsed></pudyn:ConsumableUsage>
  </pudyn:ConsumableSubunit><dd:TotalAreaPrinted><dd:ValueFloat>100</dd:ValueFloat><dd:Unit>squareMeters</dd:Unit></dd:TotalAreaPrinted></pudyn:ProductUsageDyn>`;
  const r = parseProductUsage(xml);
  assert.equal(r.inkMl.Cyan, 812.5);
  assert.equal(r.inkMl.Black, 1200);
  assert.equal(r.totalMl, 2012.5);
  assert.ok(Math.abs(r.areaSqFt - 1076.39) < 0.01);
  assert.equal(parseProductUsage('<x/>').totalMl, null);
});
