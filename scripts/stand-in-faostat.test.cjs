'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { producerPrices, serve, LATEST_YEAR } = require('./stand-in-faostat.cjs');

const params = query => new URLSearchParams(query);

test('gives Kenya test producer prices for last year and, where set, the year before', () => {
  const latest = producerPrices(params(`area=114&item=0112,01591,0115&element=5532&year=${LATEST_YEAR}`));
  assert.deepEqual(latest.map(row => [row.item_code, row.value]), [['0112', '300'], ['01591', '900'], ['0115', '320']]);
  const previous = producerPrices(params(`area=114&item=0112,01591,0115&element=5532&year=${LATEST_YEAR - 1}`));
  assert.deepEqual(previous.map(row => row.item_code), ['0112', '01591']);
});

test('has nothing for another country, another element or another year', () => {
  assert.deepEqual(producerPrices(params(`area=130&item=0112&element=5532&year=${LATEST_YEAR}`)), []);
  assert.deepEqual(producerPrices(params(`area=114&item=0112&element=5531&year=${LATEST_YEAR}`)), []);
  assert.deepEqual(producerPrices(params(`area=114&item=0112&element=5532&year=${LATEST_YEAR + 1}`)), []);
});

test('counts the requests it gets, so a test can tell whether the backend asked at all', async () => {
  const server = await serve(0);
  const { port } = server.address();
  try {
    const before = await (await fetch(`http://127.0.0.1:${port}/requests`)).json();
    assert.deepEqual(before, { PP: 0, FP: 0 });
    const body = await (await fetch(`http://127.0.0.1:${port}/faostat/api/v1/en/data/PP?area=114&item=0112&element=5532&year=${LATEST_YEAR}&format=json`)).json();
    assert.equal(body.data[0].value, '300');
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/requests`)).json(), { PP: 1, FP: 0 });
  } finally {
    server.close();
  }
});
