import { expect, type Page } from '@playwright/test';

/**
 * The app with no backend: the demo sign-in and profile are stood in for, and every other /api
 * call gets a harmless reply so background pollers don't loop on errors. Shared by the browser
 * tests that need to be signed in.
 */
const DEMO_USER = {
  id: 'demo-farmer-1',
  email: 'demo@agridemo.io',
  firstName: 'Emmanuel',
  lastName: 'Mwangi',
  role: 'extension_officer',
  region: 'Machakos',
  isDemo: true,
};

const AUTH_RESPONSE = {
  success: true,
  data: { token: 'e2e-demo-token', user: DEMO_USER },
  // Legacy flat fields — the login handler accepts both shapes.
  token: 'e2e-demo-token',
  user: DEMO_USER,
};

/**
 * Record every /api request and fulfill it so the app never hits a real backend.
 *
 * Predicate-based routing is essential: a glob like `**\/api\/**` would also
 * match Vite source-module URLs (e.g. /src/api/notificationService.ts) and
 * fulfilling those with JSON breaks the app. Anchoring on the pathname keeps
 * interception strictly on real API calls.
 */
export async function mockDemoBackend(page: Page, record: (url: string) => void) {
  const isApiPath = (url: URL) => url.pathname.startsWith('/api/');

  // Catch-all — registered first, so the specific mocks below take precedence.
  await page.route(isApiPath, async route => {
    record(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: {} }),
    });
  });
  await page.route(url => url.pathname === '/api/auth/demo', async route => {
    record(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(AUTH_RESPONSE),
    });
  });
  await page.route(url => url.pathname === '/api/auth/me', async route => {
    record(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: DEMO_USER }),
    });
  });
  // WeatherWidget reads `condition.toLowerCase()` without a null guard — the
  // generic catch-all payload would crash the whole app, so serve a full shape.
  await page.route(url => url.pathname === '/api/external/weather', async route => {
    record(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { temp: 22, temperature: 22, condition: 'sunny', humidity: 40, windSpeed: 5 },
      }),
    });
  });
}

export async function loginAsDemo(page: Page) {
  await page.goto('/login');
  // First-run Vite cold compile of this large app can take a while.
  await page.getByRole('button', { name: 'Try the demo' }).click({ timeout: 90000 });
  // The main shell (sidebar) renders once the mocked profile resolves.
  await expect(page.getByRole('button', { name: 'Dashboard' }).first()).toBeVisible({
    timeout: 30000,
  });
}

/** Opening any page with ?lang=xx shows it in that language, as a person who picked it would see it. */
export async function languageFromQuery(page: Page) {
  await page.addInitScript(() => {
    const language = new URL(window.location.href).searchParams.get('lang');
    if (language) window.localStorage.setItem('preferred_language', language);
  });
}

/**
 * Signed in as this person, as the app restores a session: the stored profile, and /api/auth/me.
 * Opening a page with ?theme=dark shows it in dark mode.
 */
export async function signInAs(page: Page, user: Record<string, unknown>, activeTab = 'dashboard') {
  await page.route(url => url.pathname === '/api/auth/me', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: user }) })
  );
  await page.addInitScript(
    ([stored, tab]) => {
      window.localStorage.setItem(
        'ag-extension-storage',
        JSON.stringify({
          state: {
            user: stored,
            isDemo: Boolean(stored.isDemo),
            darkMode: new URL(window.location.href).searchParams.get('theme') === 'dark',
            sidebarOpen: false,
            activeTab: tab,
          },
          version: 0,
        })
      );
    },
    [user, activeTab] as const
  );
}

/** A 1×1 transparent PNG, drawn at a tile's 256px. */
const BLANK_TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/**
 * Empty but well-formed replies for the screens' own data, so each screen draws as it would for a
 * new account instead of its error page. Register after mockDemoBackend: later routes win.
 */
export async function stubEmptyAppData(page: Page) {
  const replies: Record<string, unknown> = {
    '/api/campaigns/outreach-stats': { totals: { total: 0, sent: 0, failed: 0, queued: 0, processing: 0, sentRate: 0 }, byChannel: [], recentFailures: [] },
    '/api/ai/diseases/history': { items: [], limit: 20, offset: 0 },
    '/api/ai/telemetry/summary': { totalRequests: 0, totalErrors: 0, avgResponseTimeMs: 0, totalTokensUsed: 0, totalCostUsd: 0, toolUsage: {}, agentUsage: {}, errorRate: 0 },
    '/api/analytics/dashboard': {
      overview: { totalFarmers: 0, totalOfficers: 0, activeConversations: 0, visitsThisMonth: 0, avgSatisfaction: 0, queriesResolved: 0, avgConversationsPerFarmer: 0 },
      trends: { farmersGrowth: 0, conversationsGrowth: 0, visitsGrowth: 0, satisfactionChange: 0 },
      timeline: [],
      geography: [],
    },
    '/api/analytics/performance': { timeline: [], byOfficer: [], metrics: { avgResponseTime: null, resolutionRate: null, satisfactionScore: null, followUpRate: null } },
    '/api/system/health/uploads': { scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 0, scanFailed: 0, attention: [] },
    '/api/worldmonitor/layers': { farmers: [], ndviPoints: [], pestSwarm: { clusters: [] }, soilHorizon: null, coverage: null },
    // A new organisation's settings (backend DEFAULT_TURN_TAKING).
    '/api/chatbot/turn-taking': {
      tenantId: null,
      settings: { aiFallbackMinutes: 30, workingHours: { start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5, 6], timezone: 'Africa/Nairobi' }, aiPauseAfterOfficerMinutes: 120, smsAiDailyLimit: 10 },
    },
  };
  await page.route(url => url.pathname.startsWith('/api/') && !(url.pathname in replies) && url.pathname !== '/api/auth/me' && url.pathname !== '/api/external/weather', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) })
  );
  // Map tiles from the stand-in too: a blank tile, so maps draw the same here and in CI (one
  // fetches the real tiles, the other may not reach them).
  await page.route(url => /(^|\.)(tile\.openstreetmap\.org|arcgisonline\.com|opentopomap\.org)$/.test(url.hostname), route =>
    route.fulfill({ status: 200, contentType: 'image/png', body: BLANK_TILE })
  );
  await page.route(url => url.pathname in replies, route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: replies[new URL(route.request().url()).pathname] }) })
  );
}
