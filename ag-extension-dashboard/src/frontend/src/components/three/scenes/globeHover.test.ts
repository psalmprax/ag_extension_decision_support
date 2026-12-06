import { describe, expect, it, vi } from 'vitest';
import { createHoverLabel } from './globeHover';
import type { GlobeMarker } from './globeScene';

const farm: GlobeMarker = { lat: -0.28, lon: 36.07, lines: ['Nakuru', 'Maize'] } as GlobeMarker;
const other: GlobeMarker = { lat: -0.5, lon: 36.3, lines: ['Naivasha'] } as GlobeMarker;

function setup() {
  const labels = { set: vi.fn(), setOpacity: vi.fn() };
  let tip = 1.02;
  const hover = createHoverLabel(labels, marker => [marker.lat, marker.lon, tip]);
  return {
    labels,
    hover,
    zoomTo: (next: number) => {
      tip = next;
    },
  };
}

describe('the label naming the hovered farm', () => {
  it("moves to the marker's new tip after a zoom, with no pointer movement", () => {
    const { labels, hover, zoomTo } = setup();
    hover.show(farm);
    zoomTo(1.004);
    hover.refresh([farm, other]);
    expect(labels.set).toHaveBeenLastCalledWith(
      'hover',
      ['Nakuru', 'Maize'],
      [-0.28, 36.07, 1.004],
      1
    );
  });

  it('stays hidden after a zoom once the pointer has left the marker', () => {
    const { labels, hover } = setup();
    hover.show(farm);
    hover.clear();
    labels.set.mockClear();
    hover.refresh([farm]);
    expect(labels.set).not.toHaveBeenCalled();
    expect(labels.setOpacity).toHaveBeenLastCalledWith('hover', 0);
  });

  it('hides the label when its marker is no longer drawn', () => {
    const { labels, hover } = setup();
    hover.show(farm);
    labels.set.mockClear();
    hover.refresh([other]);
    expect(labels.set).not.toHaveBeenCalled();
    expect(labels.setOpacity).toHaveBeenLastCalledWith('hover', 0);
  });
});
