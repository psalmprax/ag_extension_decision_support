#!/usr/bin/env node
/**
 * Stage push gate. A pull request from this repository's stage branch skips its own copies of the
 * CI jobs, because stage's push runs test the same commit. This gate keeps that honest: it waits
 * for those push runs on the pull request's head commit and fails unless every one of them passed,
 * so a skipped pull-request check can never stand in for a failed push run.
 *
 * It blocks a merge only where master's ruleset requires the "Stage push checks passed" check.
 * Re-running a failed push run does not re-run this gate: re-run this job once the push run passes.
 *
 * Env: GITHUB_REPOSITORY (owner/name), HEAD_SHA, GITHUB_TOKEN (actions: read),
 *      GATE_TIMEOUT_MINUTES (default 110), GATE_POLL_SECONDS (default 60).
 * Exit codes: 0 every push run passed, 1 one failed or they did not finish in time, 2 usage error.
 */

/** The branch whose push runs stand in for the pull request's skipped jobs. */
const STAGE_BRANCH = 'stage';

/** The workflows that run on every push to stage, by file. */
const STAGE_PUSH_WORKFLOWS = [
  '.github/workflows/ci-cd.yml',
  '.github/workflows/security-audit.yml',
  '.github/workflows/quality-gates.yml',
  '.github/workflows/e2e-real-backend.yml',
  '.github/workflows/modern-web-guidance.yml',
];

const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Where the push runs stand, from the runs the Actions API lists for the commit.
 * Only push runs on stage count: the same commit pushed to another branch proves nothing here.
 * The newest run of each workflow counts (a re-run replaces an older attempt in the same run).
 * @returns {{ state: 'passed' | 'failed' | 'waiting', failed: string[], waiting: string[] }}
 */
function verdict(runs, required = STAGE_PUSH_WORKFLOWS) {
  const failed = [];
  const waiting = [];
  for (const workflow of required) {
    const latest = runs
      .filter(run => run.event === 'push' && run.head_branch === STAGE_BRANCH && run.path === workflow)
      .sort((a, b) => b.run_number - a.run_number || Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (!latest || latest.status !== 'completed') waiting.push(workflow);
    else if (latest.conclusion !== 'success') failed.push(`${workflow} (${latest.conclusion})`);
  }
  if (failed.length > 0) return { state: 'failed', failed, waiting };
  return { state: waiting.length > 0 ? 'waiting' : 'passed', failed, waiting };
}

async function listRuns(repository, sha, token) {
  const url = `https://api.github.com/repos/${repository}/actions/runs?head_sha=${encodeURIComponent(sha)}&event=push&branch=${STAGE_BRANCH}&per_page=100`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} listing the runs for ${sha}`);
  const body = await response.json();
  return body.workflow_runs ?? [];
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const { GITHUB_REPOSITORY: repository, HEAD_SHA: sha, GITHUB_TOKEN: token } = process.env;
  if (!repository || !sha || !token) {
    console.error('GITHUB_REPOSITORY, HEAD_SHA and GITHUB_TOKEN are required.');
    return 2;
  }
  const deadline = Date.now() + Number(process.env.GATE_TIMEOUT_MINUTES || 110) * 60_000;
  const pollMs = Number(process.env.GATE_POLL_SECONDS || 60) * 1000;
  for (;;) {
    let result;
    try {
      result = verdict(await listRuns(repository, sha, token));
    } catch (error) {
      // A failed request is retried at the next poll; the deadline still applies.
      console.warn(`Could not read the push runs: ${error.message}`);
      result = { state: 'waiting', failed: [], waiting: ['(the runs could not be read)'] };
    }
    if (result.state === 'passed') {
      console.log(`Every stage push run on ${sha} passed.`);
      return 0;
    }
    if (result.state === 'failed') {
      console.error(`Stage push runs on ${sha} did not pass: ${result.failed.join(', ')}`);
      return 1;
    }
    if (Date.now() + pollMs > deadline) {
      console.error(`Stage push runs on ${sha} did not finish in time: ${result.waiting.join(', ')}`);
      return 1;
    }
    console.log(`Waiting for: ${result.waiting.join(', ')}`);
    await sleep(pollMs);
  }
}

if (require.main === module) {
  main().then(code => process.exit(code));
}

module.exports = { verdict, STAGE_PUSH_WORKFLOWS };
