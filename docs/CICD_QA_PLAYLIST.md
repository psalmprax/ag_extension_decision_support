# CI/CD Q&A Playlist

This playlist is the operational companion for the Ag-Extension Decision Support Dashboard CI/CD system. It is written as a question-and-answer sequence for developers, reviewers, release managers, and operators.

Use it during onboarding, pull-request review, staging releases, production releases, and incident response.

## How to use this playlist

- Read Sections 1–4 before changing a workflow.
- Read Sections 5–8 before merging or releasing.
- Use Sections 9–12 when a pipeline or deployment fails.
- Treat every command and gate as a repository contract; do not replace it with an assumed equivalent.
- Never place secrets, tokens, database passwords, or provider credentials in workflow files, logs, commits, or screenshots.

---

## 1. Pipeline orientation

### Q1. What does this repository deploy?

**A.** The main deployable system is the agricultural extension dashboard, consisting of:

- An Express/TypeScript backend.
- A React/Vite frontend and PWA assets.
- PostgreSQL with Prisma and pgvector support.
- Redis for cache, queues, and Socket.IO infrastructure.
- Background workers for email, alerts, and ingestion.
- Optional agent services and a browser extension.

The repository also contains mobile and browser-extension packaging workflows. A change should be validated against every artifact it can affect, not only the dashboard bundle.

### Q2. Which CI/CD workflows exist?

**A.** The root README identifies these GitHub Actions workflows:

- `.github/workflows/ci-cd.yml` — general CI/CD pipeline.
- `.github/workflows/security-audit.yml` — security and dependency checks.
- `.github/workflows/deploy-stage.yml` — staging deployment.
- `.github/workflows/deploy-all.yml` — broader deployment orchestration.
- `.github/workflows/mobile-release.yml` — mobile release automation.

Always inspect the workflow file before changing assumptions about triggers, environments, permissions, or required checks.

### Q2a. How can I verify a real AIHubMix response?

Run **Run Production Diagnostics** manually in GitHub Actions. Its first step
calls AIHubMix directly from the running backend container using its deployed
`AIHUBMIX_API_KEY` and `AI_PRIMARY_MODEL` (default `gemini-3.1-flash-lite`).
It prints the prompt, HTTP status, returned text, model, and elapsed time,
without printing credentials. The request disables web search and fallback,
uses at most 128 output tokens, and times out after 45 seconds.
Missing credentials, unsuccessful HTTP responses, invalid/empty responses, and
timeouts fail the job with red output and a GitHub error annotation. This is a
manual live check that may incur provider usage, not a mocked unit test or an
automatic deployment gate. Production environment approval still applies.
Enable the optional `discover_models` input to query `/v1/models` with the
deployed key and test up to three available lightweight models instead of the
configured model. Each request is independently reported; any failed request
fails the job. Discovery does not change production configuration and may incur
up to three small completion requests.
With discovery disabled, `use_verified_model` first probes `gemini-3.1-flash-lite`,
then persists it in production's `.env` and recreates only the backend without
building or restarting databases. Readiness and the container's model setting
are checked; a failed update restores the previous environment. Repository or
environment `AI_PRIMARY_MODEL` secrets/variables still override deployment
defaults. Deployment synchronization replaces the known retired
`gemini-2.5-flash` override with verified `gemini-3.1-flash-lite` and logs a
warning; other explicit model choices are preserved. Update stale GitHub
secrets/variables to remove the obsolete override at its source.

### Q2b. Which CI log messages need investigation?

Frontend coverage must include `src/lib/swRegistration.ts`. The standalone
`vitest.config.ts` loads the PWA plugin so `virtual:pwa-register` resolves during
both tests and uncovered-file transforms; do not exclude the registration module
to silence a parser error. The plugin's default development mode does not
register a service worker in jsdom.

PostgreSQL CI health checks must specify the configured user and database:
`pg_isready -U psalmprax -d ag_extension`. A bare `pg_isready` selects the container
OS user (`root`) and produces repeated role errors despite a ready database.
Expected negative-path test logs and successful Playwright dependency installs
are not test failures. Do not suppress production error reporting to quiet tests.

Inspect dependency findings with
`npm audit --workspace=ag-extension-frontend --workspace=ag-extension-backend`.
Apply compatible patches and validate the affected workspaces. Workspace-level
`overrides` are ignored by npm; required overrides belong in the root manifest.
The selector-parser override stays within major version 6. Vitest and its V8
coverage provider must be upgraded together. Do not use `npm audit fix --force`:
some suggested "fixes" downgrade tooling or change dependency APIs. Remaining
unpatched or major-only advisories must be reported rather than hidden.

As of 2026-11-17, `GHSA-fc5q-39xc-vjpf` affects every published Picomatch
version through `4.0.7`; upstream lists no patched version. The expiring
exception in `scripts/audit-allowlist.json` (`expires: 2026-12-01`) covers the
dev/build/test tooling scopes (`ag_extension_decision_support`, `backend`,
`frontend`, and `ag-extension-browser-ext`). Production runtime dependencies
are verified separately with `--omit-dev` (which allows no exemptions and has
zero `picomatch` high/critical findings, while frontend production nginx ships
compiled assets rather than Node tooling). This does **not** remediate
Picomatch: monitor the advisory, install a patched release once available, and
remove the exception. The gate still rejects unrelated advisories, production
runtime advisories (`--omit-dev`), and expired/stale exceptions, and audits
subpackages with standalone lockfiles (`--workspaces=false`) so root overrides
cannot mask subpackage advisories.
Peer-dependency cycles (such as Vitest and its coverage provider) may inherit
an exception only when their dependency graph reaches a reviewed exception or
a below-threshold finding and contains no unreviewed advisory or unknown node.
Regression checks: `node --test scripts/npm-audit-gate.test.cjs`.

