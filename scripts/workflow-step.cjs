'use strict';

// Reads a step's `run: |` script out of a workflow file, so tests can run the workflow's own
// code (with stand-in tools on PATH) instead of a copy of it.
const fs = require('node:fs');
const path = require('node:path');

const WORKFLOWS = path.join(__dirname, '..', '.github', 'workflows');

/** The unindented `run: |` script of the step named `name` in `.github/workflows/<file>`. */
function stepScript(file, name) {
  const lines = fs.readFileSync(path.join(WORKFLOWS, file), 'utf8').split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (start === -1) throw new Error(`${file} has no step named "${name}"`);
  const next = lines.findIndex((line, i) => i > start && /^\s*- name: /.test(line));
  const run = lines.findIndex((line, i) => i > start && (next === -1 || i < next) && line.trim() === 'run: |');
  if (run === -1) throw new Error(`step "${name}" in ${file} has no run: | script`);
  const indent = lines[run + 1].match(/^ */)[0].length;
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== '' && line.match(/^ */)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

module.exports = { stepScript };
