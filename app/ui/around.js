// How far the land around a map's dark sheet reaches: the around sheet is `down` times the sheet's height and `shape`
// times as wide as it is tall, about the sheet's centre. That is 3 times the width of a 3:2 sheet and 4.5 times the
// width of a square one: a card or a view is never taller than a sheet's shape, so it reaches further across, and a
// Sessions list card whose route spans a sheet's height stays inside it. tools/terrain/around.mjs draws the sheet and
// the app places it, both from these numbers.
export const AROUND = { down: 2, shape: 2.25 };

/** The rectangle the around sheet covers when the sheet covers `{ x, y, width, height }`. */
export function aroundRect({ x, y, width, height }) {
  const high = height * AROUND.down;
  const wide = high * AROUND.shape;
  return { x: x + (width - wide) / 2, y: y + (height - high) / 2, width: wide, height: high };
}
