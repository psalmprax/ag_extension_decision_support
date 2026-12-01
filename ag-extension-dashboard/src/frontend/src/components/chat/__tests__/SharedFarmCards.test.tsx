import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SharedAlertCard, SharedConditionsCard, SharedDiagnosisCard, SharedGuideCard, SharedLocationCard, SharedVisitCard } from '@ag-extension/shared/api';
import { SharedCard } from '../SharedCard';
import { tilePixel } from '@/lib/mapTiles';

const alert = (overrides: Partial<SharedAlertCard>): SharedAlertCard => ({
  kind: 'alert', alertType: 'other', severity: 'medium', issuedAt: '2026-11-28T06:00:00Z', place: null, crop: null, disease: null,
  field: null, lessRain: false, date: null, harvestDate: null, condition: null, rainMm: null, headline: null, ...overrides,
});

describe('a shared alert', () => {
  it('words crop stress from its facts, with the field and the low rain', () => {
    render(<SharedCard card={alert({ alertType: 'crop_stress', crop: 'maize', field: 'North plot', lessRain: true })} viewer="farmer" />);
    expect(screen.getByText(/^Alert, /)).toBeInTheDocument();
    expect(screen.getByText('Satellite images show your field “North plot” (maize) was less green last month than usual for the time of year.')).toBeInTheDocument();
    expect(screen.getByText('Rain was also below average that month.')).toBeInTheDocument();
  });

  it('says an outbreak is not confirmed, and gives rain before a harvest its dates', () => {
    const { unmount } = render(<SharedCard card={alert({ alertType: 'outbreak', crop: 'maize', disease: 'maize streak virus', place: 'Nakuru' })} viewer="farmer" />);
    expect(screen.getByText('Checks by farmers in Nakuru suggest maize streak virus on maize. It is not confirmed yet.')).toBeInTheDocument();
    unmount();
    render(<SharedCard card={alert({ alertType: 'harvest_rain', crop: 'beans', condition: 'Heavy rain', date: '2026-12-04', harvestDate: '2026-12-06', rainMm: 32 })} viewer="farmer" />);
    expect(screen.getByText(/^Heavy rain expected on .+, before your beans harvest on .+\.$/)).toBeInTheDocument();
    expect(screen.getByText('32 mm rain')).toBeInTheDocument();
  });

  it("shows an officer's own alert by its headline, or a plain line when it has none", () => {
    const { unmount } = render(<SharedCard card={alert({ headline: 'Check your maize this week' })} viewer="farmer" />);
    expect(screen.getByText('Check your maize this week')).toBeInTheDocument();
    unmount();
    render(<SharedCard card={alert({})} viewer="farmer" />);
    expect(screen.getByText('An alert about your farm.')).toBeInTheDocument();
  });
});

describe('shared field conditions', () => {
  const conditions: SharedConditionsCard = {
    kind: 'conditions', place: 'Nakuru', builtAt: '2026-12-01T06:00:00Z', forecastSource: 'Open-Meteo',
    soil: { moisturePct: 28.8, temperatureC: 21.4, fetchedAt: '2026-12-01T06:00:00Z' },
    forecast: [
      { date: '2026-12-01', condition: 'Light rain', minC: 14, maxC: 26, rainMm: 3 },
      { date: '2026-12-02', condition: '', minC: 13, maxC: 27, rainMm: 0 },
    ],
  };

  it('lists the forecast days and the soil, saying the soil is modelled', () => {
    render(<SharedCard card={conditions} viewer="farmer" />);
    expect(screen.getByText(/^Field conditions in Nakuru, /)).toBeInTheDocument();
    const days = screen.getAllByRole('listitem').map(item => item.textContent);
    expect(days[0]).toMatch(/: Light rain, 14°C – 26°C, 3 mm rain$/);
    expect(days[1]).toMatch(/: 13°C – 27°C$/);
    expect(screen.getByText('Soil: 28.8% moisture, 21°C')).toBeInTheDocument();
    expect(screen.getByText('Soil readings are estimates for the farm’s location, not measured on it.')).toBeInTheDocument();
    expect(screen.queryByText('Some readings were not available.')).not.toBeInTheDocument();
  });

  it('says when readings are missing, and fills nothing in', () => {
    render(<SharedCard card={{ ...conditions, place: null, soil: null, forecast: [] }} viewer="farmer" />);
    expect(screen.getByText(/^Field conditions, /)).toBeInTheDocument();
    expect(screen.getByText('Some readings were not available.')).toBeInTheDocument();
    expect(screen.queryByText(/^Soil:/)).not.toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });
});

