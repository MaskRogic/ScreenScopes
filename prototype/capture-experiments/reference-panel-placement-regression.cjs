'use strict';

const assert = require('node:assert/strict');
const { chooseReferencePanelBounds } = require('./reference-panel-placement.cjs');

const display = { id: 'main', workArea: { x: 0, y: 0, width: 1600, height: 900 } };
const main = { x: 400, y: 100, width: 800, height: 700 };
let result = chooseReferencePanelBounds(main, [display]);
assert.deepEqual(result, { ok: true, displayId: 'main', bounds: { x: 1208, y: 100, width: 360, height: 700 } });
result = chooseReferencePanelBounds({ ...main, x: 900 }, [display]);
assert.deepEqual(result.bounds, { x: 532, y: 100, width: 360, height: 700 });
result = chooseReferencePanelBounds({ ...main, x: 350, width: 900 }, [display]);
assert.equal(result.ok, false);
assert.equal(result.reason, 'no-adjacent-space');
result = chooseReferencePanelBounds({ x: 1700, y: 80, width: 600, height: 500 }, [display, { id: 'second', workArea: { x: 1600, y: 0, width: 1200, height: 900 } }]);
assert.equal(result.displayId, 'second');
assert.equal(result.bounds.x, 2308);
assert.equal(result.bounds.height, 500);
result = chooseReferencePanelBounds({ x: 1400, y: 80, width: 300, height: 500 }, [display, { id: 'right', workArea: { x: 1600, y: 0, width: 900, height: 900 } }]);
assert.equal(result.displayId, 'right');
assert.equal(result.bounds.x, 1708);
result = chooseReferencePanelBounds({ x: -1200, y: 80, width: 300, height: 500 }, [{ id: 'negative', workArea: { x: -1920, y: 0, width: 1920, height: 1080 } }, { id: 'primary', workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]);
assert.equal(result.displayId, 'negative');
assert.equal(result.bounds.x, -892);

const adjacentDisplays = [
  { id: 'left', workArea: { x: 0, y: 0, width: 1600, height: 900 } },
  { id: 'right', workArea: { x: 1600, y: 0, width: 1600, height: 900 } },
];
for (let x = 200; x <= 2000; x += 20) {
  const movingMain = { x, y: 100, width: 800, height: 600 };
  result = chooseReferencePanelBounds(movingMain, adjacentDisplays);
  assert.equal(result.ok, true, `reference stays placeable while main moves at x=${x}: ${JSON.stringify(result)}`);
}

const seamMain = { x: 800, y: 100, width: 800, height: 600 };
result = chooseReferencePanelBounds(seamMain, adjacentDisplays);
assert.equal(result.ok, true);
assert.equal(result.bounds.x, 1608);
assert.equal(result.bounds.width, 360);
assert.equal(result.displayId, 'right');

const negativeAdjacent = [
  { id: 'negative', workArea: { x: -1600, y: 0, width: 1600, height: 900 } },
  { id: 'positive', workArea: { x: 0, y: 0, width: 1600, height: 900 } },
];
result = chooseReferencePanelBounds({ x: -800, y: 100, width: 800, height: 600 }, negativeAdjacent);
assert.equal(result.bounds.x, 8);
assert.equal(result.displayId, 'positive');
result = chooseReferencePanelBounds({ x: 0, y: 100, width: 1600, height: 600 }, negativeAdjacent);
assert.equal(result.bounds.x, -368);
assert.equal(result.displayId, 'negative');

const abstractDipDisplays = [
  { id: 'dip-left', workArea: { x: -1200.5, y: 0, width: 1200.5, height: 675 } },
  { id: 'dip-right', workArea: { x: 0, y: 0, width: 1200.5, height: 675 } },
];
result = chooseReferencePanelBounds({ x: -600, y: 40, width: 600, height: 500 }, abstractDipDisplays);
assert.equal(result.ok, true);
assert.equal(result.bounds.x, 8);

const gappedDisplays = [
  { id: 'left', workArea: { x: 0, y: 0, width: 1600, height: 900 } },
  { id: 'right', workArea: { x: 1620, y: 0, width: 1580, height: 900 } },
];
result = chooseReferencePanelBounds(seamMain, gappedDisplays);
assert.equal(result.ok, true);
assert.equal(result.bounds.x, 432, 'gap fallback places the panel fully to the left');

const offsetDisplays = [
  { id: 'left', workArea: { x: 0, y: 0, width: 1600, height: 900 } },
  { id: 'offset', workArea: { x: 1600, y: 148, width: 1600, height: 752 } },
];
result = chooseReferencePanelBounds(seamMain, offsetDisplays);
assert.equal(result.ok, true);
assert.equal(result.bounds.x, 432, 'missing vertical coverage falls back to the left');

const maxMain = { x: 0, y: 0, width: 1600, height: 900 };
const maxDisplays = [
  display,
  { id: 'neighbor', workArea: { x: 1600, y: 0, width: 1600, height: 900 } },
];
result = chooseReferencePanelBounds(maxMain, maxDisplays, { mode: 'floating' });
assert.equal(result.ok, true);
assert.equal(result.displayId, 'main');
assert.deepEqual(result.bounds, { x: 1232, y: 80, width: 360, height: 812 });
assert.ok(result.bounds.x >= display.workArea.x && result.bounds.x + result.bounds.width <= display.workArea.x + display.workArea.width);
assert.ok(result.bounds.y >= maxMain.y + 80, 'top toolbar remains clear');
assert.ok(result.bounds.y + result.bounds.height <= display.workArea.height - 8, 'bottom inset remains clear');

result = chooseReferencePanelBounds({ x: 1600, y: 0, width: 1600, height: 900 }, maxDisplays, { mode: 'floating' });
assert.equal(result.displayId, 'neighbor', 'a maximized window uses its own screen even when another screen is to the right');
assert.equal(result.bounds.x, 2832);
console.log('Reference panel placement regression passed');
