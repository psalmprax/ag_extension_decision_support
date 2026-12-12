#!/usr/bin/env node
/**
 * Reads the production failure summary (GET /api/v1/monitoring/failures) from stdin and
 * decides whether it is worth a person's attention. Used by .github/workflows/error-watch.yml.
 *
 * Alerts on:
 * - any server error (status 500 and up), even once;
 * - any route answering with the same 4xx status at least 5 times in the window
 *   (401 is never recorded: it is the normal "please sign in" answer);
 * - any browser error (uncaught error, failed promise or crash screen) seen 3 times or more.
 *
 * Writes `alert=true|false` and a Markdown table to the files given as arguments
 * (normally $GITHUB_OUTPUT and a body file).
 *
 * `error-watch.cjs --refused <status> <answer file> <body file>` writes the issue text for a
 * summary the server refused (403 or 404): what refused it and how to fix it.
 */
'use strict';

const fs = require('node:fs');

const THRESHOLDS = { serverError: 1, clientError: 5, browser: 3 };

/** @param {{kind:string,method:string,route:string,status:number,count:number,sample?:string}} failure */
function needsAttention(failure) {
  if (failure.kind === 'browser') return failure.count >= THRESHOLDS.browser;
  if (failure.status >= 500) return failure.count >= THRESHOLDS.serverError;
  return failure.count >= THRESHOLDS.clientError;
}

function cell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').slice(0, 200);
}

/** Markdown table of the failures that need attention, most frequent first. */
function report(summary) {
  const failures = Array.isArray(summary?.failures) ? summary.failures : [];
  const flagged = failures.filter(needsAttention).sort((a, b) => b.count - a.count);
  if (flagged.length === 0) return { alert: false, body: '' };
  const rows = flagged.map(f => {
    const what = f.kind === 'browser' ? `browser (${f.method.toLowerCase()})` : f.method;
    const status = f.kind === 'browser' ? '' : f.status;
    return `| ${cell(what)} | \`${cell(f.route)}\` | ${status} | ${f.count} | ${cell(f.sample)} |`;
  });
  const body = [
    `Failures in the last ${summary.hours ?? 1} hour(s), up to ${summary.generatedAt ?? 'now'}:`,
    '',
    '| What | Route or page | Status | Times | Error text |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    `Alerts at: any 5xx; the same 4xx on one route ${THRESHOLDS.clientError}+ times; the same browser error ${THRESHOLDS.browser}+ times. ` +
      'Stack traces are in Sentry when SENTRY_DSN is set. This issue closes itself after a check with nothing over these limits.',
  ].join('\n');
  return { alert: true, body };
}

/** Whether a refused summary's answer came from the app itself (its JSON error body). */
function answeredByApp(text) {
  try {
    const body = JSON.parse(text);
    return Boolean(body) && body.success === false && typeof body.error === 'string';
  } catch {
    return false;
  }
}

/**
 * Says why the server refused the failure summary (403 or 404) and how to fix it. It never
 * looks at the token: this repository is public, so nothing here may describe the secret.
 */
function whyRefused(status, fromApp) {
  if (!fromApp) {
    return `The ${status} did not come from the app: something in front of it (a proxy or a firewall) answered instead.`;
  }
  if (status === 404) {
    return 'The server has no MONITORING_TOKEN, so it hides the failure summary. Set the repository secret, then deploy production.';
  }
  return [
    "The server's MONITORING_TOKEN differs from the repository secret this check sends. Known causes:",
    '- the production environment has its own MONITORING_TOKEN secret: the deploy writes that one, this check sends the repository one;',
    '- the secret is shorter than 16 characters, which the server refuses;',
    '- the secret holds a "$" or a space before "#", which deploys before scripts/set-env-value.sh wrote to .env so that Docker Compose cut it short.',
    '',
    'One fix covers all three: set a value of letters and digits only (for example the output of `openssl rand -hex 32`) as the repository secret, delete the production environment\'s copy or give it the same value, then deploy production.',
  ].join('\n');
}

/** The issue text for a refused check. */
function refusedBody(status, fromApp, when) {
  return `Production errors are not being checked: the failure summary (/api/v1/monitoring/failures) answered HTTP ${status} at ${when}.\n\n${whyRefused(status, fromApp)}\n\nThis issue closes itself after the next check that reads the summary.\n`;
}

if (require.main === module && process.argv[2] === '--refused') {
  const [, , , status, summaryFile, bodyFile] = process.argv;
  let answer = '';
  try {
    answer = fs.readFileSync(summaryFile, 'utf8');
  } catch (error) {
    console.error(`error-watch: no answer to read (${error.message})`);
  }
  const fromApp = answeredByApp(answer);
  fs.writeFileSync(bodyFile, refusedBody(Number(status), fromApp, `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`));
  console.log(`::warning::The failure summary answered HTTP ${status}, so errors were not checked. ${whyRefused(Number(status), fromApp).split('\n')[0]}`);
} else if (require.main === module) {
  const [outputFile, bodyFile] = process.argv.slice(2);
  let summary;
  try {
    summary = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch (error) {
    console.error(`error-watch: the failure summary is not JSON (${error.message})`);
    process.exit(2);
  }
  const { alert, body } = report(summary);
  if (outputFile) fs.appendFileSync(outputFile, `alert=${alert}\n`);
  if (bodyFile) fs.writeFileSync(bodyFile, body);
  console.log(alert ? body : 'Nothing over the alert limits.');
}

module.exports = { needsAttention, report, answeredByApp, whyRefused, refusedBody, THRESHOLDS };
