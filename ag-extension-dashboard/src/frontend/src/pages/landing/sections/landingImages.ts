/**
 * The landing photos' smaller copies, made by scripts/landing_image_variants.py: <name>-640.webp
 * and <name>-1024.webp for photos wider than those steps. A phone then loads a copy of a few dozen
 * KiB instead of the full photo; the browser picks one from srcset and the sizes the photo shows at.
 */
export const LANDING_IMAGE_STEPS = [640, 1024] as const;

/** Full-bleed photos (section backdrops) are as wide as the screen. */
export const FULL_WIDTH = '100vw';

/** The srcset for a landing photo, given its own width in pixels. */
export function landingSrcSet(src: string, width: number): string {
  const base = src.replace(/\.webp$/, '');
  return [
    ...LANDING_IMAGE_STEPS.filter(step => step < width).map(step => `${base}-${step}.webp ${step}w`),
    `${src} ${width}w`,
  ].join(', ');
}

/** Phones: the 640 copy, when the photo has one. */
export const PHONE_MEDIA = '(max-width: 767px)';

export function phoneCopy(src: string, width: number): string {
  return width > LANDING_IMAGE_STEPS[0] ? `${src.replace(/\.webp$/, '')}-${LANDING_IMAGE_STEPS[0]}.webp` : src;
}
