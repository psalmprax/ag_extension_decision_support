/**
 * Whether the phone tab bar's labels all fit whole when the round AI button sits beside the bar.
 * When they do not (a long translation, a narrow phone), the AI button moves above the bar and the
 * tabs take the whole width: beside it, French, Spanish, Portuguese and Arabic labels were cut
 * at 360px, and on a 320px phone "Menu" ended up under the button.
 *
 * Sizes follow MobileBottomNav, in rem so they grow with the browser's text size: each tab is its
 * label (at least the 1.75rem icon) plus 0.5rem of padding, 0.125rem between tabs, 0.375rem of
 * padding each side of the bar and its 1px borders, 0.75rem from the screen's start edge, and
 * 5.25rem kept for the AI button at the other end. At a 16px root that is 28, 8, 2, 12, 2, 12 and
 * 84px; with a 20px default font every one but the borders is a quarter larger.
 *
 * @param labelWidths each tab label's natural width in pixels (0 when not measured)
 * @param viewportWidth the screen's width in pixels
 * @param rem the root font size in pixels
 */
export function tabsFitBesideAiButton(labelWidths: readonly number[], viewportWidth: number, rem = 16): boolean {
  // Not measured yet (or no layout, as in tests): keep the usual layout.
  if (labelWidths.length === 0 || labelWidths.some(width => !(width > 0))) return true;
  const tabs = labelWidths.reduce((sum, width) => sum + Math.max(1.75 * rem, Math.ceil(width)) + 0.5 * rem, 0);
  const needed = tabs + 0.125 * rem * (labelWidths.length - 1) + 0.75 * rem + 2;
  return needed <= viewportWidth - 0.75 * rem - 5.25 * rem;
}