describe('a shared visit and a shared place', () => {
  it('shows the visit, its kind and status, and the next check', () => {
    const visit: SharedVisitCard = { kind: 'visit', scheduledAt: '2026-12-03T08:00:00Z', visitType: 'follow_up', status: 'scheduled', completedAt: null, followUpDate: '2026-12-17' };
    render(<SharedCard card={visit} viewer="farmer" />);
    expect(screen.getByText('Farm visit')).toBeInTheDocument();
    expect(screen.getByText(/^Follow.up, scheduled$/i)).toBeInTheDocument();
    expect(screen.getByText(/^Next check: /)).toBeInTheDocument();
  });

  it('shows a visit with no time as flexible', () => {
    render(<SharedCard card={{ kind: 'visit', scheduledAt: null, visitType: 'routine', status: 'scheduled', completedAt: null, followUpDate: null }} viewer="officer" />);
    expect(screen.queryByText(/^Next check/)).not.toBeInTheDocument();
    expect(screen.getByText(/flexible/i)).toBeInTheDocument();
  });

  it('shows a place on a small map with its accuracy and a link to a full map', () => {
    const place: SharedLocationCard = { kind: 'location', lat: -0.30312, lng: 36.08099, accuracyM: 9, sharedAt: '2026-12-01T10:00:00Z' };
    const { container } = render(<SharedCard card={place} viewer="officer" />);
    expect(screen.getByRole('img', { name: 'Map of the shared location, -0.30312, 36.08099' })).toBeInTheDocument();
    expect(screen.getByText('-0.30312, 36.08099, within about 9 m')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in maps' })).toHaveAttribute('href', 'https://www.openstreetmap.org/?mlat=-0.30312&mlon=36.08099#map=17/-0.30312/36.08099');
    const tiles = Array.from(container.querySelectorAll('img')).map(img => img.getAttribute('src'));
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.every(src => src?.startsWith('https://tile.openstreetmap.org/16/'))).toBe(true);
    expect(screen.getByText('© OpenStreetMap')).toBeInTheDocument();
  });
});

describe('a shared symptom check', () => {
  it('is titled as a symptom check and says it rests on the signs described', () => {
    const check: SharedDiagnosisCard = {
      kind: 'diagnosis', source: 'symptoms', crop: 'maize', cause: 'Maize streak virus', confidence: 0.7, health: 'diseased',
      stepKeys: ['remove_infected', 'record'], checkedAt: '2026-12-01T10:00:00Z',
    };
    render(<SharedCard card={check} viewer="officer" />);
    expect(screen.getByText(/^Symptom check of maize, /)).toBeInTheDocument();
    expect(screen.getByText('From the signs described only, not confirmed by an expert.')).toBeInTheDocument();
    expect(screen.queryByText(/From a photo only/)).not.toBeInTheDocument();
  });
});

describe('a shared guide', () => {
  const guide: SharedGuideCard = {
    kind: 'guide', title: 'Managing fall armyworm in maize', summary: 'Walk the field twice a week.', category: 'Pest management',
    crops: ['maize'], regions: ['Kenya'], source: 'KALRO', sourceUrl: 'https://www.kalro.org/fall-armyworm',
  };

  it('shows what it covers, where it was written for, and links its publisher', () => {
    render(<SharedCard card={guide} viewer="farmer" />);
    expect(screen.getByText('Guide')).toBeInTheDocument();
    expect(screen.getByText('Managing fall armyworm in maize')).toBeInTheDocument();
    expect(screen.getByText('Walk the field twice a week.')).toBeInTheDocument();
    expect(screen.getByText('For maize, Kenya')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'From KALRO' })).toHaveAttribute('href', 'https://www.kalro.org/fall-armyworm');
  });

  it('names a publisher without a page, and shows no empty summary', () => {
    const { container } = render(<SharedCard card={{ ...guide, summary: '', sourceUrl: null, crops: [], regions: [] }} viewer="officer" />);
    expect(screen.getByText('From KALRO')).not.toHaveAttribute('href');
    expect(screen.queryByText(/^For /)).not.toBeInTheDocument();
    expect(container.querySelectorAll('p.text-sm')).toHaveLength(1);
  });
});

describe('map tiles', () => {
  it('places the origin and a known point on the tile grid', () => {
    expect(tilePixel(0, 0, 1)).toEqual({ x: 256, y: 256 });
    const nairobi = tilePixel(-1.2921, 36.8219, 16);
    expect(Math.floor(nairobi.x / 256)).toBe(39471);
    expect(Math.floor(nairobi.y / 256)).toBe(33003);
  });
});