### Q2c. Why can a pest-threshold answer become a treatment-rate warning?

The generated-advice guard withholds unverified pesticide doses, concentrations,
and product-specific harvest/re-entry intervals. An explicit crop-population
percentage (for example, the percentage of sampled plants affected) is a scouting
measurement, not a product concentration. Preserve that distinction without
treating any example percentage as a universal treatment trigger: thresholds
still need source evidence, crop stage, and local applicability. Mixed answers
that also contain an unverified dose must still be withheld.

The RAG answer cache uses policy namespace `rag:advisory-v6` so older answers
incorrectly replaced by the warning are not reused. Regression coverage is in
`advisoryPolicy.test.ts` and `askPipeline.advisoryPolicy.test.ts`.

The same version (`ADVISORY_CACHE_VERSION` in `sharedAnswerCache.ts`) is part of
the key of the shared answer cache (`shared_answer_cache` table): answers written
from cited sources, reused for anyone who asks the same question for the same
country, region, language and farm details in the same month. Answers with live
data, tool output, photos, price or weather questions, safety-guard changes or
invalid citations are never shared; a cached answer whose knowledge-base sources
were since edited, re-tagged or deleted is dropped (`knowledge_sources_fingerprint()`
in migration `20261204090000`). Bump the version to drop every cached answer after
a policy change. Coverage: `sharedAnswerCache.test.ts`, `askPipeline.sharedCache.test.ts`.

### Q2d. Why does photo review show no lesion overlay or withhold treatment?

The current image-diagnosis response supplies observations, not localized lesion
coordinates. The loupe is for pixel inspection; an absent overlay does not mean
the specimen is healthy. Do not fabricate lesion regions or saliency maps.

Vision observations remain unconfirmed even at high model-reported confidence.
Photo review displays possible nutrient issues, disease descriptions and reported
symptoms, with general monitoring, field-context and testing steps. These low-risk
steps do not require product authorization. Disease-specific prescriptions remain
withheld pending confirmation and applicable local authorization; raw model
treatment/prevention instructions and fertilizer rates are not passed through.
Unknown provider model names remain unset rather than using a guessed model.

### Q2e. How are broad-region questions and the optional farm profile reconciled?

An explicit country or broad region in the current question (for example,
West Africa) takes precedence over the saved country/coordinates and any
auto-appended precision-intake profile. The intake metadata is removed from the
retrieval query and passed separately as optional context. Intake fields are
blank by default so an unselected Midwest climate zone is never attached to a
question. Seasonal answers should stay at the requested geographic scale and
must not invent one planting calendar for a diverse region. Regression coverage
is in `askPipeline.advisoryPolicy.test.ts` and `AgronomicIntakeCard.test.tsx`.

### Q3. What is the normal lifecycle for a code change?

**A.** The project lifecycle is:

1. Define the requirement and affected systems.
2. Plan the exact files and verification steps.
3. Obtain approval when the change is non-trivial.
4. Implement tests alongside production code.
5. Run lint, typechecks, builds, and tests.
6. Review the diff for security, accessibility, and truthfulness.
7. Validate release readiness.
8. Merge and deploy through the approved branch/workflow path.

### Q4. Which branch is used for local implementation?

**A.** Local implementation is performed on `stage`. The repository instructions require local merging from `stage` into local `master` only after verification. Remote synchronization is restricted to the remote `stage` branch. Do not push directly to remote `master`.

### Q5. What should a pull request prove?

**A.** It should prove:

- The requested behavior is implemented, not merely visually simulated.
- Existing behavior is preserved unless intentionally changed.
- Failure and unavailable states are explicit.
- Inputs are validated and outputs are safely rendered.
- Backend and frontend contracts agree.
- Tests cover changed high-risk paths.
- Lint, builds, tests, and quality gates pass.
- No unrelated files or secrets are included.

---

## 2. Local validation playlist

### Q6. What is the minimum local validation command?

**A.** From the repository root:

```bash
npm test
npm run lint
npm run build:backend
npm run build:frontend
```

Use the package-local commands when debugging a specific subsystem:

```bash
cd ag-extension-dashboard/src/backend
npm test
npm run lint
npm run build

cd ../frontend
npm run test
npm run lint
npm run build:docker
```

### Q7. What does the backend build validate?

**A.** The backend build runs TypeScript compilation and alias rewriting. It catches type errors, invalid imports, and compilation failures, but it does not prove that external providers, databases, migrations, or production secrets are correctly configured.

### Q8. What does the frontend build validate?

**A.** The frontend build runs TypeScript compilation and Vite/PWA production bundling. It catches compile-time contract errors and bundling failures. It does not prove browser behavior, API availability, accessibility, or that a button performs a real backend operation.

### Q9. What does lint validate?

**A.** ESLint checks code style and configured correctness rules. It does not replace tests, typechecking, security review, or manual inspection of simulated and unavailable states.

### Q10. What does the full test command run?

