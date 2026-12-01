import { describe, it, expect } from 'vitest';
import { formatDayMonth } from '../appLocale';

describe('formatDayMonth', () => {
  const now = new Date('2026-12-01T09:00:00Z');

  it('writes the month out, so day and month cannot be read the wrong way round', () => {
    const text = formatDayMonth('2026-11-12T10:00:00Z', now);
    expect(text).toMatch(/Nov/);
    expect(text).toMatch(/12/);
    expect(text).not.toMatch(/\//);
    expect(text).not.toMatch(/2026/);
  });

  it('adds the year for another year, and leaves an unreadable value as it is', () => {
    expect(formatDayMonth('2025-11-12T10:00:00Z', now)).toMatch(/2025/);
    expect(formatDayMonth('not a date', now)).toBe('not a date');
  });
});
