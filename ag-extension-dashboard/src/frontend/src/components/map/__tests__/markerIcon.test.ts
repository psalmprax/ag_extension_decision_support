import { describe, expect, it } from 'vitest';
import { CROP_COLORS, createMarkerIcon } from '../mapConstants';

describe('farm pins', () => {
  it('carry the crop colour on the element, with no style attribute in their markup', () => {
    const pin = createMarkerIcon('Maize', true).createIcon();
    expect(pin.style.getPropertyValue('--marker-color')).toBe(CROP_COLORS.maize);
    expect(pin.innerHTML).not.toMatch(/\sstyle=/);
    expect(pin.querySelector('.marker-pin-wrapper.selected')).not.toBeNull();
    expect(createMarkerIcon('Cassava').createIcon().style.getPropertyValue('--marker-color')).toBe(CROP_COLORS.default);
  });
});