**A.** The root `npm test` runs backend Jest tests and frontend Vitest tests. Both suites must pass. A passing test suite does not authorize deployment if builds, security checks, migrations, smoke tests, or required environment checks fail.

### Q11. How should a test failure be triaged?

**A.** Classify it before editing:

1. **Product regression:** implementation changed behavior incorrectly.
2. **Contract mismatch:** frontend/backend types or response semantics disagree.
3. **Environment failure:** database, Redis, provider, or credentials unavailable.
4. **Flaky test:** timing, async cleanup, or external dependency instability.
5. **Test defect:** assertion no longer represents intended behavior.

Fix the underlying category. Do not weaken assertions merely to make CI green.

### Q12. What is `git diff --check` for?

**A.** It catches whitespace errors and malformed patch formatting:

```bash
git diff --check
```

Run it before review and before committing.

---

## 3. Quality and Fallow gates

### Q13. What is Fallow used for?

**A.** Fallow provides static health and regression analysis, including dead code, complexity, duplication, dependency resolution, styling, and refactoring signals. It is a quality diagnostic, not a replacement for functional tests.

### Q14. Which Fallow commands should be run?

**A.** Run:

```bash
npm run fallow:audit
npm run fallow:check
npx fallow health --top 30
```

For machine-readable investigation:

```bash
npx fallow audit --base HEAD --format json
```

### Q15. What does “introduced” mean in a Fallow audit?

**A.** An introduced finding is attributed to the current change relative to the selected baseline. Inherited findings existed before the change. A clean regression result means the change did not add dead code, duplication, styling problems, or complexity findings under the configured comparison.

### Q16. Should inherited findings be ignored?

**A.** No. They should be recorded and prioritized separately. They may not block the current change if the gate is new-only, but they remain maintainability and risk debt.

### Q17. How should a complexity finding be fixed?

**A.** First identify the exact function and decision points. Then:

- Extract pure parsing, validation, formatting, and mapping helpers.
- Separate data loading from rendering.
- Replace repeated conditionals with typed maps or strategy functions when behavior is uniform.
- Split large React components by independent feature responsibility.
- Add tests for branches before or alongside refactoring.

Do not add a suppression solely to hide a newly introduced finding. Suppression requires a documented reason and should be reserved for intentional, tool-inaccurate cases.

### Q18. How should duplication findings be fixed?

**A.** Confirm the duplicate is behaviorally identical. Extract a shared helper, component, DTO, or middleware only when the abstraction has a stable responsibility. Avoid extracting unrelated code just because it looks textually similar. Re-run Fallow after each extraction.

### Q19. What dependency warnings need special care?

**A.** The monorepo has package boundaries. Before installing anything:

1. Check the relevant package manifest.
2. Confirm whether the dependency is already declared in the correct workspace.
3. Check `.fallowrc.json` and package-boundary configuration.
4. Only then add a dependency or an explicit, justified Fallow ignore.

Never install duplicate packages to silence an analyzer without checking the manifests.

---

## 4. Build and artifact questions

### Q20. Which package manager should be used?

**A.** Use the package manager already configured by the repository and lockfiles. Do not substitute `pnpm`, `yarn`, or `bun` for `npm` commands unless the project configuration explicitly requires it.

### Q21. What belongs in a production artifact?

**A.** Only compiled application assets and runtime dependencies required by the selected service. Development tools, test fixtures, local secrets, `.env` files, source maps with sensitive content, and demo-only credentials must not be copied into production images unless explicitly required and reviewed.

### Q22. How should Docker services be restarted safely?

**A.** Before restarting a Compose deployment, run:

```bash
docker compose down --remove-orphans
```

This prevents stale or orphaned containers from causing name conflicts and mismatched service state.

### Q23. What is the required order for Docker deployment?

**A.** The exact workflow may vary by environment, but the safe sequence is:

1. Validate configuration and secrets.
2. Ensure shared external networks exist.
3. Remove old Compose services with `down --remove-orphans`.
4. Build or pull the intended image digest.
5. Start services with the selected Compose profile.
6. Wait for health and readiness checks.
7. Run migrations through the approved migration process.
8. Run smoke probes.
9. Confirm logs and service status.
10. Record the release version and outcome.

### Q24. Why are persistent Buildx builders removed before recreation?

**A.** The project rules require removing persistent builders such as `remote-builder` or `stage-builder` before recreating them. This forces fresh GitHub token credentials to be loaded and avoids stale or expired authentication state:

```bash
docker buildx rm remote-builder 2>/dev/null || true
docker buildx rm stage-builder 2>/dev/null || true
```

Only run this as part of the approved workflow and never remove unrelated builders.

### Q25. Where should Docker cache exports go?

**A.** The deployment rules prefer local cache directories instead of remote GHCR cache exports when registry authorization or rate limits are a concern. Bake executions must include the appropriate filesystem permission, for example:

```bash
--allow=fs="$HOME"   # the deploy user's home; /root when deploying as root
```

Cache paths should be explicit, isolated by target, and excluded from application artifacts.

### Q26. How should shared Compose networks be handled?

**A.** Shared networks such as `ag-network` should be external where required by the deployment architecture. The pipeline should verify or create the network before Compose starts:

```bash
docker network inspect ag-network >/dev/null 2>&1 || docker network create --driver bridge ag-network
```

Inspect-or-create keeps real failures (daemon errors, subnet conflicts) visible, unlike a blanket `|| true`.

