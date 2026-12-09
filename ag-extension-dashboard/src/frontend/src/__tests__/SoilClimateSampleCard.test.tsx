import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { LanguageProvider } from '@/lib/LanguageContext';
import { SoilClimateSampleCard } from '@/components/dashboard/SoilClimateSampleCard';

describe('the sample soil and climate card on a phone', () => {
  it('lets the sample note go under the title, and sets no text below 12px', async () => {
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<LanguageProvider><SoilClimateSampleCard cardClass="" /></LanguageProvider>));
    });
    // The note beside the title squeezed it onto three lines at 360px; the row now wraps.
    const note = screen.getByText('Illustrative sample · not live telemetry');
    expect(note.parentElement).toHaveClass('flex-wrap');
    // It may break over two lines itself: kept on one, the Swahili and Hausa notes ran past a 320px
    // phone's edge.
    expect(note).not.toHaveClass('whitespace-nowrap');
    expect(note).not.toHaveClass('truncate');
    // Its labels and scale were 10px monospace, too small to read outdoors.
    expect(container.querySelector('[class*="text-[10px]"], [class*="text-[9px]"]')).toBeNull();
  });
});
