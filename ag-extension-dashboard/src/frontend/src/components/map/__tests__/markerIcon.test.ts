import { describe, expect, it } from 'vitest';
import { CROP_COLORS, createMarkerIcon, cropColor, latestHarvest } from '../mapConstants';

describe('farm pins', () => {
  it('carry the crop colour on the element, with no style attribute in their markup', () => {
    const pin = createMarkerIcon('Maize', true).createIcon();
    expect(pin.style.getPropertyValue('--marker-color')).toBe(CROP_COLORS.maize);
    expect(pin.innerHTML).not.toMatch(/\sstyle=/);
    expect(pin.querySelector('.marker-pin-wrapper.selected')).not.toBeNull();
    expect(createMarkerIcon('Cassava').createIcon().style.getPropertyValue('--marker-color')).toBe(CROP_COLORS.default);
  });
});

describe('crop colours on the map', () => {
  it('are the same for a crop however it is written, in pins, legend, list and counts', () => {
    expect(cropColor(' Maize ')).toBe(CROP_COLORS.maize);
    expect(cropColor('WHEAT')).toBe(CROP_COLORS.wheat);
    expect(cropColor('Teff')).toBe(CROP_COLORS.default);
  });

  it('keep wheat apart from maize', () => {
    expect(CROP_COLORS.wheat).not.toBe(CROP_COLORS.maize);
    expect(CROP_COLORS.wheat).toBe('#F0E442');
  });
});

describe("a farm's last harvest", () => {
  it('is the newest usable entry in the yield history', () => {
    expect(latestHarvest([{ month: 'Mar', yield: 2.1 }, { month: 'Sep', yield: '3.4' }])).toBe(3.4);
    expect(latestHarvest([{ month: 'Mar', yield: 2.1 }, { month: 'Sep', yield: Number.NaN }])).toBe(2.1);
  });

  it('reads a harvest saved in the shape the farmer API stores', () => {
    const stored = [{ season: '2025-long-rains', crop: 'maize', yieldTonesPerHa: 2.8 }, { season: '2026-short-rains', crop: 'maize', yieldTonesPerHa: 3.1 }];
    expect(latestHarvest(stored)).toBe(3.1);
  });

  it('keeps a recorded zero as the latest harvest', () => {
    expect(latestHarvest([{ month: 'Mar', yield: 2.1 }, { month: 'Sep', yield: 0 }])).toBe(0);
    expect(latestHarvest([{ season: '2026-short-rains', yieldTonesPerHa: 0 }])).toBe(0);
  });

  it('is absent when nothing usable is recorded', () => {
    expect(latestHarvest(undefined)).toBeUndefined();
    expect(latestHarvest([])).toBeUndefined();
    expect(latestHarvest([{ month: 'Mar', yield: ' ' }])).toBeUndefined();
  });
});
