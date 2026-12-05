#!/usr/bin/env node
'use strict';

/**
 * The feature map (docs/feature-map.json) says, for every feature, whether it works and what
 * proves it. "Done" means proven by use, so this check fails when:
 *   - a menu item in src/frontend/src/config/navItems.ts has no entry (nothing ships unmapped);
 *   - a status is not one of working, partial, experimental, off;
 *   - a feature marked working names no real-backend test that drives it: a proof
 *     `src/frontend/tests-e2e/<spec>.spec.ts::<test title>` whose title is a test in it (in a
 *     browser for a feature used through a screen; through the API only for a rule with no screen,
 *     which reviewers check, since a script cannot tell the two apart);
 *   - a feature marked partial or experimental names no test at all;
 *   - a named test file does not exist;
 *   - a feature marked off names no switch, or its switch is not actually off: a setting that
 *     .env.example documents as false and docker-compose.yml does not default to anything else,
 *     or a code constant (`file.ts#NAME`) declared false;
 *   - docs/FEATURE_MAP.md is not the table this script prints (run with --write to refresh it).
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DASHBOARD = path.join(ROOT, 'ag-extension-dashboard');
const MAP_PATH = path.join(ROOT, 'docs', 'feature-map.json');
const TABLE_PATH = path.join(ROOT, 'docs', 'FEATURE_MAP.md');
const NAV_PATH = path.join(DASHBOARD, 'src', 'frontend', 'src', 'config', 'navItems.ts');
const ENV_EXAMPLE_PATH = path.join(DASHBOARD, '.env.example');
const COMPOSE_PATH = path.join(DASHBOARD, 'docker-compose.yml');

const STATUSES = ['working', 'partial', 'experimental', 'off'];
const BROWSER_SPEC = /^ag-extension-dashboard\/src\/frontend\/tests-e2e\/.+\.spec\.ts$/;

/** The menu's item ids, as navItems.ts declares them (`id: 'visits',`). */
function menuIds(navSource) {
  return [...navSource.matchAll(/^\s*id:\s*'([a-z0-9_]+)',?\s*$/gm)].map(match => match[1]);
}

