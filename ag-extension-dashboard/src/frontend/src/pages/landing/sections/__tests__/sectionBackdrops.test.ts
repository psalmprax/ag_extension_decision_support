import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/**
 * Section photos on the landing page. A section that drew its own backdrop at a few percent
 * opacity under a near-solid scrim looked as if it had no picture at all (Trust & safety, reported
 * 6 December 2026). So every section's photo goes through PhotoBackdrop, which keeps it visible, and
 * no two neighbouring sections show the same one.
 */

const SECTIONS = path.resolve(__dirname, '..');
const LANDING_PAGE = path.resolve(SECTIONS, '../../LandingPage.tsx');
const source = (file: string) => readFileSync(path.join(SECTIONS, file), 'utf8');

/** The photos a section shows behind itself: the hero's own blend, or its PhotoBackdrop. */
function backdropPhotos(section: string): string[] {
  const text = source(`${section}.tsx`);
  const pattern = section === 'Hero'
    ? /<DecorativePhoto\s+src="([^"]+)"/g
    : /<PhotoBackdrop\s+src="([^"]+)"/g;
  return [...text.matchAll(pattern)].map(match => match[1]);
}

/** The sections in the order the page shows them: the hero, then the list below the fold. */
function pageOrder(): string[] {
  const list = readFileSync(LANDING_PAGE, 'utf8').match(/BELOW_FOLD_SECTIONS = \[([^\]]+)\]/);
  if (!list) throw new Error('LandingPage.tsx no longer lists BELOW_FOLD_SECTIONS');
  return ['Hero', ...list[1].split(',').map(name => name.trim()).filter(Boolean)];
}

describe('landing section photos', () => {
  it('are drawn through PhotoBackdrop everywhere but the hero, so none is too faint to see', () => {
    const ownBackdrops = readdirSync(SECTIONS)
      .filter(file => file.endsWith('.tsx') && !['Hero.tsx', 'PhotoBackdrop.tsx', 'DecorativePhoto.tsx'].includes(file))
      .filter(file => /<DecorativePhoto\b/.test(source(file)));

    expect(ownBackdrops).toEqual([]);
  });

  it('give the sections that were reported bare a photo', () => {
    for (const section of ['FarmerServices', 'Features', 'TrustAndSafety']) {
      expect(backdropPhotos(section), section).toHaveLength(1);
    }
  });

  it('never show the same photo in two neighbouring sections', () => {
    const order = pageOrder();
    const repeats = order.slice(1).flatMap((section, index) => {
      const before = order[index];
      const shared = backdropPhotos(section).filter(photo => backdropPhotos(before).includes(photo));
      return shared.map(photo => `${before} and ${section} both show ${photo}`);
    });

    expect(repeats).toEqual([]);
  });
});
