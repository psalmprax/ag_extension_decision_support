import { describe, expect, it } from 'vitest';
import { tabsFitBesideAiButton } from '@/components/layout/bottomBarFit';

describe('whether the tab labels fit beside the AI button', () => {
  // English officer labels at 11px: Home, Farmers, AI scan, Knowledge, Menu.
  const english = [28.4, 38.6, 35.2, 49.9, 27.1];

  it('fits English beside the button from 360px, not at 320px', () => {
    // Tabs 29+39+36+50+28 (each rounded up) = 182, plus 8 padding each, 2 between, 12 padding and
    // 2 border for the bar: 244.
    expect(tabsFitBesideAiButton(english, 360)).toBe(true); // 264 available
    expect(tabsFitBesideAiButton(english, 320)).toBe(false); // 224 available
  });

  it('counts a short label as the 28px icon it sits under', () => {
    // 5 × (28 + 8) + 4 × 2 + 12 + 2 = 202, so it fits with 202px beside the button (298px screen).
    expect(tabsFitBesideAiButton([10, 10, 10, 10, 10], 298)).toBe(true);
    expect(tabsFitBesideAiButton([10, 10, 10, 10, 10], 297)).toBe(false);
  });

  it('grows the padding, icons and room for the button with a larger browser text size', () => {
    // At a 20px root: icons 35, padding 10, gaps 2.5, bar padding 15, borders 2; English needs
    // 35+39+36+50+35 + 5 × 10 + 4 × 2.5 + 15 + 2 = 272, and 360 − 15 − 105 = 240 is beside the button.
    expect(tabsFitBesideAiButton(english, 360, 20)).toBe(false);
    expect(tabsFitBesideAiButton(english, 392, 20)).toBe(true); // 272 available
    expect(tabsFitBesideAiButton(english, 391, 20)).toBe(false);
  });

  it('keeps the usual layout until the labels are measured', () => {
    expect(tabsFitBesideAiButton([], 320)).toBe(true);
    expect(tabsFitBesideAiButton([30, 0, 30], 320)).toBe(true);
  });

  it('moves the button for a long translation', () => {
    // French: Accueil, Agriculteurs, Scan IA, Connaissances, Menu.
    expect(tabsFitBesideAiButton([38, 63, 38, 71, 30], 360)).toBe(false);
  });
});
