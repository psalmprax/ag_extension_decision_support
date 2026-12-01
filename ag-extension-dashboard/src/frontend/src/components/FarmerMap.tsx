import { useState, useCallback, useMemo } from 'react';
import { OutbreakLayer } from '@/components/outbreaks/OutbreakLayer';
import { MapContainer, TileLayer, Marker, Popup, ZoomControl } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Maximize2,
  Crosshair,
  Search,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { themes, ThemeName } from '@/theme';
import { useLanguage } from '@/lib/LanguageContext';
import { isMapChatAllowed, isMapCallAllowed } from '@/lib/mapChatPolicy';
import toast from 'react-hot-toast';
import {
  FarmerData,
  MapLayer,
  TILE_LAYERS,
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  DEFAULT_DEMO_MAP_FARMERS,
  createMarkerIcon,
  createCurrentUserMarkerIcon,
} from './map/mapConstants';
import { MapController } from './map/MapController';
import { useFrameFarmers } from './map/useFrameFarmers';
import { useDeviceLocation } from './map/useDeviceLocation';
import { LayerSwitcher } from './map/LayerSwitcher';
import { MapLegend } from './map/MapLegend';
import { ExpandedMapModal } from './map/ExpandedMapModal';
import { FarmerPopupCard } from './map/FarmerPopupCard';
import './map/farmerMap.css';

const MAP_CONTROL = 'h-9 min-w-9 px-2 rounded-md bg-white/95 dark:bg-theme-bg-primary/95 text-slate-700 dark:text-theme-text-primary border border-slate-900/[0.1] dark:border-white/[0.12] shadow-sm hover:bg-white dark:hover:bg-theme-bg-secondary transition-colors flex items-center justify-center gap-1.5 text-sm';

export type { FarmerData };

export interface FarmerMapProps {
  initialCenter?: [number, number];
  initialZoom?: number;
  showLegend?: boolean;
  height?: string;
  className?: string;
  onFarmerClick?: (farmer: FarmerData) => void;
  farmers?: FarmerData[];
  isExternalExpanded?: boolean;
  onToggleExpand?: (isExpanded: boolean) => void;
}

