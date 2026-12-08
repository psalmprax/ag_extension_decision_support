/**
 * Which of the top bar's links fit the room beside the logo and the buttons: the most important
 * first, as many as fit whole, shown in page order. Widths come from the page's own fonts, so a
 * longer translation, a larger text setting or a narrower window gives fewer links in the bar and
 * more in the menu, and nothing in the bar ever wraps or runs into its neighbours.
 *
 * @param widths each candidate's width in pixels, in page order (0 when not measured)
 * @param priorities each candidate's rank, in page order: 1 is kept longest
 * @param available the room for links, in pixels
 * @param gap the space between two links, in pixels
 * @returns the indexes of the links to show, in page order
 */
export function linksThatFit(
  widths: readonly number[],
  priorities: readonly number[],
  available: number,
  gap: number,
): number[] {
  if (widths.length !== priorities.length || !(available > 0) || widths.some(width => !(width > 0))) return [];
  const byImportance = widths.map((_, index) => index).sort((a, b) => priorities[a] - priorities[b] || a - b);
  const shown: number[] = [];
  let used = 0;
  for (const index of byImportance) {
    const needed = (shown.length ? gap : 0) + widths[index];
    // Strictly by importance: once one does not fit, a less important one is not shown in its place.
    if (used + needed > available) break;
    shown.push(index);
    used += needed;
  }
  return shown.sort((a, b) => a - b);
}