Do not silently convert an external shared network into a Compose-managed network; that can cause label conflicts and cross-service outages.

---

## 5. Secrets, environments, and permissions

### Q27. Where do production secrets belong?

**A.** In the CI/CD platform’s encrypted secrets/environment configuration or the approved server secret store. They must not be committed to Git, embedded in Dockerfiles, placed in frontend bundles, or printed in logs.

### Q28. Which environment values are especially sensitive?

**A.** At minimum:

- `DATABASE_URL`
- `REDIS_URL`
- `JWT_SECRET`
- `CREDENTIAL_ENCRYPTION_KEY`
- AI provider keys
- Stripe and PayPal credentials
- SMS, WhatsApp, Telegram, and email provider credentials
- GitHub tokens and registry credentials
- TLS/private-key material

### Q29. What is the frontend secret rule?

**A.** Anything sent to a browser is public. Frontend environment variables must never contain private provider credentials, database URLs, signing keys, or privileged service tokens. Private operations must go through the backend.

### Q30. What should a workflow’s permissions look like?

**A.** Use least privilege. A job should receive only the permissions required for its task. Separate read-only CI jobs from image publishing and deployment jobs. Avoid broad write permissions at workflow scope when job-level permissions are sufficient.

### Q31. How should logs be reviewed for secrets?

**A.** Review command output, error serialization, provider exceptions, migration errors, and debug logs. Redact authorization headers, connection strings, tokens, phone numbers when sensitive, and raw webhook payloads where they may contain personal data.

### Q32. What is the environment promotion rule?

**A.** Build once where practical, then promote the same verified artifact through environments. Do not rebuild different code from an unreviewed branch between staging and production. Environment-specific configuration belongs outside the image.

---

## 6. Database and migration Q&A

### Q33. What must be checked before migrations?

**A.** Confirm:

- The target database is the intended environment.
- A backup or recovery point exists where required.
- The migration status is known.
- The application version is compatible with the schema.
- No competing migration process is running.
- The migration command is the one defined by the repository.

### Q34. What if a migration says a table or column already exists?

**A.** Stop. Do not blindly rerun or edit migration history, and never resolve automatically: the deploy workflows and the container entrypoint fail fast on a failed migration by design. Inspect the schema and migration state. The collision means the migration chain and the database disagree.

