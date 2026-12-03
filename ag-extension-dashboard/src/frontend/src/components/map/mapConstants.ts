import L from 'leaflet';
import { DEMO_FARMERS } from '@/demo';

export interface FarmerData {
  id: string;
  name: string;
  lat: number;
  lng: number;
  crop: string;
  region: string;
  size: number;
  phone?: string;
  /** The farmer's latest recorded harvest, in tonnes per hectare; absent when none is recorded. */
  lastHarvest?: number;
  status?: string;
  notes?: string;
}

export type MapLayer = 'street' | 'satellite' | 'terrain';

export interface TileLayerConfig {
  name: string;
  url: string;
  attribution: string;
  maxZoom: number;
}

export const TILE_LAYERS: Record<MapLayer, TileLayerConfig> = {
  street: {
    name: 'Street',
    // One host, as OpenStreetMap asks (the a/b/c subdomains are retired), and the same address
    // the offline download stores tiles under (lib/offlineTiles.ts), so downloaded tiles are found.
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap',
    maxZoom: 19,
  },
  satellite: {
    name: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri',
    maxZoom: 19,
  },
  terrain: {
    name: 'Terrain',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenTopoMap',
    maxZoom: 17,
  },
};

// Okabe-Ito categorical palette: distinguishable with the common forms of
// colour blindness, so pins can be told apart by crop. Wheat is the palette's yellow: the
// former tan (#B8962E) sat ΔE 8 from maize, too close to tell apart even with full colour vision.
export const CROP_COLORS: Record<string, string> = {
  maize: '#E69F00',
  beans: '#D55E00',
  potatoes: '#0072B2',
  wheat: '#F0E442',
  sorghum: '#CC79A7',
  rice: '#56B4E9',
  groundnuts: '#8C6D46',
  soybeans: '#009E73',
  tobacco: '#5E4B8B',
  cotton: '#6B7A8F',
  default: '#1f8053',
};

/**
 * The latest harvest in a farmer's recorded yield history, in tonnes per hectare (the history
 * runs oldest to newest). Undefined when nothing usable is recorded, so the map shows no figure.
 */
export function latestHarvest(history?: ReadonlyArray<{
  yield?: number | string;
  yieldTonesPerHa?: number | string;
}> | null): number | undefined {
  for (let i = (history?.length ?? 0) - 1; i >= 0; i -= 1) {
    const record = history?.[i];
    for (const rawValue of [record?.yield, record?.yieldTonesPerHa]) {
      if (typeof rawValue !== 'number' && (typeof rawValue !== 'string' || !rawValue.trim())) continue;
      const value = Number(rawValue);
      if (Number.isFinite(value) && value >= 0) return value;
    }
  }
  return undefined;
}

/** A crop's colour on the map: its pin, its legend entry and its count under the map. */
export const cropColor = (crop: string): string => CROP_COLORS[crop.trim().toLowerCase()] ?? CROP_COLORS.default;

/** The letter shown inside a farm pin (the pin colour carries the crop; see the legend). */
export const cropInitial = (crop: string): string => (crop.trim()[0] || '?').toUpperCase();

export const DEFAULT_CENTER: [number, number] = [-1.2863, 36.8172];
export const DEFAULT_ZOOM = 6;

export const DEFAULT_DEMO_MAP_FARMERS: FarmerData[] = DEMO_FARMERS.map(f => ({
  id: f.id,
  name: `${f.firstName} ${f.lastName}`,
  lat: f.latitude,
  lng: f.longitude,
  crop: f.crops[0] || 'Maize',
  region: f.region || 'Unknown',
  size: f.farmSize || 0,
  phone: f.phone,
}));

/**
 * Gives a pin its crop colour through the element's style object rather than a style attribute
 * in its markup, which the page's security policy does not allow.
 */
function withMarkerColor(icon: L.DivIcon, color: string): L.DivIcon {
  const create = icon.createIcon.bind(icon);
  icon.createIcon = (oldIcon?: HTMLElement) => {
    const element = create(oldIcon);
    element.style.setProperty('--marker-color', color);
    return element;
  };
  return icon;
}

export const createMarkerIcon = (crop: string, isSelected: boolean = false): L.DivIcon => {
  const color = cropColor(crop);
  const icon = cropInitial(crop);

  return withMarkerColor(L.divIcon({
    className: 'custom-marker',
    html: `
      <div class="marker-pin-wrapper ${isSelected ? 'selected' : ''}">
        <svg viewBox="0 0 36 48" class="marker-svg">
          <path d="M18 0C8.1 0 0 8.1 0 18c0 13.5 18 30 18 30s18-16.5 18-30c0-9.9-8.1-18-18-18z" fill="var(--marker-color)"/>
          <circle cx="18" cy="18" r="14" fill="white" fill-opacity="0.2"/>
          <circle cx="18" cy="18" r="11" fill="white"/>
        </svg>
        <span class="marker-icon">${icon}</span>
        ${isSelected ? '<div class="marker-pulse"></div>' : ''}
      </div>
    `,
    iconSize: [36, 48],
    iconAnchor: [18, 48],
    popupAnchor: [0, -42],
  }), color);
};

export const createCurrentUserMarkerIcon = (): L.DivIcon => {
  return L.divIcon({
    className: 'user-location-marker',
    html: `
      <div class="user-location-wrapper">
        <div class="user-location-pulse"></div>
        <div class="user-location-dot"></div>
      </div>
    `,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -10],
  });
};