/** A proof names a file, and for a browser test also the test: `path/to/x.spec.ts::its title`. */
function splitProof(proof) {
  const at = proof.indexOf('::');
  return at === -1 ? { file: proof, title: null } : { file: proof.slice(0, at), title: proof.slice(at + 2) };
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `source` declares a Playwright test (or describe block) with exactly this title. */
function declaresTest(source, title) {
  return new RegExp(`\\btest(?:\\.describe)?(?:\\.serial)?\\(\\s*(['"\`])${escapeRegExp(title)}\\1`).test(source);
}

/** The default docker-compose.yml gives a setting (`NAME: ${NAME:-false}`), or null when it sets none. */
function composeDefault(compose, name) {
  const match = compose.match(new RegExp(`\\b${name}:\\s*\\$\\{${name}:-([^}]*)\\}`));
  return match ? match[1] : null;
}

/** Settings .env.example documents, with their example values (`FARMER_ALERTS_ENABLED=false`). */
function documentedSettings(envExample) {
  return new Map([...envExample.matchAll(/^\s*([A-Z][A-Z0-9_]*)=(\S*)/gm)].map(match => [match[1], match[2]]));
}

/**
 * Whether a switch is off: a setting .env.example documents as false, or a code constant
 * (`path/to/file.ts#NAME`) declared `export const NAME = false`. Returns why not, or null.
 */
function switchProblem(name, { settings, read, compose = '' }) {
  const [file, constant] = name.split('#');
  if (constant) {
    const source = read(file);
    if (source === null) return `switch file ${file} does not exist`;
    return new RegExp(`export const ${constant}\\s*=\\s*false\\b`).test(source) ? null : `${constant} in ${file} is not declared false`;
  }
  if (!settings.has(name)) return `switch ${name} is not documented in .env.example`;
  if (settings.get(name) !== 'false') return `.env.example does not show ${name}=false`;
  const deployed = composeDefault(compose, name);
  return deployed === null || deployed === 'false' ? null : `docker-compose.yml defaults ${name} to "${deployed}"`;
}

/** Every problem with the map, as sentences; empty when the map is sound. */
function validate(map, { menu, exists, settings, read, compose = '' }) {
  const problems = [];
  const features = Array.isArray(map.features) ? map.features : [];
  if (features.length === 0) problems.push('The map lists no features.');
  const ids = new Set();
  for (const feature of features) {
    const name = feature.id || '(no id)';
    if (!feature.id || !/^[a-z0-9-]+$/.test(feature.id)) problems.push(`${name}: needs an id of lower-case words joined by hyphens.`);
    if (ids.has(feature.id)) problems.push(`${name}: listed twice.`);
    ids.add(feature.id);
    if (!feature.name) problems.push(`${name}: needs a name.`);
    if (!STATUSES.includes(feature.status)) problems.push(`${name}: status "${feature.status}" is not one of ${STATUSES.join(', ')}.`);
    if (!feature.evidence) problems.push(`${name}: needs a sentence saying what the proof shows.`);

    const proof = (Array.isArray(feature.proof) ? feature.proof : []).map(splitProof);
    for (const { file, title } of proof) {
      if (!exists(file)) problems.push(`${name}: proof ${file} does not exist.`);
      else if (title !== null && !declaresTest(read(file) ?? '', title)) problems.push(`${name}: ${file} has no test titled "${title}".`);
    }
    if (feature.status === 'working' && !proof.some(({ file, title }) => BROWSER_SPEC.test(file) && title !== null)) {
      problems.push(`${name}: marked working, but names no browser test under src/frontend/tests-e2e/ (as spec.ts::test title) that drives it.`);
    }
    if ((feature.status === 'partial' || feature.status === 'experimental') && proof.length === 0) {
      problems.push(`${name}: marked ${feature.status}, but names no test.`);
    }
    if (feature.status === 'off') {
      const why = feature.switch ? switchProblem(feature.switch, { settings, read, compose }) : 'it names no switch that turns it on';
      if (why) problems.push(`${name}: marked off, but ${why}.`);
    }
  }
  const mapped = new Set(features.map(feature => feature.menuItem).filter(Boolean));
  for (const id of menu) {
    if (!mapped.has(id)) problems.push(`Menu item "${id}" has no entry in the feature map.`);
  }
  for (const feature of features) {
    if (feature.menuItem && !menu.includes(feature.menuItem)) problems.push(`${feature.id}: menu item "${feature.menuItem}" is not in the menu.`);
  }
  return problems;
}

const LABEL = { working: 'Working', partial: 'Partial', experimental: 'Experimental', off: 'Off' };
const cell = text => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The human-readable table, generated so it cannot drift from the map. */
function renderMarkdown(map) {
  const counts = STATUSES.map(status => `${map.features.filter(f => f.status === status).length} ${status}`).join(', ');
  const rows = [...map.features]
    .sort((a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || a.name.localeCompare(b.name))
    .map(f => {
      const proof = (f.proof || []).map(splitProof)
        .map(({ file, title }) => `\`${file.replace(/^ag-extension-dashboard\//, '')}\`${title ? `: ${cell(title)}` : ''}`)
        .join('<br>') || 'None';
      const status = f.status === 'off' ? `${LABEL[f.status]} (\`${f.switch.split('#').pop()}\`)` : LABEL[f.status];
      return `| ${cell(f.name)} | ${status} | ${cell(f.evidence)} | ${proof} |`;
    });
  return [
    '# Feature map',
    '',
    `Generated from [feature-map.json](feature-map.json) by \`node scripts/feature-map-check.cjs --write\`; edit the JSON, not this file. ${counts}.`,
    '',
    '**Working** means a named test drives the feature end to end on a real backend: in a browser for a feature people use through a screen, or through the API for a rule with no screen of its own (access boundaries, photo storage), as its evidence says. **Partial** means tests cover parts of it, cover it only through the API although it has a screen, or a browser test only opens it. **Experimental** means it is built but not reachable as users would use it. **Off** means it is switched off by the named setting.',
    '',
    '| Feature | Status | What the proof shows | Proof |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

function main(argv) {
  const map = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
  const problems = validate(map, {
    menu: menuIds(fs.readFileSync(NAV_PATH, 'utf8')),
    exists: file => fs.existsSync(path.join(ROOT, file)),
    settings: documentedSettings(fs.readFileSync(ENV_EXAMPLE_PATH, 'utf8')),
    read: file => (fs.existsSync(path.join(ROOT, file)) ? fs.readFileSync(path.join(ROOT, file), 'utf8') : null),
    compose: fs.readFileSync(COMPOSE_PATH, 'utf8'),
  });
  const table = renderMarkdown(map);
  if (argv.includes('--write')) fs.writeFileSync(TABLE_PATH, table);
  else if (!fs.existsSync(TABLE_PATH) || fs.readFileSync(TABLE_PATH, 'utf8') !== table) {
    problems.push('docs/FEATURE_MAP.md is out of date: run node scripts/feature-map-check.cjs --write.');
  }
  if (problems.length > 0) {
    console.error(`Feature map check failed (${problems.length}):\n${problems.map(p => `  - ${p}`).join('\n')}`);
    return 1;
  }
  console.log(`Feature map OK: ${map.features.length} features, every menu item mapped, every claim backed by a test that exists.`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { menuIds, documentedSettings, switchProblem, declaresTest, composeDefault, validate, renderMarkdown };
