import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { LANDING_IMAGE_STEPS, landingSrcSet } from '../landingImages';
import { LOGO_ICON_SRC } from '@/lib/brandAssets';

const PUBLIC = path.resolve(__dirname, '../../../../../public');
const LANDING = path.join(PUBLIC, 'images/landing');

/** A WebP file's width from its header (lossy VP8, lossless VP8L or extended VP8X). */
function webpWidth(file: string): number {
  const b = fs.readFileSync(file);
  const chunk = b.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return 1 + b.readUIntLE(24, 3);
  if (chunk === 'VP8L') return 1 + (b.readUInt16LE(21) & 0x3fff);
  return b.readUInt16LE(26) & 0x3fff;
}

describe('landing photo copies', () => {
  it('offers each step below the photo width, then the photo itself', () => {
    expect(landingSrcSet('/images/landing/hero-aerial.webp', 1376)).toBe(
      '/images/landing/hero-aerial-640.webp 640w, /images/landing/hero-aerial-1024.webp 1024w, /images/landing/hero-aerial.webp 1376w',
    );
    expect(landingSrcSet('/images/landing/farmer-inspecting-ear.webp', 999)).toBe(
      '/images/landing/farmer-inspecting-ear-640.webp 640w, /images/landing/farmer-inspecting-ear.webp 999w',
    );
  });

  it('has every copy the srcset names, at the width it says, for every landing photo', () => {
    const originals = fs.readdirSync(LANDING).filter(f => f.endsWith('.webp') && !/-(\d+|thumb)\.webp$/.test(f));
    expect(originals.length).toBeGreaterThan(5);
    for (const file of originals) {
      const width = webpWidth(path.join(LANDING, file));
      for (const entry of landingSrcSet(`/images/landing/${file}`, width).split(', ')) {
        const [src, w] = entry.split(' ');
        const copy = path.join(PUBLIC, src);
        expect(fs.existsSync(copy), `${src} is missing: run scripts/landing_image_variants.py`).toBe(true);
        expect(webpWidth(copy), src).toBe(Number(w.replace('w', '')));
      }
    }
    expect(LANDING_IMAGE_STEPS).toEqual([640, 1024]);
  });

  it('has the small logo', () => {
    expect(fs.existsSync(path.join(PUBLIC, LOGO_ICON_SRC))).toBe(true);
  });
});
