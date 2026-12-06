/**
 * How far the camera starts (from the globe's centre, in globe radii): close enough that the farms
 * fill about a third of the view, so farms near each other show as separate markers, and never
 * closer than about 765 km up (a view about 480 km tall), so there is still a place to recognise.
 */
export function startDistance(points: Array<{ lat: number; lon: number }>): number {
  if (points.length < 2) return 2.4;
  const lats = points.map(p => p.lat);
  const lons = points.map(p => p.lon);
  const spread = Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lons) - Math.min(...lons));
  const altitude = Math.min(2.4, Math.max(0.12, ((spread * Math.PI) / 180) * 5));
  return 1 + altitude;
}
