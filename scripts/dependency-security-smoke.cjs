'use strict';
// Regression for parent-major upgrades chosen to eliminate transitive parser CVEs.
// This complements, not replaces, the live npm-audit gate.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { parseHTML } = require('linkedom');
const { parseDocument } = require('htmlparser2');
const domutils = require('domutils');
const { JSDOM } = require('jsdom');
const parse5 = require('parse5');
const yaml4 = require('js-yaml');
const yaml3 = createRequire(require.resolve('@istanbuljs/load-nyc-config'))('js-yaml');
const axios = require('axios');
const tar = require('tar');
const WS = require('ws');
const fixture = '<main><label for="x">Hello</label><input id="x" value="1"><p>🌱</p></main>';
const linked = parseHTML(fixture).document;
assert.equal(linked.querySelector('label').textContent, 'Hello');
assert.equal(linked.querySelector('#x').getAttribute('value'), '1');
assert.equal(linked.querySelector('p').textContent, '🌱');
const dom = new JSDOM(fixture, { url: 'https://example.invalid/' });
try {
    const input = dom.window.document.querySelector('input');
    assert.equal(input.value, '1');
    let changes = 0;
    input.addEventListener('change', () => { changes++; });
    input.dispatchEvent(new dom.window.Event('change'));
    assert.equal(changes, 1);
} finally { dom.window.close(); }
assert.equal(domutils.textContent(parseDocument('<p>ok</p>')), 'ok');
assert.ok(parse5.serialize(parse5.parse(fixture)).includes('🌱'));
assert.deepEqual(yaml4.load('list: [a, b]'), { list: ['a', 'b'] });
assert.deepEqual(yaml3.safeLoad('list: [a, b]'), { list: ['a', 'b'] });
assert.equal(axios.getUri({ baseURL: 'https://example.invalid', url: '/health' }), 'https://example.invalid/health');
assert.equal(typeof tar.create, 'function');
assert.equal(typeof WS.WebSocketServer, 'function');
console.log('PASS parser/DOM, jsdom events, YAML v3/v4, axios, tar, ws compatibility checks');
