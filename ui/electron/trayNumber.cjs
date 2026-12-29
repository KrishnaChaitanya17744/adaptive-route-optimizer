// Draws a ping value as a 32x32 tray icon (BGRA bitmap), so the number itself is the icon.
const FONT = {
  0: [7, 5, 5, 5, 7],
  1: [2, 6, 2, 2, 7],
  2: [7, 1, 7, 4, 7],
  3: [7, 1, 7, 1, 7],
  4: [5, 5, 7, 1, 1],
  5: [7, 4, 7, 1, 7],
  6: [7, 4, 7, 5, 7],
  7: [7, 1, 1, 1, 1],
  8: [7, 5, 7, 5, 7],
  9: [7, 5, 7, 1, 7],
};
const SIZE = 32;

function trayNumber(ms, [r, g, b]) {
  const text = String(Math.min(999, Math.max(0, Math.round(ms))));
  const [sx, sy] = text.length === 3 ? [3, 5] : [4, 5];
  const gap = text.length === 3 ? 2 : 4;
  const width = text.length * 3 * sx + (text.length - 1) * gap;
  const left = Math.floor((SIZE - width) / 2);
  const top = Math.floor((SIZE - 5 * sy) / 2);
  const px = Buffer.alloc(SIZE * SIZE * 4);
  [...text].forEach((ch, k) => {
    FONT[ch].forEach((bits, row) => {
      for (let col = 0; col < 3; col++) {
        if (!(bits & (4 >> col))) continue;
        for (let y = 0; y < sy; y++)
          for (let x = 0; x < sx; x++) {
            const at = ((top + row * sy + y) * SIZE + left + k * (3 * sx + gap) + col * sx + x) * 4;
            px.set([b, g, r, 255], at);
          }
      }
    });
  });
  return { bitmap: px, size: SIZE };
}

module.exports = { trayNumber };
