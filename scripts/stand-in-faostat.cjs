#!/usr/bin/env node
/**
 * A stand-in for FAOSTAT's data API, for the real-backend browser tests only, never for a deployed
 * site (the backend reaches it only when FAOSTAT_API_BASE_URL points here). The prices are invented
 * test values, not FAO figures: they let a test check that producer prices appear once an
 * administrator records FAO's permission, and disappear again when it is revoked.
 *
 *   GET /PP?area=114&item=0112,01591,0115&element=5532&year=YYYY   producer prices, USD per tonne
 *   GET /FP?...                                                    no consumer prices
 *   GET /requests   {"PP": n, "FP": n}: how often the backend asked (none while rights are missing)
 *
 * Kenya (area 114) has prices for last year and, for some crops, the year before; nothing else has any.
 *
 * Usage: node scripts/stand-in-faostat.cjs [port]   (default 3320)
 */
const http = require('node:http');

const LATEST_YEAR = new Date().getFullYear() - 1;

/** Invented USD/tonne test values by year offset from the latest year; null means no row. */
const TEST_PRICES = {
  '0112': { item: 'Maize (corn)', latest: 300, previous: 250 },
  '01591': { item: 'Beans, dry', latest: 900, previous: 1000 },
  '0115': { item: 'Sorghum', latest: 320, previous: null },
};

function producerPrices(params) {
  const year = Number(params.get('year'));
  if (params.get('area') !== '114' || params.get('element') !== '5532') return [];
  const column = year === LATEST_YEAR ? 'latest' : year === LATEST_YEAR - 1 ? 'previous' : null;
  if (!column) return [];
  return (params.get('item') ?? '').split(',').flatMap(code => {
    const crop = TEST_PRICES[code];
    if (!crop || crop[column] === null) return [];
    return [{ area: 'Kenya', item: crop.item, item_code: code, element: 'Producer Price (USD/tonne)', year: String(year), unit: 'USD', value: String(crop[column]), flag: 'A' }];
  });
}

function serve(port = 3320) {
  const requests = { PP: 0, FP: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stand-in');
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return json(405, { error: 'GET only' });
    if (url.pathname === '/requests') return json(200, requests);
    if (url.pathname.endsWith('/PP')) {
      requests.PP += 1;
      return json(200, { data: producerPrices(url.searchParams) });
    }
    if (url.pathname.endsWith('/FP')) {
      requests.FP += 1;
      return json(200, { data: [] });
    }
    return json(404, { error: 'not found' });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (require.main === module) {
  const port = Number(process.argv[2] ?? 3320);
  serve(port).then(() => console.log(`Stand-in FAOSTAT on 127.0.0.1:${port} (test prices for Kenya, ${LATEST_YEAR})`));
}

module.exports = { producerPrices, serve, LATEST_YEAR, TEST_PRICES };
