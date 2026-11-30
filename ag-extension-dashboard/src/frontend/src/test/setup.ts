import '@testing-library/jest-dom';
import { expect, afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import * as matchers from '@testing-library/jest-dom/matchers';

// Extend expect with jest-dom matchers.
// Derived from vitest's expect.extend signature to stay type-correct without
// depending on internal vitest type names.
expect.extend(matchers as Parameters<typeof expect.extend>[0]);

import { englishT } from './englishT';
import defaultTranslations from '../../public/locales/en.json';

// Components rendered on their own (no LanguageProvider) get the English strings
// the app shows; inside a provider the real context is used. Test files that mock
// '@/lib/LanguageContext' themselves keep their own mock.
vi.mock('@/lib/LanguageContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/LanguageContext')>();
  return {
    ...actual,
    useLanguage: () => {
      try {
        return actual.useLanguage();
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('LanguageProvider')) throw error;
        return { language: 'en' as const, setLanguage: () => undefined, t: englishT, isRTL: false };
      }
    },
  };
});
import swTranslations from '../../public/locales/sw.json';

const localeData: Record<string, Record<string, string>> = {
  en: { ...defaultTranslations, test_key: 'Test English' },
  sw: { ...swTranslations, test_key: 'Jaribio la Kiswahili' },
};

vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string) => {
    const match = url.match(/\/locales\/(\w+)\.json/);
    if (match) {
      const lang = match[1];
      const data = localeData[lang] || localeData['en'];
      return {
        ok: true,
        json: async () => data,
      } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  })
);

// Reset any states between tests
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Global mocks for API services to prevent real network calls and fix caching/hoisting order
vi.mock('@/api/farmerService', () => ({
  updateFarmer: vi.fn().mockResolvedValue({ success: true }),
  updateFarmers: vi.fn().mockResolvedValue({ success: true }),
  removeFarmer: vi.fn().mockResolvedValue({ success: true }),
  removeFarmers: vi.fn().mockResolvedValue({ success: true }),
  deleteFarmer: vi.fn().mockResolvedValue({ success: true }),
  deleteFarmers: vi.fn().mockResolvedValue({ success: true }),
  fetchFarmers: vi.fn().mockResolvedValue({ success: true, data: [] }),
  fetchFarmerStats: vi.fn().mockResolvedValue({ success: true, data: null }),
}));

vi.mock('@/api/visitService', () => ({
  addVisit: vi.fn().mockResolvedValue({ success: true }),
  updateVisit: vi.fn().mockResolvedValue({ success: true }),
  fetchVisits: vi.fn().mockResolvedValue({ success: true, data: [] }),
  createVisit: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('react-hot-toast', () => {
  // Like the real library: toast() itself shows a plain message, with success/error/loading beside it.
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() });
  return { default: toast, toast };
});

// jsdom lacks IntersectionObserver / matchMedia — both are used by the app
// (scroll-reveal observers, prefers-reduced-motion hook). Provide minimal
// no-op polyfills so component renders don't crash under test.
class MockIntersectionObserver implements IntersectionObserver {
  readonly root: Element | Document | null = null;
  readonly rootMargin: string = '';
  readonly thresholds: ReadonlyArray<number> = [];
  private cb: IntersectionObserverCallback;
  constructor(cb: IntersectionObserverCallback) {
    this.cb = cb;
  }
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn(() => []);
  // Allow tests to drive an intersection event if needed.
  __trigger(isIntersecting: boolean) {
    this.cb(
      [{ isIntersecting } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    );
  }
}
vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

// Pure no-op ResizeObserver stub required by Headless UI v1 Dialog in jsdom
// (invoking the callback on observe() would read zero getBoundingClientRect()
// bounds and immediately trigger Dialog onClose).
class MockResizeObserver implements ResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}
vi.stubGlobal('ResizeObserver', MockResizeObserver);

if (!window.matchMedia) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

HTMLCanvasElement.prototype.getContext = vi.fn().mockImplementation((type: string) => {
  // jsdom has no WebGL — return null so canvasui.dev components degrade gracefully.
  if (type === 'webgl' || type === 'webgl2') return null;
  return {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    setLineDash: vi.fn(),
    createRadialGradient: vi.fn().mockReturnValue({
      addColorStop: vi.fn(),
    }),
    createConicGradient: vi.fn().mockReturnValue({
      addColorStop: vi.fn(),
    }),
  };
});
