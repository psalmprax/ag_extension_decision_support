# Remediation register — 2026-12-14

Baseline stage 79c72643, identical tracked tree to master 59571cbf. This register distinguishes code changes proposed in this PR from verified deployment or scientific evidence. No gate may be declared closed solely because a document or test stub exists.

| ID | Status at this PR | Remaining acceptance evidence |
|---|---|---|
| AG-001 | External blocker | Operator reconciles repository and production MONITORING_TOKEN without exposing it; deploy and authenticated HTTP 200. |
| AG-002 | Partial | Missing token/unexpected HTTP status now fails explicitly; intentional exit 1 on detected outage is not an issue API failure. Verify issue lifecycle and notification with controlled drill. |
| AG-003 | Open | Versioned claim registry with expert, provenance, scope, validity and contradiction records. |
| AG-004 | Safety gate retained | Bind every extracted claim to approved evidence; never infer approval from citation score. |
| AG-005 | Open | Multilingual adversarial corpus, structured extraction, abstention and independent agronomist validation. |
| AG-006 | Partial: private structured provenance and scoped review access candidate | Retention, remaining access audit and independent privacy acceptance remain open. |
| AG-007 | Partial: automatic and officer-edit outbox, administrative recovery API, keyed manual review candidate | Standalone knowledge durability, recovery frontend, complete integration and operational acceptance remain open. |
| AG-008 | Proposed code fix | No production pool denies source use; test in CI and outage simulation. |
| AG-009 | External blocker | Farm/region/time-separated labelled diagnosis dataset, independent expert adjudication and calibrated abstention. |
| AG-010 | External blocker | Preregistered consented controlled trial and independent evaluation. |
| AG-011 | Partial: current database role/tenant/farmer predicates on review paths | Validate PostgreSQL cross-tenant negatives and extend protection across sensitive routes, jobs, exports and uploads. |
| AG-012 | Partial: scan/integrity gates, isolated staging, current scope and safer retry implemented (default off) | Verify current CI including PostgreSQL scope/CAS tests; real cloud/scanner integration; private bucket/CDN and lifecycle; historical objects/URLs; orphan reconciliation; quota/resource limits and controlled rollout. |
| AG-013 | Open | Case-specific outcome identity, field/crop/time match, independent verifier and closure versus efficacy metrics. |
| AG-014 | External model gate | Legally usable training data, offline model release and low-end device benchmarks. |
| AG-015 | External validation | Native agronomist language checks and consented field recordings. |
| AG-016 | Proposed code fix | Canonical payload/query hash; changed-payload replay conflicts; run regression and integration tests. |
| AG-017 | Partial: PostgreSQL keyed manual review identity, replay and deletion tombstone candidate | Validate exact-head CI, populated migration, account-erasure/retention and commit-loss behavior; stable client keys, keyless submissions, real Redis concurrency, legacy rollout and remaining critical routes remain open. |
| AG-018 | Operator gate | Load and failure testing, managed DB and independent replicas when justified. |
| AG-019 | Operator gate | Confirm encrypted remote copies, test restore, record RPO/RTO. |
| AG-020 | External data | Contract licensed local market feeds and validate freshness, coverage and units. |
| AG-021 | External data | Country/crop/product/formulation-specific regulator records, human validation and expiry checks. |
| AG-022 | Open | Tenant onboarding, approval, role separation and lifecycle. |
| AG-023 | Business gate | Confirm prices, provider spend, unit economics and billing sandbox/production checks. |
| AG-024 | External validation | Screen reader and low-literacy field usability tests. |
| AG-025 | Open | Replace legacy verified_sources terminology with explicit retrieved/claim-supported status across contracts and UI. |
| AG-026 | Research gate | Calibrate observation heuristics against prospective measurements; compare against baseline. |
| AG-027 | Research gate | Causal identification assumptions, independent comparisons and uncertainty estimates. |
| AG-028 | Research gate | Reviewed outcome-derived updates, frozen holdouts, no unvalidated self-learning. |
| AG-029 | Open | Provenance, rights and data-quality contracts before scaling ingestion; use current infrastructure first. |
| AG-030 | Research gate | Controlled, pre-registered experiments only after previous safety/evidence gates. |
| AG-031 | Partial | Update stale design and implementation status; consolidate capability registry and check links. |

## Release sequence
R1 operational monitoring, backup and tenancy; R2 claim registry and rights; R3 safety and review durability; R4 field model and data; R5 verified outcomes; R6 learning; R7 discovery. Do not enable automatic high-impact prescriptions before the independent claim and regulatory gates pass. No production credentials, deployment or farmer data were changed by this PR.

