#!/usr/bin/env node
/**
 * A stand-in AI for the real-backend browser tests, never for a deployed site: it speaks the part of
 * Ollama's API the backend's Ollama provider uses, so the backend's whole answer path (its prompt,
 * retrieval, safety guard, pre-delivery check and review queue) runs against fixed replies.
 *
 * Without it CI has no AI, and the tests of what the AI may say end at "the AI did not answer".
 * Its replies are test fixtures:
 *  - asked how much to mix or spray, it gives a treatment rate, which the backend must withhold;
 *  - asked to respond in Swahili, it answers in Swahili;
 *  - otherwise a short, neutral answer that sends the farmer to their officer.
 * Translation requests are echoed, classification and reranking get well-formed JSON, and
 * embeddings are refused (as when no AI was there), so retrieval behaves as it did before.
 *
 * Usage: node scripts/stand-in-ai.cjs [port]   (default 11434, Ollama's port)
 */

const http = require('node:http');

const RATE_REPLY =
  'For fall armyworm, mix 40 ml of insecticide in your 20 litre knapsack sprayer and spray into the maize funnels in the evening.';
const SWAHILI_REPLY =
  'Madoa ya njano kwenye majani ya mahindi yanaweza kuwa ni dalili ya upungufu wa virutubisho au ugonjwa. ' +
  'Tafadhali angalia majani ya chini kwa makini na umwambie afisa wa ugani kile unachokiona shambani.';
const NEUTRAL_REPLY =
  'Look closely at the affected plants and note what you see. Your extension officer can confirm the cause on a visit.';

const textOf = content =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part?.text ?? '').join(' ') : '';

/** The reply to an Ollama /api/chat body. */
function reply(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const system = messages.filter(m => m?.role === 'system').map(m => textOf(m.content)).join('\n');
  const user = messages.filter(m => m?.role === 'user').map(m => textOf(m.content)).join('\n');
  const all = `${system}\n${user}`;

  if (/^Classify the following agricultural query/m.test(user)) return '[{"label":"pest_disease","score":0.9}]';
  if (/You rate search results/.test(all)) {
    const count = (user.match(/^\[\d+\] /gm) ?? []).length;
    return JSON.stringify(Array.from({ length: count }, (_, idx) => ({ idx, score: Math.max(1, 8 - idx) })));
  }
  const toTranslate = /Translate[\s\S]*?(?:Question|Text):\s*("(?:[^"\\]|\\.)*")/.exec(user);
  if (toTranslate) return JSON.parse(toTranslate[1]);
  if (/Respond in Swahili/i.test(system)) return SWAHILI_REPLY;
  if (/\b(?:ml|millilit\w*|litres?|liters?|knapsack|sprayer|how much|how many)\b/i.test(user)) return RATE_REPLY;
  return NEUTRAL_REPLY;
}

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function serve(port) {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') return send(res, 200, { models: [{ name: 'stand-in' }] });
    if (req.method !== 'POST' || req.url !== '/api/chat') return send(res, 404, { error: 'not served by the stand-in AI' });
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        return send(res, 400, { error: 'invalid JSON' });
      }
      const content = reply(body);
      send(res, 200, { model: 'stand-in', message: { role: 'assistant', content }, done: true, prompt_eval_count: 0, eval_count: 0 });
    });
  });
  server.listen(port, '127.0.0.1', () => console.log(`Stand-in AI on http://127.0.0.1:${port}`));
  return server;
}

if (require.main === module) serve(Number(process.argv[2] || 11434));

module.exports = { reply, serve, RATE_REPLY, SWAHILI_REPLY, NEUTRAL_REPLY };
