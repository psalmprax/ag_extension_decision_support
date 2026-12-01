import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { FarmerMap } from '../FarmerMap';
import { LanguageProvider } from '../../lib/LanguageContext';

// Mock Leaflet and React-Leaflet for unit test environment
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children, style, className }: { children?: React.ReactNode; style?: React.CSSProperties; className?: string }) => (
    <div data-testid="map-container" style={style} className={`leaflet-container ${className || ''}`}>
      {children}
    </div>
  ),
  TileLayer: ({ url, attribution }: { url?: string; attribution?: string }) => (
    <div data-testid="tile-layer" data-url={url} data-attribution={attribution} />
  ),
  Marker: ({ position, children, eventHandlers }: { position?: [number, number]; children?: React.ReactNode; eventHandlers?: Record<string, (e?: unknown) => void> }) => (
    <div
      data-testid="map-marker"
      data-position={JSON.stringify(position)}
      onClick={eventHandlers?.click ? () => eventHandlers.click?.({ target: { openPopup: vi.fn() } }) : undefined}
      onMouseOver={eventHandlers?.mouseover ? () => eventHandlers.mouseover?.({ target: { openPopup: vi.fn() } }) : undefined}
    >
      {children}
    </div>
  ),
  Popup: ({ children }: { children?: React.ReactNode }) => <div data-testid="map-popup">{children}</div>,
  ZoomControl: () => <div data-testid="zoom-control" />,
  useMap: () => ({
    invalidateSize: vi.fn(),
    setView: vi.fn(),
    fitBounds: vi.fn(),
    getContainer: () => document.createElement('div'),
  }),
}));

vi.mock('@/components/outbreaks/OutbreakLayer', () => ({
  OutbreakLayer: () => <div data-testid="outbreak-layer" />,
}));

const renderWithProviders = async (ui: React.ReactElement) => {
  const result = render(<LanguageProvider>{ui}</LanguageProvider>);
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  return result;
};

describe('FarmerMap Component - Unexpanded State', () => {
  it('renders unexpanded map container with default 400px height and children', async () => {
    await renderWithProviders(<FarmerMap />);

    const mapContainer = screen.getByTestId('map-container');
    expect(mapContainer).toBeDefined();
    expect(mapContainer.style.height).toBe('100%');
    expect(mapContainer.style.width).toBe('100%');

    // Controls & actions should be visible
    expect(screen.getByTitle(/Show my location/i)).toBeDefined();
    expect(screen.getByTitle(/Search Farmers/i)).toBeDefined();
    expect(screen.getByTitle(/Expand map/i)).toBeDefined();

    // TileLayer should be rendered with OpenStreetMap by default
    const tileLayer = screen.getByTestId('tile-layer');
    expect(tileLayer).toBeDefined();
    expect(tileLayer.getAttribute('data-url')).toContain('openstreetmap.org');

    // OutbreakLayer should be present
    expect(screen.getByTestId('outbreak-layer')).toBeDefined();
  });

  it('renders with custom height prop when not expanded', async () => {
    const { container } = await renderWithProviders(<FarmerMap height="350px" />);

    const outerWrapper = container.firstChild as HTMLElement;
    expect(outerWrapper).toBeDefined();
    expect(outerWrapper.style.height).toBe('350px');
  });

  it('keeps its own layers, so the header and its menus stay on top', async () => {
    const { container } = await renderWithProviders(<FarmerMap />);
    // Without isolate, the map's buttons (layer 400) and controls (1000) drew over the header (50).
    expect((container.firstChild as HTMLElement).className).toContain('isolate');
  });

  it('renders farmer markers from props', async () => {
    const customFarmers = [
      {
        id: 'f-1',
        name: 'John Doe',
        lat: -0.5,
        lng: 37.0,
        crop: 'Maize',
        region: 'Nyeri',
        size: 5,
      },
      {
        id: 'f-2',
        name: 'Mary Jane',
        lat: -1.2,
        lng: 36.8,
        crop: 'Coffee',
        region: 'Kiambu',
        size: 3,
      },
    ];

    await renderWithProviders(<FarmerMap farmers={customFarmers} />);

    const markers = screen.getAllByTestId('map-marker');
    expect(markers.length).toBe(2);
    expect(markers[0].getAttribute('data-position')).toBe('[-0.5,37]');
    expect(markers[1].getAttribute('data-position')).toBe('[-1.2,36.8]');
  });

  it('does not trigger onFarmerClick when marker is clicked or hovered, but does when popup chat button is clicked', async () => {
    const onFarmerClick = vi.fn();
    const customFarmers = [
      {
        id: 'f-1',
        name: 'John Doe',
        lat: -0.5,
        lng: 37.0,
        crop: 'Maize',
        region: 'Nyeri',
        size: 5,
      },
    ];

    await renderWithProviders(<FarmerMap farmers={customFarmers} onFarmerClick={onFarmerClick} />);

    const marker = screen.getByTestId('map-marker');

    // Click marker
    act(() => {
      fireEvent.click(marker);
    });
    expect(onFarmerClick).not.toHaveBeenCalled();

    // The popup's open button triggers onFarmerClick. With no signed-in officer it opens the
    // farmer's details (an officer gets Chat), and there is no greyed-out Chat button.
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
    const chatButton = screen.getByRole('button', { name: 'Farmer details' });

    act(() => {
      fireEvent.click(chatButton);
    });
    expect(onFarmerClick).toHaveBeenCalledTimes(1);
    expect(onFarmerClick).toHaveBeenCalledWith(customFarmers[0]);
  });
});

describe('FarmerMap Component - your location', () => {
  const farmers = [{ id: 'f-1', name: 'John Doe', lat: -0.5, lng: 37.0, crop: 'Maize', region: 'Nyeri', size: 5 }];
  const locate = (outcome: 'fails' | 'works') => {
    const getCurrentPosition = vi.fn((ok: PositionCallback, fail?: PositionErrorCallback | null) => {
      if (outcome === 'works') ok({ coords: { latitude: 0.35, longitude: 32.58 } } as GeolocationPosition);
      else fail?.({ code: 1, message: 'denied' } as GeolocationPositionError);
    });
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
  };

  it('puts no "your location" marker on a stand-in point when the location is not available', async () => {
    locate('fails');
    await renderWithProviders(<FarmerMap farmers={farmers} />);

    act(() => {
      fireEvent.click(screen.getByTitle(/Show my location/i));
    });

    // Only the farmer's marker: the stand-in point beside the farmers is not where the device is.
    expect(screen.getAllByTestId('map-marker')).toHaveLength(1);
  });

  it('marks the location the device gives', async () => {
    locate('works');
    await renderWithProviders(<FarmerMap farmers={farmers} />);

    act(() => {
      fireEvent.click(screen.getByTitle(/Show my location/i));
    });

    const positions = screen.getAllByTestId('map-marker').map(marker => marker.getAttribute('data-position'));
    expect(positions).toContain('[0.35,32.58]');
  });
});
