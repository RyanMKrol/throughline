/** The two shapes an album can have on Instagram, as width over height. It crops every photo in a post to the shape of the first. */
export const SHAPES = { portrait: { ratio: 3 / 4, name: '3:4' }, landscape: { ratio: 3 / 2, name: '3:2' } } as const;
export type Shape = keyof typeof SHAPES | '';

/** The part of a photo that stays, as shares of its width and height, or null when nothing is cut. at is how far along the crop sits, from 0 (left or top) to 1. The pages work it out the same way in sits(). */
export function crop(ratio: number, shape: Shape, at = 0.5): { x: number; y: number; w: number; h: number } | null {
  if (!shape) return null;
  const want = SHAPES[shape].ratio, keep = Math.min(ratio / want, want / ratio);
  if (keep > 0.995) return null;
  return ratio > want ? { x: (1 - keep) * at, y: 0, w: keep, h: 1 } : { x: 0, y: (1 - keep) * at, w: 1, h: keep };
}

/** The same crop in words, for setting it by hand in Lightroom. */
export function cropWords(ratio: number, shape: Shape, at = 0.5): string {
  const c = crop(ratio, shape, at);
  if (!c || !shape) return 'none needed';
  const [start, end] = c.h === 1 ? ['left', 'right'] : ['top', 'bottom'], off = Math.abs(at - 0.5);
  const where = off < 0.06 ? 'in the middle' : `${off >= 0.45 ? 'right at' : off >= 0.25 ? 'towards' : 'a little towards'} the ${at < 0.5 ? start : end}`;
  return `${SHAPES[shape].name}, ${where}. Keeps ${Math.round(c.w * c.h * 100)}%`;
}
