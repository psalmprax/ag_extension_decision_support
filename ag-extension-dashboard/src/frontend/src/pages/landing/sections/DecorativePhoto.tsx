import React from 'react';
import { FULL_WIDTH, PHONE_MEDIA, landingSrcSet, phoneCopy } from './landingImages';

interface DecorativePhotoProps {
  src: string;
  width: number;
  height: number;
  className: string;
  style?: React.CSSProperties;
  /** Lazy below the first screen; eager for the hero's own backdrop. */
  loading?: 'lazy' | 'eager';
}

/**
 * A photo used as a backdrop: faint, behind a dark scrim, with no text alternative (alt=""). Phones
 * get the 640 copy whatever their pixel density, because at this opacity a sharper copy changes
 * nothing anyone can see; wider screens choose from the copies by width. The picture element takes
 * no box of its own (display: contents), so the image keeps its classes' size and position.
 */
export function DecorativePhoto({ src, width, height, className, style, loading = 'lazy' }: DecorativePhotoProps) {
  return (
    <picture className="contents">
      <source media={PHONE_MEDIA} srcSet={phoneCopy(src, width)} />
      <img
        src={src}
        srcSet={landingSrcSet(src, width)}
        sizes={FULL_WIDTH}
        alt=""
        width={width}
        height={height}
        loading={loading}
        decoding="async"
        style={style}
        className={className}
      />
    </picture>
  );
}