export function FarmerMap({
  initialCenter = DEFAULT_CENTER,
  initialZoom = DEFAULT_ZOOM,
  showLegend = true,
  height = '400px',
  className = '',
  onFarmerClick,
  farmers: propFarmers,
  isExternalExpanded,
  onToggleExpand,
}: FarmerMapProps) {
  const [currentLayer, setCurrentLayer] = useState<MapLayer>('street');
  const [selectedFarmer, setSelectedFarmer] = useState<FarmerData | null>(null);
  const [internalExpanded, setInternalExpanded] = useState(false);

  const isExpanded = isExternalExpanded !== undefined ? isExternalExpanded : internalExpanded;
  const setIsExpanded = (val: boolean) => {
    setInternalExpanded(val);
    onToggleExpand?.(val);
  };
  const [currentUserLocation, setCurrentUserLocation] = useState<[number, number] | null>(null);
  const [mapCenter, setMapCenter] = useState<[number, number]>(initialCenter);
  const [mapZoom, setMapZoom] = useState<number>(initialZoom);
  const [mapBounds, setMapBounds] = useState<L.LatLngBoundsExpression | undefined>(undefined);
  const [searchQuery, setSearchQuery] = useState('');
  const [showMiniSearch, setShowMiniSearch] = useState(false);
  const [isFarmlistCollapsed, setIsFarmlistCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const isDemo = useAppStore(state => state.isDemo);
  const user = useAppStore(state => state.user);
  const themeName = useAppStore(state => state.themeName) as ThemeName;
  const theme = themes[themeName] || themes.forest;
  const { t } = useLanguage();

  const canCall = isMapCallAllowed(user?.role, isDemo);
  const canChat = isMapChatAllowed(user?.role, isDemo);

  const farmers = useMemo(
    () => {
      if (propFarmers) return propFarmers;
      return isDemo ? DEFAULT_DEMO_MAP_FARMERS : [];
    },
    [propFarmers, isDemo]
  );

  useFrameFarmers(farmers, { setMapBounds, setMapCenter, setMapZoom });

  const stats = useMemo(() => {
    const cropCounts = farmers.reduce(
      (acc, f) => {
        acc[f.crop] = (acc[f.crop] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>
    );

    const topCrops = Object.entries(cropCounts)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 3);

    return { cropCounts, topCrops, totalFarms: farmers.length };
  }, [farmers]);

  const filteredFarmers = useMemo(() => {
    return farmers.filter(f => {
      const fullName = f.name;
      const searchStr = searchQuery.toLowerCase();
      return (
        fullName.toLowerCase().includes(searchStr) ||
        (f.crop?.toLowerCase() || '').includes(searchStr) ||
        (f.region?.toLowerCase() || '').includes(searchStr)
      );
    });
  }, [farmers, searchQuery]);

  // Moves the map. The "your location" marker goes only where the device says it is: without the
  // device's location the map shows the farmers' area (or the default region) and no marker.
  const moveMap = (center: [number, number], zoom: number, isDeviceLocation: boolean) => {
    setCurrentUserLocation(isDeviceLocation ? center : null);
    setMapCenter(center);
    setMapZoom(zoom);
    setMapBounds(undefined);
  };
  // A location the browser already allows: marked, but the map stays on the farms if there are any.
  useDeviceLocation(farmers.length > 0, { mark: setCurrentUserLocation, moveTo: at => moveMap(at, 14, true) });
  const showAreaWithoutLocation = () => {
    moveMap(farmers.length > 0 ? [farmers[0].lat, farmers[0].lng] : [-1.2863, 36.8172], farmers.length > 0 ? 12 : 7, false);
    toast(t('ui_farmer_map_location_unavailable', { defaultValue: "Your location isn't available, so the map shows the area without a location marker." }), { id: 'gps-detect' });
  };

  const handleLocateMe = () => {
    if (!('geolocation' in navigator)) return showAreaWithoutLocation();
    toast.loading('Detecting your location...', { id: 'gps-detect' });
    navigator.geolocation.getCurrentPosition(pos => {
      moveMap([pos.coords.latitude, pos.coords.longitude], 14, true);
      toast.success('Location updated!', { id: 'gps-detect' });
    }, showAreaWithoutLocation, { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 });
  };

  const handleFarmerMarkerSelect = useCallback((farmer: FarmerData) => {
    setSelectedFarmer(farmer);
  }, []);

  // The card offers Call only to someone allowed to call, for a farmer with a number.
  const handleCall = (farmer: FarmerData) => {
    if (!farmer.phone) return;
    if (isDemo) {
      toast.success(`Demo: opening a call to ${farmer.name} (${farmer.phone})`);
    } else {
      toast.success(`Calling ${farmer.name}…`);
    }
    window.location.href = `tel:${farmer.phone}`;
  };

  // The dashboard opens the farmer's chat, or their details for someone who may not chat.
  const handleOpen = (farmer: FarmerData) => onFarmerClick?.(farmer);

  const handleLayerChange = useCallback((layer: MapLayer) => {
    setCurrentLayer(layer);
  }, []);

  const tileLayer = TILE_LAYERS[currentLayer];

  const mapContent = (
    <MapContainer
      center={mapCenter}
      zoom={mapZoom}
      style={{ height: '100%', width: '100%' }}
      zoomControl={false}
      scrollWheelZoom={false}
      dragging={typeof window === 'undefined' || !L.Browser.mobile || isExpanded}
      touchZoom={true}
    >
      <MapController center={mapCenter} zoom={mapZoom} bounds={mapBounds} />
      <ZoomControl position="bottomright" />

      <TileLayer
        key={tileLayer.url}
        url={tileLayer.url}
        attribution={tileLayer.attribution}
        maxZoom={tileLayer.maxZoom}
      />

      {currentUserLocation && (
        <Marker position={currentUserLocation} icon={createCurrentUserMarkerIcon()}>
          <Popup
            className="glass-popup"
            closeButton={false}
          >
            <div className="p-4 flex flex-col items-center text-center">
              <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-theme-bg-secondary/30 flex items-center justify-center text-slate-600 dark:text-theme-text-muted mb-2">
                <Crosshair className="w-5 h-5" />
              </div>
              <h4 className="font-medium text-sm text-gray-900 dark:text-white">{t('ui_farmer_map_your_location')}</h4>
              <p className="text-xs text-slate-600 dark:text-theme-text-secondary mt-1">
                {t('ui_farmer_map_extension_officer_active_gps_node')}
              </p>
              <span className="text-xs tabular-nums text-slate-700 dark:text-theme-text-secondary mt-2 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-theme-bg-primary">
                {t('ui_farmer_map_lat')} {currentUserLocation[0].toFixed(4)}{t('ui_farmer_map_lng')} {currentUserLocation[1].toFixed(4)}
              </span>
            </div>
          </Popup>
        </Marker>
      )}

      {filteredFarmers.map(farmer => {
        const isSelected = selectedFarmer?.id === farmer.id;
        return (
          <Marker
            key={farmer.id}
            position={[farmer.lat, farmer.lng]}
            icon={createMarkerIcon(farmer.crop, isSelected)}
            eventHandlers={{
              click: e => {
                handleFarmerMarkerSelect(farmer);
                e?.target?.openPopup?.();
              },
              mouseover: e => {
                handleFarmerMarkerSelect(farmer);
                e?.target?.openPopup?.();
              },
            }}
          >
            <Popup
              className="glass-popup"
              closeButton={false}
            >
              <FarmerPopupCard farmer={farmer} canCall={canCall} canChat={canChat} onCall={handleCall} onOpen={handleOpen} />
            </Popup>
          </Marker>
        );
      })}

      <OutbreakLayer />
      <LayerSwitcher currentLayer={currentLayer} onLayerChange={handleLayerChange} t={t} />
      <MapLegend show={showLegend && farmers.length > 0} crops={Object.keys(stats.cropCounts)} t={t} />
    </MapContainer>
  );

  return (
    // isolate keeps the map's own layers (controls at 400 and 1000) under the header and its menus.
    <div
      className={`relative isolate w-full rounded-lg overflow-hidden border ${
        themeName === 'cyber'
          ? 'border-gray-800 bg-gray-900/40'
          : 'border-slate-900/[0.08] dark:border-white/[0.08] bg-white dark:bg-theme-bg-primary'
      } ${className}`}
      style={{ height }}
    >
      <div className="absolute top-3 start-3 z-[400] flex items-center gap-1.5 sm:gap-2">
        <button
          onClick={handleLocateMe}
          className={MAP_CONTROL}
          title="Show my location" aria-label="Show my location"
        >
          <Crosshair className="w-4 h-4" aria-hidden="true" />
        </button>
        <button
          onClick={() => setShowMiniSearch(!showMiniSearch)}
          className={MAP_CONTROL}
          title="Search farmers" aria-label="Search farmers"
        >
          <Search className="w-4 h-4" aria-hidden="true" />
        </button>

        {showMiniSearch && (
          <div className="animate-in fade-in slide-in-from-left duration-200">
            <input
              type="text"
              placeholder="Filter by crop or region"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="h-9 px-3 text-sm rounded-md bg-white dark:bg-theme-bg-primary text-slate-900 dark:text-white border border-slate-900/[0.1] dark:border-white/[0.12] shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-600 w-40 sm:w-56"
            />
          </div>
        )}
      </div>

      <div className="absolute top-3 end-3 z-[400]">
        <button
          onClick={() => setIsExpanded(true)}
          className={MAP_CONTROL}
          title="Expand map" aria-label="Expand map"
        >
          <Maximize2 className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('ui_farmer_map_expand')}</span>
        </button>
      </div>

      {isDemo && (
        <div className="absolute bottom-3 start-3 z-[400] rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 border border-amber-300">
          {t('ui_farmer_map_sample_demo_locations')}
        </div>
      )}

      {mapContent}

      {isExpanded && (
        <ExpandedMapModal
          theme={theme}
          themeName={themeName}
          farmers={farmers}
          filteredFarmers={filteredFarmers}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          isFarmlistCollapsed={isFarmlistCollapsed}
          setIsFarmlistCollapsed={setIsFarmlistCollapsed}
          selectedFarmer={selectedFarmer}
          setSelectedFarmer={setSelectedFarmer}
          setMapCenter={setMapCenter}
          setMapZoom={setMapZoom}
          setMapBounds={setMapBounds}
          setIsExpanded={setIsExpanded}
          mapContent={mapContent}
          stats={stats}
          t={t}
        />
      )}
    </div>
  );
}

export default FarmerMap;
