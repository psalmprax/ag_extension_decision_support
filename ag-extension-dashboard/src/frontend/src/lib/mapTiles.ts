/** OpenStreetMap tiles are this many pixels square. */
export const TILE_SIZE = 256;

/** Where a point falls on the OpenStreetMap tile grid at a zoom level, in pixels (Web Mercator). */
export function tilePixel(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * 2 ** zoom;
  const latRad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
  return {
    x: ((lng + 180) / 360) * scale,
    y: ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale,
  };
}