Only when a human has verified that **every** change in that migration already exists in the database (Prisma's baselining case) may it be recorded as applied:

```bash
npx prisma migrate resolve --applied <migration-name>
```

On a server the runtime image has no npx: run Prisma there as in Q36 step 3, with `--applied` in place of `--rolled-back`.

Record what was verified and why. If any part of the migration is missing, repair the migration or the database instead; marking it applied would leave the schema silently behind.

### Q35. Should migrations run before or after the application starts?

**A.** Follow the environment’s established deployment workflow. The important requirements are serialized execution, readiness of the database, compatibility between application and schema, and clear failure handling. Never hide migration failure behind a successful container start.

### Q36. What is a safe migration rollback?

**A.** Prisma migration rollback is not automatically equivalent to reversing a migration. Use a tested forward-fix or the repository’s documented recovery procedure. If data may be affected, stop promotion and involve the database owner before attempting destructive changes.

A migration that failed inside its own transaction (for example on one of its own checks) kept nothing, so once a forward fix exists it is recorded as rolled back, never applied:

1. The fix is a new migration; when it has to run before the failed one, its name sorts before it. Wait until the image holding the fix is the one starting: the entrypoint retries `migrate deploy` at every start, so an older image only reruns the failed migration. `docker run --rm --entrypoint ls "$(docker inspect -f '{{.Image}}' ag-dashboard-backend)" /app/prisma/migrations` must list the fix.
2. A person confirms the failed migration's tables are as they were and that the fix will now pass, with that migration's read-only preflight where there is one (`scripts/soil-fk-preflight.sql` for the soil migrations). The database runs only in its container, so from `ag-extension-dashboard/`: `docker exec -i ag-dashboard-db sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < ../scripts/soil-fk-preflight.sql`.
3. Record it as rolled back. The runtime image has no npx and its entrypoint migrates first, so from `ag-extension-dashboard/` on the host: `docker compose <the environment's -f files> run --rm --no-deps -e SKIP_MIGRATIONS=true backend ./node_modules/.bin/prisma migrate resolve --rolled-back <migration-name>` (stage: `-f docker-compose.yml -f docker-compose.staging.yml`; production: `-f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.agents.yml`). The same change in the database, through the same `docker exec` as step 2, must report `UPDATE 1`: `UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '<migration-name>' AND finished_at IS NULL AND rolled_back_at IS NULL;`

The next start of the backend, or the next deploy, then applies the fix and the failed migration in name order. Worked example: `20270106100000_reconcile_soil_foreign_keys` on stage, 2026-12-15 (see `docs/STAGE_INTEGRATION_REGISTER.md`).

### Q37. How should database failures appear to users?

**A.** A database outage must not look like valid empty analytics, zero usage, or successful persistence. APIs should return explicit unavailable/error metadata and appropriate HTTP status codes. Frontends should display an unavailable state and avoid fabricating values.

---

## 7. Health checks and smoke gates

### Q38. What is the difference between liveness and readiness?

**A.** Liveness answers whether the process is running. Readiness answers whether the service can safely receive traffic, including required dependencies and initialization. A live process can be unready.

The dashboard exposes:

- `/health` and `/api/health` for fuller dependency health.
- `/health/live` for liveness.
- `/health/ready` for readiness.

### Q39. How should container probes be executed?

**A.** Use Node’s native `fetch` in minimal images rather than assuming `curl` exists:

```bash
node -e "fetch('http://localhost:PORT/health/ready').then(async r => { console.log(r.status); process.exit(r.ok ? 0 : 1) }).catch(() => process.exit(1))"
```

Replace `PORT` with the service’s configured internal port.

### Q40. What should a smoke test verify?

**A.** At minimum:

- The container is running.
- Readiness returns success.
- The frontend asset is served.
- The API responds through the intended proxy path.
- Database and cache dependencies report the expected state.
- Authentication boundaries remain active.
- A representative read-only endpoint works.
- No critical startup error appears in logs.

### Q41. What should happen if a smoke gate fails?

**A.** Stop promotion. Capture the release identifier, service status, recent logs, health response, and deployment step that failed. Do not continue to later deployment stages or report success.

### Q42. Why should smoke tests avoid `curl` assumptions?

**A.** Production and slim build images may not contain external utilities. A probe that works only because a development image has `curl` can produce false confidence. Node is already part of this stack and provides a portable native HTTP client.

---

## 8. Release and deployment questions

### Q43. What is the staging release checklist?

**A.** Before staging:

- Confirm the branch and commit SHA.
- Confirm required checks passed.
- Confirm environment secrets exist without printing them.
- Confirm database migration status.
- Confirm image tag or digest.
- Confirm external network prerequisites.
- Run Compose cleanup and deploy.
- Run readiness and smoke checks.
- Verify representative frontend and API flows.
- Record any expected unavailable integrations.

### Q44. What is the production release checklist?

**A.** In addition to staging checks:

- Obtain the required approval.
- Confirm staging validation used the same artifact or digest.
- Confirm backups/recovery point and rollback plan.
- Confirm monitoring and alert routing.
- Confirm maintenance or communication requirements.
- Confirm migration compatibility and execution ownership.
- Deploy in the documented order.
- Run production smoke checks.
- Monitor error rate, latency, worker queues, database, Redis, and provider failures.

### Q45. What does “deployment succeeded” mean?

**A.** It means the intended artifact was deployed, services reached readiness, migrations completed or were safely reconciled, smoke tests passed, and no critical errors were observed in the defined observation window. A successful SSH command or container start alone is not deployment success.

### Q46. How should a deployment be versioned?

**A.** Record the Git commit SHA, image tag/digest, migration state, environment, workflow run, and operator or automation identity. Avoid mutable-only tags such as `latest` as the sole release identifier.

### Q47. What is the rollback decision rule?

**A.** Roll back or stop traffic when the release causes unavailable core functionality, data corruption risk, authentication failure, severe error-rate increase, failed readiness, or unsafe migration behavior. Prefer the least destructive recovery that restores service while preserving evidence.

### Q48. What should not be done during rollback?

**A.** Do not:

- Force-reset a database without approval.
- Delete volumes to “fix” a migration.
- Push directly to production branches.
- Rewrite Git history.
- Remove containers without preserving logs when incident evidence matters.
- Mark migrations applied to suppress an error without schema verification.

---

## 9. Security and supply-chain playlist

### Q49. What should security CI cover?

**A.** The repository identifies security test and audit commands:

```bash
npm run security:test
npm run security:audit
```

The security workflow should cover secrets, dependency vulnerabilities, authentication boundaries, input validation, webhook verification, upload handling, authorization, and production configuration.

### Q50. What is the rule for third-party dependencies?

**A.** Verify the library is already used before introducing it. Prefer existing dependencies and platform APIs. Review license, maintenance, transitive dependencies, lockfile changes, and whether the package is needed in production or only development.

### Q51. How should webhook deployments be validated?

**A.** Verify signature validation, timestamp/replay controls where supported, tenant/account association, payload shape validation, idempotency, and outbound delivery result handling. A webhook handler must not return or log success when the actual downstream operation failed.

### Q52. What is the upload security checklist?

**A.** Validate size, MIME type, extension, content signature where appropriate, storage destination, authorization, filename handling, and malware/content scanning policy. Never trust client-provided file names or MIME values. Do not expose uploaded files publicly by default.

### Q53. What is the log privacy checklist?

**A.** Do not log passwords, tokens, full payment data, raw provider authorization headers, unnecessary farmer personal data, or unredacted webhook bodies. Use correlation IDs and structured error categories instead.

---

## 10. Failure diagnosis playlist

### Q54. The workflow fails during dependency installation. What do I check?

**A.** Check:

1. Lockfile consistency.
2. Node version and package-manager version.
3. Registry availability and authentication.
4. Workspace/package boundaries.
5. Whether a private package requires a token.
6. Whether the failure is a transient registry issue.

Do not immediately delete lockfiles or caches; preserve the failure context first.

### Q55. The backend builds locally but fails in CI. Why?

**A.** Common causes include different Node versions, missing generated files, environment-dependent imports, case-sensitive filesystem behavior, package-boundary differences, uncommitted files, or CI using a different working directory. Reproduce using the same Node and command from a clean checkout.

### Q56. The frontend builds but the deployed page is blank. What do I check?

**A.** Check:

- Browser console and network errors.
- Base path and asset URLs.
- SPA fallback routing.
- Runtime environment variables.
- API origin/CORS.
- Service worker cache.
- Static asset permissions and proxy rules.
- Whether the deployed artifact matches the expected commit.

### Q57. Containers start but readiness fails. What do I check?

**A.** Inspect service logs, readiness response body, database connectivity, Redis connectivity, migrations, required environment variables, listening ports, DNS/network membership, and dependency health. Do not convert readiness failure into success by weakening the probe.

### Q58. The application returns empty data after deployment. Is that healthy?

**A.** Not necessarily. Distinguish valid empty data from unavailable dependencies, authorization filtering, migration/schema mismatch, failed ingestion, and provider outage. API metadata should make the distinction explicit.

### Q59. A provider is unavailable. What should the application do?

**A.** Use an approved fallback only if it is real, bounded, and clearly labeled. Otherwise return an explicit unavailable state. Never substitute fabricated live-looking values, random telemetry, guessed coordinates, fake citations, or synthetic success messages.

### Q60. A deployment command hangs. What do I do?

**A.** Determine whether it is waiting for input, waiting on a network, blocked by a lock, or running a long build. Use non-interactive flags where safe, inspect process and service logs, and stop only with an approved timeout/recovery procedure. Do not run destructive cleanup as a first response.

### Q61. A workflow reports success but the service is broken. What likely failed?

**A.** The workflow may be checking command exit codes without checking readiness, smoke behavior, migration outcome, proxy routing, or application-level errors. Strengthen the gate so success reflects user-visible service health, not only process completion.

---

## 11. Branch, review, and merge Q&A

### Q62. What files should be included in a pull request?

**A.** Only files directly related to the requested change, tests, documentation, and required configuration. Review `git status`, `git diff`, and generated artifacts. Avoid committing local build output, secrets, logs, temporary reports, and unrelated pre-existing modifications.

### Q63. What should reviewers look for in CI changes?

**A.** Review:

- Trigger scope and branch filters.
- Job dependencies and failure propagation.
- Permissions.
- Secret exposure.
- Environment protection.
- Cache correctness.
- Artifact provenance.
- Migration ordering.
- Smoke-test coverage.
- Rollback behavior.
- Whether skipped jobs can accidentally produce a green workflow.

### Q64. Can a failed optional job be ignored?

**A.** Only if the job is explicitly non-blocking by design, documented, and does not cover a release safety requirement. Security, build, test, migration, readiness, and deployment jobs should generally be blocking.

### Q65. What must happen before merging to the protected branch?

**A.** Required checks must pass, review must be complete, the diff must be understood, and the branch must follow the repository’s stage/master policy. Do not merge around failed required checks.

### Q66. What is a good CI commit message?

**A.** State the intent and safety impact, for example:

- `Harden staging readiness gate before deployment`
- `Use immutable image digest in production rollout`
- `Fail deployment when database migration reconciliation is unsafe`

Avoid vague messages such as `Update workflow`.

---

## 12. Operational scenarios

### Q67. Scenario: tests pass, but Fallow reports new duplication. What do I do?

**A.** Inspect the exact clone group and attribution. If the code is newly duplicated, extract a stable shared abstraction and rerun tests. If Fallow is matching intentionally similar route wrappers, verify behavior and document why the duplication is unavoidable rather than blindly suppressing it.

### Q68. Scenario: Fallow reports inherited complexity in a touched file. Is the release blocked?

**A.** Follow the configured gate. If only new findings block the change and no new complexity is introduced, record the inherited issue and create follow-up work. If the change materially expands the hotspot, refactor or add tests before merging.

### Q69. Scenario: a deployment has a migration conflict. What is the safe response?

**A.** Pause deployment, identify the exact migration and schema state, and verify whether every change in it already exists. Use the manual Prisma resolution (Q34) only when it all does; otherwise repair forward. Record the decision and rerun migration status plus readiness checks.

### Q70. Scenario: Redis is down but the API is running. Can the release be marked successful?

**A.** Only if Redis is explicitly optional for that service and the documented readiness contract says so. If Redis is required for cache, queues, Socket.IO, rate limiting, or background work, readiness should fail or clearly report degraded operation. Do not hide the dependency failure.

### Q71. Scenario: an AI provider fails. Can the UI show a generic agronomic answer?

**A.** No, not unless that answer comes from a clearly bounded and approved source. Show an unavailable/error state or use a real configured fallback provider. Do not fabricate citations, measurements, confidence values, or field-specific prescriptions.

### Q72. Scenario: the frontend displays “sent” after an SMS request. Is the HTTP response enough?

**A.** No. “Sent” should reflect the backend’s actual delivery contract. Distinguish accepted/queued, provider-accepted, delivered, failed, and unknown. The UI must not show success when `{ success: false }` or when the request only entered a queue.

### Q73. Scenario: a report export downloads a file. Does that prove the report is valid?

**A.** No. Validate the report type, tenant scope, data availability, content generation, MIME type, filename, and export status. An empty or unsupported report must not be presented as a completed report.

### Q74. Scenario: a provider credential is absent in staging. What should happen?

**A.** The affected integration should report not configured or unavailable. It must not return mock pricing, fake telemetry, placeholder IDs, guessed geography, or fabricated success. If the feature is intentionally demo-only, label it as such and prevent it from writing production records.

---

### Q75. Should a real administrator see demo farmers in Client Portfolio?

**A.** No. Operational user/farmer lists and farmer CSV exports exclude demo
records, including farmers linked to demo users or officers. A stale browser
demo flag must not substitute sample farmers for a signed-in real account.
Portfolio queries are account-scoped, and the verified profile refreshes the
cached identity. An empty live portfolio stays empty.

Administrators can explicitly open **Inspect demo records (admin only)** in
the user directory. That read-only panel requests `dataset=demo`; ordinary
lists default to `dataset=live`. Non-admin and demo sessions cannot use this
inspection endpoint. Static preview fixtures are separate from stored records.
Regression coverage: `PortfolioDemoIsolation.test.tsx`,
`AdminDemoRecords.test.tsx`, and `adminDemoRecords.test.ts`.

---

### Q76. Scenario: a deploy stops with "Migration rehearsal failed". What happened, and what now?

**A.** Before either deploy replaces the live backend, `scripts/migration-rehearsal.sh` starts a
throwaway database container, `ag-migration-rehearsal-db`, from the live database's own image, with
no network and a named volume of its own (`ag-migration-rehearsal-data`). It copies the live roles
into it (without passwords), restores the pre-deploy dump there, creates the extensions the deploys
create, runs the new backend image's `prisma migrate deploy` on the copy and then the new backend's
start-up schema check (`dist/scripts/checkSchemaReadiness.js`), and removes the container and the
volume before it passes. The live database is only read, and the copy's writes and write-ahead log
stay out of the live database server, but the copy does use the host's memory, CPU and disk while it
runs. It needs free disk space for about 1.5 times the database plus 768 MB where Docker keeps its
volumes, and checks that first. Its processes have a higher out-of-memory score than the live
services, so if memory runs short the kernel prefers to stop them; that is a preference in the
kernel's choice, not a guarantee, and a live service can still be stopped. Watch free memory before
deploying on a busy server. The restore has 60 minutes (it rebuilds every index, the embeddings'
HNSW indexes included, with 512 MB of build memory), the migrations 30 and the start-up check 5;
the deploy step's own time limit (45 minutes on stage) can end it first, which stops the deploy the
same way. One rehearsal runs at a time on a server: a second one waits up to 15 minutes for the
first (a lock, `/run/lock/ag-migration-rehearsal.lock`, readable by every user so that any deploy
user can take it), since the copy's names are fixed. The rehearsal runs the backend image by its ID
and, on a pass, records that ID in the dump directory (`rehearsed-backend-image`). Production then
checks that `ag-extension-dashboard-backend:latest` still points at that image right after the
rehearsal, before anything live changes, again just before the cutover, and before its migrate
step; stage and the manual stage deploy check it before their cutover
(`scripts/rehearsed-backend-image.sh verify`). When another image was tagged meanwhile (a build by
hand, or another deploy), the deploy stops and the tag goes back. These are checks right before each
step, not a pin: compose resolves the tag again when it starts the backend, and a `BACKEND_IMAGE_ID`
pin in `.env` is checked by the rehearsal itself, not again later.

A failure stops the deploy before the database password is aligned and before the backend, frontend
or agent containers are replaced, so the database's data, the running backend, frontend and agents,
and `_prisma_migrations` are as they were: there is nothing to roll back and nothing to resolve.
(Earlier infrastructure steps may already have restarted the database or Redis to apply their own
changed settings, as on any deploy.) The deploy builds its images before the rehearsal, which
retags `ag-extension-dashboard-backend:latest`; so whenever a deploy stops before its cutover
starts (at the build, the dump, the rehearsal or a step between it and the cutover, on a failure or
a signal), the deploy step
and the rehearsal put that tag back on the image that was running: a later `docker compose up` then
starts the backend that was running, not an image that was never rehearsed (whose start-up would
migrate the live database). A signal takes effect once the command running then has finished (each
of the rehearsal's has a time limit); only a `kill -9` skips this. If the deploy or the rehearsal
warns that the tag could not be moved, or that no backend was running, do not run
`docker compose up` for the backend until a deploy passes. What the message says:

- *the new migrations failed on a copy*: Prisma's error code and the migration are printed. The
  database's own error text can quote data and the deploy logs are public, so it is not printed: it
  is kept on the server in the dump directory as `migration-rehearsal_<label>.log`
  (`~/backups/pre-deploy` on production, `~/backups/stage-pre-deploy` on stage) until the last dump
  of that label is rotated away. Fix it with a forward migration through stage, and deploy again.
- *the new backend would refuse to start*: the check's own reason (missing tables, or the missing
  similarity routine) is printed above the message; any other output of the check stays off the
  log, in the same `migration-rehearsal_<label>.log`.
- *the rehearsal's copy could not be removed, or Docker could not confirm that it is gone*: the
  migrations and the check passed, but the copy (which holds the farmers' data, and disk space the
  live migrations may need) may still be there. Check with `docker ps -a` and `docker volume ls`,
  remove what is left with the commands in the message, and deploy again. (The same words at the
  start of a rehearsal are about a copy an earlier one left.)
- *another migration rehearsal on this server held the lock*: another deploy, or a rehearsal run by
  hand, was still rehearsing after 15 minutes. Let it finish, then deploy again.
- *its lock file ... could not be created or opened*: the script makes the file itself, readable by
  everyone, whenever it can; this means `/run/lock` is missing (it is emptied at every boot, and
  needs this again after one), or the file there is not readable by the deploy user. Run
  `sudo mkdir -p /run/lock && sudo install -m 644 /dev/null /run/lock/ag-migration-rehearsal.lock`
  and deploy again.
- *not at the image the migration rehearsal passed*, or *no passed migration rehearsal is recorded*:
  another image was tagged after the rehearsal (a build by hand, or another deploy), or the record
  is missing, so the deploy stopped. Before the cutover, the deploy's trap puts the tag back on the
  running image (when no backend was running, it warns instead). In production's migrate step, the
  check points the tag back at the rehearsed image, which the backend already runs by then (unless
  the record is missing, when it changes nothing), and the seed, the SSL check and the health gate
  did not run. If production's check just before the cutover failed, its agents are already
  stopped. Find out what tagged the other image, then deploy again.
- *the dump could not be restored*: only the line of the dump where psql stopped is printed.
- *it ran past its limit*, or *it was killed*: the step took longer than its limit, or the server
  ran short of memory; check the server's load and free memory before deploying again.
- *a BACKEND_IMAGE_ID line in .env pins another image*: a failed cutover pins the previous image
  (deploy-all.yml), and a restore with `scripts/restore-dump.sh` may have pinned one by hand; every
  later deploy would start that image while reporting success. Remove the line from
  `ag-extension-dashboard/.env` on the server and deploy again. Setting it to the new image does not
  help: the next deploy builds a newer one.

If a rehearsal was interrupted, its copy may be left behind; the next rehearsal removes it before it
measures the disk, or remove it with
`docker rm -fv ag-migration-rehearsal-db; docker volume rm ag-migration-rehearsal-data`. The rehearsal exists because production's
schema drifted from stage's (migrations recorded as applied without running; see
`docs/STAGE_INTEGRATION_REGISTER.md`, 2026-12-15 and 2026-12-16), so a migration that passed on stage
failed on production. Regression coverage: `scripts/migration-rehearsal.test.cjs` and
`checkSchemaReadiness.test.ts`.

