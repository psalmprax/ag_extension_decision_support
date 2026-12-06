import type { GlobeMarker } from './globeScene';

interface HoverLabels {
  set(id: string, lines: string[], anchor: [number, number, number], opacity?: number): void;
  setOpacity(id: string, opacity: number): void;
}

/**
 * The label naming the marker under the pointer. It sits on the marker's tip, whose height changes
 * with the zoom (markers keep their size on screen), so the hovered marker is kept and its label
 * moved again whenever the markers are resized, with no pointer movement needed.
 */
export function createHoverLabel(
  labels: HoverLabels,
  anchorFor: (marker: GlobeMarker) => [number, number, number]
) {
  let hovered: GlobeMarker | null = null;
  const show = (marker: GlobeMarker) => {
    hovered = marker;
    labels.set('hover', marker.lines, anchorFor(marker), 1);
  };
  const clear = () => {
    hovered = null;
    labels.setOpacity('hover', 0);
  };
  /** After a zoom: put the label back on the tip of the marker it names, if that marker is still drawn. */
  const refresh = (drawn: GlobeMarker[]) => {
    if (!hovered) return;
    if (drawn.includes(hovered)) show(hovered);
    else clear();
  };
  return { show, clear, refresh };
}
