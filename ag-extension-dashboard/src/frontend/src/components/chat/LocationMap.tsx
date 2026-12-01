import React from 'react';
import { TILE_SIZE as TILE, tilePixel } from '@/lib/mapTiles';

const ZOOM = 16;

/**
 * A small fixed map of a marked place: the OpenStreetMap tiles around it with a pin in the
 * middle. Plain images, so it costs no map library in a chat message.
 */
export const LocationMap: React.FC<{ lat: number; lng: number; label: string; width?: number; height?: number }> = ({ lat, lng, label, width = 240, height = 132 }) => {
  const { x, y } = tilePixel(lat, lng, ZOOM);
  const left = x - width / 2;
  const top = y - height / 2;
  const tiles: Array<{ tx: number; ty: number }> = [];
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + width) / TILE); tx++) {
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + height) / TILE); ty++) tiles.push({ tx, ty });
  }
  const span = 2 ** ZOOM;
  return (
    <div role="img" aria-label={label} className="relative overflow-hidden rounded-md bg-slate-100 dark:bg-white/[0.06]" style={{ width, height }}>
      {tiles.map(({ tx, ty }) => (
        <img
          key={`${tx}-${ty}`}
          src={`https://tile.openstreetmap.org/${ZOOM}/${((tx % span) + span) % span}/${ty}.png`}
          alt=""
          width={TILE}
          height={TILE}
          loading="lazy"
          className="absolute max-w-none select-none"
          style={{ left: tx * TILE - left, top: ty * TILE - top }}
        />
      ))}
      <span aria-hidden="true" className="absolute w-3.5 h-3.5 rounded-full bg-red-600 ring-2 ring-white" style={{ left: width / 2 - 7, top: height / 2 - 7 }} />
    </div>
  );
};