### Q77. Scenario: Live checks' retrieval evaluation says "Only 29/30 seed articles are embedded", or the stage smoke's "embedding: app path" timed out. Is the embeddings provider down?

**A.** Usually not: compare the smoke's direct line, "embedding: <provider> (selected)", which calls
the provider without the router. Until 2026-12-19 the router checked a provider's health before an
embedding whenever its last result had expired (kept 120 s when healthy, 45 s when not). For most
providers that probe is a chat request; from a fresh process it could take longer than
`getEmbedding`'s 3.5 s budget, so the first embedding timed out, and after 4 s the probe gave up and
marked the provider unhealthy, so every embedding was refused for 45 s (no other configured provider
embeds). The seeder's retries failed at once, because they joined the call that had already timed
out, and chunking had no retry at all. Now embeddings skip the probe and go by their own failures (an
embedding that fails keeps embeddings, not chat, off that provider for 45 s, 2 minutes after a rate
limit, 15 minutes after a rejected key or exhausted quota), each caller waits its own 3.5 s for the
one provider call of its text, whose answer is cached even after the first caller gave up, and
seeding and chunking try a timed-out text up to three times. A provider that hangs is taken off
embeddings when its own call times out: 15 s for AIHubMix, up to two minutes for the OpenAI or Azure
clients (60 s and one retry). If it still happens, either one text took the provider over about
10 s (all three tries wait for the same call, which may log no error at all), or one embedding
failed with an error, which takes embeddings off that provider as above, so the next articles fail
at once with "All AI providers failed" (those are not retried): the evaluation's log shows that
first error. Regression coverage: `aiProviderFailureScope.test.ts`,
`embeddingCache.cost.test.ts`, `ragV2.test.ts` and `seedEmbeddingSlowProvider.test.ts` (the
seeder's retries and the cache together).

---

## 13. Release evidence template

Copy this template into a release record or deployment issue:

```text
Release:
Environment:
Workflow run:
Commit SHA:
Image tag/digest:
Operator/automation:

Preflight:
- [ ] Required checks passed
- [ ] Security checks passed
- [ ] Secrets/configuration verified without exposure
- [ ] Migration status reviewed
- [ ] Backup/recovery point confirmed
- [ ] External network prerequisites confirmed

Deployment:
- [ ] Old Compose services removed safely
- [ ] Intended artifact started
- [ ] Migrations completed or safely reconciled
- [ ] Readiness passed
- [ ] Smoke probes passed
- [ ] Representative UI/API flow verified

Observation:
- Error rate:
- Latency:
- Database:
- Redis:
- Workers/queues:
- External providers:
- Alerts:

Outcome: success / failed / rolled back
Notes:
Follow-up owner:
```

---

## 14. Final operator checklist

Before declaring a release complete, answer “yes” to all applicable questions:

1. Did the workflow build the intended commit?
2. Did typechecks, lint, and tests pass?
3. Did security checks pass?
4. Did Fallow introduce no unreviewed regression?
5. Were secrets protected?
6. Were migrations verified?
7. Did services reach readiness?
8. Did smoke tests exercise the real proxy and API paths?
9. Were unavailable integrations reported honestly?
10. Were logs reviewed for critical errors and sensitive data?
11. Is the artifact and release evidence recorded?
12. Is rollback understood and still possible?

A release is not complete because a pipeline is green. It is complete when the verified artifact is running, observable, recoverable, and truthful about its operational state.