## Test and release gates
Run existing CI plus new regression cases; inspect failures and fix before merge. Require staging deployment and operational checks before release. Human data rights and field evidence cannot be substituted with synthetic data or CI. 

## AG-R1 continuation

Production scan rejection and atomic Redis reservation are intentionally conservative. Existing pending/skipped objects are not automatically deleted. Verify scanner health and use a coordinated deployment (old HTTP replay writers must be drained); verify with a real Redis instance. HTTP middleware is a retry convenience, not exactly-once transactional execution; a process crash after a domain commit, a lease expiry during an active handler, Redis eviction/loss or a non-JSON response still needs route-specific durable idempotency. The existing PostgreSQL mutation hash format is unchanged to avoid invalidating old successful requests; operation and entity type are checked separately. Review persistence still lacks a durable retry/outbox, and field validation remains open. No stage promotion until CI and these remaining gates are addressed.

## Detailed tracking

The [implementation TODO checklist](REMEDIATION_TODO.md) maps all 31 findings to concrete work, acceptance evidence and dependencies. The [progress and evidence log](REMEDIATION_PROGRESS.md) records implemented subtasks, exact revision validation and remaining blockers. Update all three together after each remediation batch. The checklist is authoritative for full acceptance; an implemented subtask is not a closed finding.

### CI regression hold — 2026-12-14

AG-012 frontend recovery error triggered the modern-web-guidance js/error-cause rule on 6471fc69. Repair at the API/UI boundary deliberately removes the raw transport error (potential request details), preserving only the staging key and safe recovery message. Regression test added. Current-head CI required before further quota/object-reconciliation implementation. No scanner rule, CI check or security gate disabled.

### AG-012 logical quota candidate (validation pending)

Shared per-owner transaction lock and fresh quota check for standard upload record insertion and direct reservation are prepared. Real PostgreSQL boundary tests and strict cleanup regression added. Do not mark accepted until candidate CI passes; logical quota does not bound temporary physical bytes or exempt imports. Durable orphan reconciliation and production resource budgets remain required. See the [progress log](REMEDIATION_PROGRESS.md).

### AG-012 farmer upload erasure candidate (not yet accepted)

- [ ] Verify durable deletion_pending/acknowledged purge and quota retention on failed removal; verify staged-key deferral and retry, active-farmer lock, migration and HTTP 202 response with current CI and real provider tests. Account-cascade-independent orphan ledger, historical inventory, secondary readers, full erasure/retention evidence, queue monitoring and physical storage budgets remain outstanding. See the [progress log](REMEDIATION_PROGRESS.md).

### AG-012 independent deletion ledger candidate

- [ ] Verify hard-deletion/cascade capture, transaction rollback, reference checks, claim fencing, recent-key deferral, retry and strict purge with current CI and real storage. Account anonymisation retention, pre-record orphan inventory, physical capacity, key non-reuse and provider-wide erasure remain open. See [progress evidence](REMEDIATION_PROGRESS.md).

The independent deletion-ledger candidate now rejects duplicate capture identities rather than silently dropping deletion intents. The preceding quota/erasure backend suites passed on 78812183; ledger-specific tests remain pending. See the [progress log](REMEDIATION_PROGRESS.md).

### AG-012 database key non-reuse candidate

The candidate migration adds a permanent registry of opaque upload keys, including final and staging keys and pending deletion-job keys. The database rejects reuse across records or key roles; existing collisions abort the migration rather than being silently accepted. Only pending staged activation may change the storage key, and the original staging identity remains reserved. This is database identity protection, not storage-level immutability or pre-write allocation. Candidate CI pending.

### AG-012 conditional media creation candidate

New standard upload and staged-promotion final objects now request create-only storage writes: cloud If-None-Match: * with a 60-second abort deadline, or exclusive local file creation. A refusal does not fall back to an unconditional write or delete an existing object. Existing mutable report/archive paths keep their prior behavior. Provider support must be independently tested; durable pre-write intents remain required.

### AG-006/007 continuation

Automatic stored advisory answers now have a candidate atomic message/outbox transaction, independent source-message identity, staff-only provenance, worker retries and dead-letter tracking. Current review access is tenant-scoped and rechecked for decisions and promotion. Current-head CI required; standalone knowledge/manual/officer-edit paths, retention and operational recovery remain open. Report records are tenant-linked, not authoritatively farmer-linked: validate report ownership and tenant, do not claim a case-specific relationship. AG-R1 remains active.

