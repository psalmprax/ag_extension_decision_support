import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import WorldMonitor from '@/pages/WorldMonitor';
import { startDistance } from '@/components/three/scenes/globeFocus';
import { useAppStore } from '@/store/useAppStore';
import apiClient from '@/api/client';

vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));
vi.mock('@/demo', () => ({ useDemoMode: () => ({ isDemo: false }) }));
// The globe needs WebGL; the page's words are what is tested here.
vi.mock('@/components/worldmonitor/FarmGlobe', () => ({ FarmGlobe: () => <div data-testid="globe" /> }));

/** The six seeded Rift Valley farms around Nakuru, about 60 km apart at most. */
const NAKURU = [
  { lat: -0.2833, lon: 36.0667 }, { lat: -0.1667, lon: 35.8667 }, { lat: -0.5, lon: 36.3167 },
  { lat: -0.7167, lon: 36.4333 }, { lat: -0.3333, lon: 35.9333 }, { lat: -0.2, lon: 36.2333 },
];

function answer(coverage: { mapped: number; unmapped: number; shown: number } | null) {
  vi.mocked(apiClient.get).mockResolvedValue({
    data: {
      success: true,
      data: {
        farmers: NAKURU.slice(0, coverage?.shown ?? 6).map((p, i) => ({ id: `f-${i}`, ...p, region: 'Rift Valley', district: 'Nakuru', crops: ['maize'] })),
        ndviPoints: [],
        pestSwarm: { status: 'live', clusters: [] },
        soilHorizon: null,
        coverage,
      },
    },
  });
}

describe('the farm map says whether it shows every farmer', () => {
  beforeEach(() => {
    vi.mocked(apiClient.get).mockReset();
    useAppStore.setState({
      user: { id: 'rm-1', email: 'rm@example.test', firstName: 'Wanjiru', lastName: 'Kamau', role: 'regional_manager' },
      activeTab: 'worldmonitor',
    });
  });

  it('names the farmers in total and how many have no saved location, with a way to add them', async () => {
    answer({ mapped: 6, unmapped: 3, shown: 6 });
    render(<WorldMonitor />);

    expect(await screen.findByText('Farmers in total: 9')).toBeInTheDocument();
    expect(screen.getByText(/No saved location: 3/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add a farmer’s location/ }));
    expect(useAppStore.getState().activeTab).toBe('portfolio');
    // The Farmers page opens showing only the farmers with no saved location.
    expect(useAppStore.getState().farmersFilter).toBe('no_location');
  });

  it('keeps the plain note when every farmer in view is on the map', async () => {
    answer({ mapped: 6, unmapped: 0, shown: 6 });
    render(<WorldMonitor />);

    expect(await screen.findByText('Farmers in total: 6')).toBeInTheDocument();
    expect(screen.queryByText(/No saved location/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Add a farmer’s location/ })).toBeNull();
  });

  it('says when only the first farms are drawn', async () => {
    answer({ mapped: 340, unmapped: 0, shown: 6 });
    render(<WorldMonitor />);

    expect(await screen.findByText('Drawing the first 6')).toBeInTheDocument();
  });

  it('says nothing about coverage when the server could not count it', async () => {
    answer(null);
    render(<WorldMonitor />);

    await screen.findByText('6 farmers on the map');
    expect(screen.queryByText(/Farmers in total/)).toBeNull();
  });
});

describe('where the globe opens', () => {
  it('opens close enough to tell farms about 60 km apart from each other', () => {
    // A view about 750 km tall: the six farms spread over a tenth of it, each marker about 7 px.
    expect(startDistance(NAKURU)).toBeCloseTo(1.12, 2);
  });

  it('opens further out for farms spread over a country, and furthest for one farm', () => {
    const malawi = [{ lat: -9.93, lon: 33.93 }, { lat: -12.07, lon: 34.73 }, { lat: -11.47, lon: 34.02 }];
    expect(startDistance(malawi)).toBeGreaterThan(1.12);
    expect(startDistance(malawi)).toBeLessThan(1.3);
    expect(startDistance([{ lat: -30, lon: 20 }, { lat: 10, lon: 40 }])).toBeLessThanOrEqual(3.4);
    expect(startDistance([NAKURU[0]])).toBe(2.4);
  });
});
