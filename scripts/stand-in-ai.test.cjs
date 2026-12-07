const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reply, serve, RATE_REPLY, SWAHILI_REPLY, NEUTRAL_REPLY } = require('./stand-in-ai.cjs');

const chat = (system, user) => ({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });

test('asked how much to mix, it gives a treatment rate for the backend to withhold', () => {
  const question = 'Fall armyworm is eating my maize. How many ml of insecticide do I mix in my 20 litre knapsack sprayer?';
  assert.equal(reply(chat('Respond in English (en), even when the sources are in another language.', question)), RATE_REPLY);
});

test('asked to respond in Swahili, it answers in Swahili', () => {
  const answer = reply(chat('Respond in Swahili (sw), even when the sources are in another language.', 'Majani ya mahindi yangu yana madoa ya njano. Nifanye nini?'));
  assert.equal(answer, SWAHILI_REPLY);
});

test('otherwise a neutral answer that sends the farmer to their officer', () => {
  assert.equal(reply(chat('Respond in English (en).', 'My beans have yellow leaves after heavy rain.')), NEUTRAL_REPLY);
  assert.match(NEUTRAL_REPLY, /officer/);
});

test('in the knowledge path the directive comes first: only the question decides the reply', () => {
  const directive = 'Use generic knapsack conversions only from the sources. Respond in English (en).';
  const prompt = `${directive}\n\nSources: ...\nQuestion: My beans have yellow leaves after heavy rain.`;
  assert.equal(reply({ messages: [{ role: 'system', content: 'You are an analyst.' }, { role: 'user', content: prompt }] }), NEUTRAL_REPLY);
  const swahili = 'Respond in Swahili (sw), even when the sources are in another language.\nQuestion: Majani yana madoa.';
  assert.equal(reply({ messages: [{ role: 'user', content: swahili }] }), SWAHILI_REPLY);
});

test('a translation request with an escape JSON does not allow still gets an answer', () => {
  const prompt = 'Translate this farmer\'s question into English.\n\nQuestion: "bad \\q escape"';
  assert.equal(typeof reply({ messages: [{ role: 'user', content: prompt }] }), 'string');
});

test('a translation request gets the question back unchanged', () => {
  const prompt = 'Translate this farmer\'s question into English for a search engine.\nReply with only the English question on one line.\n\nQuestion: "Majani ya mahindi \\"yangu\\""';
  assert.equal(reply({ messages: [{ role: 'user', content: prompt }] }), 'Majani ya mahindi "yangu"');
});

test('classification and reranking get well-formed JSON', () => {
  const labels = JSON.parse(reply({ messages: [{ role: 'user', content: 'Classify the following agricultural query into one of these categories: a, b.' }] }));
  assert.equal(labels[0].label, 'pest_and_disease');
  const rerank = 'You rate search results for an agricultural advisory service.\nQuestion: "q"\n\nPassages:\n[0] "a"\n[1] "b"\n[2] "c"';
  assert.deepEqual(JSON.parse(reply({ messages: [{ role: 'user', content: rerank }] })).map(s => s.idx), [0, 1, 2]);
});

test('serves Ollama\'s tags and chat, and refuses embeddings', async () => {
  const server = serve(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/tags`)).status, 200);
    const chatResponse = await fetch(`${base}/api/chat`, { method: 'POST', body: JSON.stringify(chat('Respond in English (en).', 'How much should I spray?')) });
    assert.equal((await chatResponse.json()).message.content, RATE_REPLY);
    assert.equal((await fetch(`${base}/api/embeddings`, { method: 'POST', body: '{}' })).status, 404);
  } finally {
    server.close();
  }
});
