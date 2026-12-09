/**
 * Whether the phone tab bar's labels all fit whole when the round AI button sits beside the bar.
 * When they do not (a long translation, a narrow phone), the AI button moves above the bar and the
 * tabs take the whole width: beside it, French, Spanish, Portuguese and Arabic labels were cut
 * at 360px, and on a 320px phone "Menu" ended up under the button.
 *
 * Sizes follow MobileBottomNav: each tab is its label (at least the 28px icon) plus 8px of padding,
 * 2px between tabs, 6px of padding each side of the bar, 12px from the screen's start edge, and
 * 84px (5.25rem) kept for the AI button at the other end.
 *
 * @param labelWidths each tab label's natural width in pixels (0 when not measured)
 * @param viewportWidth the screen's width in pixels
 */
export function tabsFitBesideAiButton(labelWidths: readonly number[], viewportWidth: number): boolean {
  // Not measured yet (or no layout, as in tests): keep the usual layout.
  if (labelWidths.length === 0 || labelWidths.some(width => !(width > 0))) return true;
  const tabs = labelWidths.reduce((sum, width) => sum + Math.max(28, Math.ceil(width)) + 8, 0);
  const needed = tabs + 2 * (labelWidths.length - 1) + 12;
  return needed <= viewportWidth - 12 - 84;
}