COST-01/03 candidate (2026-12-15): correct uncached and successful-coalescing accounting and report unavailable Redis explicitly; validation pending. AG-023 actual spend and unit economics remain open.

COST-02/03 candidate (2026-12-15): finite embedding components, successful reuse counters, exact source revision set and guarded shared-cache hit; validation pending. Cross-replica embedding reuse, cache lifecycle and actual cost evidence remain open.

COST-03 candidate (2026-12-15): single guarded SQL cache admission with real PostgreSQL regression coverage and missing-source refusal; validation pending. Cache contention, retention and measured spend remain open.

COST-03 candidate (2026-12-15): bounded process-local database admission and opportunistic expiry cleanup; validation pending. Independent retention, distributed limits and measured cost remain open.

COST-03 candidate (2026-12-15): independently scheduled PostgreSQL retention with bounded batches, transaction lock, cancellation budget and shutdown; validation pending. Global cadence and backlog measurement remain open.

COST-03 candidate (2026-12-15): migration-owned global retention cadence and two-session regression; exact-head validation pending. Backlog and actual cost evidence remain open.

COST-03 candidate (2026-12-15): content-free backlog age visibility, rollback regression and schema readiness; pending validation.

COST-03 candidate: bounded optional PostgreSQL checkout and statement execution; fresh validation pending.

COST-03 candidate: bounded same-key coalescing and cross-session contention retry; fresh validation pending.

COST-03 candidate: opt-in best-effort scoped cross-replica generation coordination; exact-head and real Redis validation pending.

COST-03 candidate: bounded follower takeover, token-checked renewal and real Redis two-connection regression; hosted validation pending.

COST-03 candidate: durable per-entry monotonic publication ordering; strict lease fencing is not claimed; exact-head validation pending.

2026-12-15: COST workstream deferred by user direction, see [cost register](COST_REMEDIATION_REGISTER.md). AG-011/022 resumed: organisation configuration scope candidate; tests pending and broader route/onboarding audit remains open.

AG-011/022 candidate: remove geography-derived automatic tenant and manager assignment; explicit membership approval, atomic provisioning and directory scope remain open.

AG-011 candidate: current-actor database-scoped directory reads; write and membership lifecycle remain open.

2026-12-15 validation correction: previous head backend lint failed; lease refactor candidate prepared. No lint suppression or cost workstream expansion.

AG-011 candidate: transactional PUT/DELETE tenant scope and manager-link restrictions; exact-head and concurrent PostgreSQL validation pending.

2026-12-15: f6233b85 backend test failure (two outdated directory assertions) addressed in candidate; atomic creator tenant insert implemented; validation pending.

AG-022 candidate: platform-admin explicit officer onboarding with transactional membership, governance event and session invalidation; acceptance pending.

2026-12-15: baad6366 TS2345 mock fixture inference correction prepared; no security policy change or lint suppression.

AG-022 candidate: chained audit and PostgreSQL transactional approval regression coverage, explicit migration-replay wiring; unexecuted at commit creation.

- 2026-12-15 user-requested handover: [IMPLEMENTATION_HANDOVER.md](IMPLEMENTATION_HANDOVER.md) consolidates all 31 original requirements, implemented subtasks, remaining work, acceptance and external dependencies; COST remains deferred. f050ff22 CI failed 39 tests in three suites. Corrected locked-user test fixtures, atomic DELETE rollback expectation, legacy create tenant assertion, and route inventory. Includes 400ea624 prepared audit candidate. Publish to existing PR and recheck exact head; no stage merge or continuation branch until required gates satisfied. Planned sole continuation branch codex/ag-remediation-continuation from actual merged stage SHA.

- 2026-12-15 exact-head 55faef61: migration replay/schema parity and SQL check completed (834 statements: 807 prepared, 27 dynamic shapes skipped); [migrated DB regression step](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220767/job/152271985016) passed 85 tests in five suites, including organisation configuration, membership approval hash-chain/rollback/concurrency and shared cache. Directory suite failed to load because migration job had not generated @/shared-api/countries. [Quality Gates](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220764/job/152271880531) stopped on unused _hash binding in the new concurrent approval test. Correction adds shared:sync before the explicit migrated database regression step and uses the hash to assert exactly one post-commit revocation publication. No suppressed checks, no test removal, no new feature scope. Fresh exact-head CI still required; no stage merge or continuation branch created. Operator backup/restore, soil preflight and independent review remain separate gates.
