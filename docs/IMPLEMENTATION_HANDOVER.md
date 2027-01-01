# AG-Extension — Implementation handover and remaining TODOs

> Historical snapshot and acceptance criteria. For active scheduling after PR #286 merged, use [CURRENT_REMEDIATION_TODO.md](CURRENT_REMEDIATION_TODO.md). Original acceptance gates remain in force.


Snapshot: 2026-12-15. Target: stage. PR [#286](https://github.com/psalmprax/ag_extension_decision_support/pull/286). Published head at inspection: `f050ff221966693afe5b4bbc88fd4dfee91e167c` (183 commits, 256 changed files). Stage base: `79c726435dbc026d554c8f77a09abb7b25986e47`. Prepared audit/test candidate: `400ea6240a94bee97f72225019814596f6915c8a`. This handover commit incorporates that candidate and targeted regression fixture/inventory repairs. Exact-head tests required after publication.

## Acceptance and merge disposition

All 31 original requirements remain formally open (0/31 accepted); the count is not a percentage of engineering effort. R1 active; R2–R7 gated. AG-007/006 remains cross-cutting. COST-01–07 deferred, not closed. Detailed acceptance criteria in [REMEDIATION_TODO.md](REMEDIATION_TODO.md), [register](REMEDIATION_REGISTER.md), [evidence log](REMEDIATION_PROGRESS.md), [cost register](COST_REMEDIATION_REGISTER.md) and [stage integration register](STAGE_INTEGRATION_REGISTER.md). Implemented statements below are source/ledger evidence, not proof of deployment or final acceptance.

## Validation snapshot

- Last all-four green checkpoint: 5db6224a (prior to generation and tenant changes).
- f050ff22: [backend CI](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49464151788/job/152268431513) 3,134 passed, 39 failed, 48 skipped; [Quality Gates](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49464151746/job/152268322425) 2,983 passed, 39 failed, 199 skipped. Both failures affect users.planAndSessionTransaction.test.ts, users.test.ts and routeInventory.test.ts. Backend/quality reached tests; compiler repair verified by execution reaching tests. Migration replay and RAG integrity passed, security and web guidance passed; frontend CI still running at inspection.
- Repair in this handover: locked actor/target fixtures for plan/session transaction and mapper suites; DELETE rollback expectation now matches atomic behavior; legacy insert asserts tenant on both insert variants; route inventory includes membership approval. No production authorization weakening or skipped tests. Fresh validation pending.
- No merge until all exact-head checks pass, actual PostgreSQL tests/migrations pass, independent review, operator-confirmed pre-merge backup/restore and guarded soil preflight. Existing PR explicitly requires these gates. GitHub mergeable is not approval. No stage deployment or backup asserted.

## All original requirements: implemented versus remaining

### AG-001 — Production monitoring authentication

- **Implemented / evidence:** No production credential reconciliation or authenticated smoke evidenced.
- **Remaining work (original scope, minus verified subtasks above):** Inspect issue #264 and approved deployment secret injection; reconcile token without logging it; verify minimum length and Compose escaping; execute authenticated smoke check.
- **Acceptance:** Authenticated 200 on production failure-summary endpoint; secret never appears in logs or repo; scheduled check succeeds.
- **Dependencies:** Operator: production credentials.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-002 — Monitoring incident lifecycle

- **Implemented / evidence:** Fail-explicit monitoring scripts and regression coverage; controlled incident lifecycle not proven.
- **Remaining work (original scope, minus verified subtasks above):** Keep explicit failures for unavailable summaries; validate issue creation, deduplication, recovery close and notification; distinguish intentional failure from API failure.
- **Acceptance:** Controlled 403/404/timeout/200 and outage/recovery drill with recorded issue/run links.
- **Dependencies:** Code + operator.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-011 — Tenant isolation

- **Implemented / evidence:** Organisation config, directory, registration, transactional PUT/DELETE and manager links, creator-bound account insert, review and upload scope checks; all-route/jobs/export tenant audit and PostgreSQL mutation tests remain. Current farmer governance admin bypass still needs review.
- **Remaining work (original scope, minus verified subtasks above):** Inventory routes and background jobs; specify platform vs tenant admin; migrate role grants with least privilege; enforce tenant scoping, add DB defense in depth and revocation tests.
- **Acceptance:** Cross-tenant negative tests for all sensitive reads/writes, exports, jobs and uploads; migration/rollback verified.
- **Dependencies:** Code + deployment.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-012 — Upload safety

- **Implemented / evidence:** Scan/integrity gates, isolated staging and final object names, compare-and-set creation and pre-write intents, logical quotas, deletion ledger, key retirement, safe browser retries; production opt-in. Physical quota, historical objects/URLs, provider/scanner and orphan reconciliation open.
- **Remaining work (original scope, minus verified subtasks above):** Implemented production new-upload rejection, read/attachment scan and file digest gates, strict deletion reporting, isolated staging/final keys, bounded fresh object read, clean scan, CAS promotion, replay and expired pending cleanup; production remains opt-in. Current account/tenant/farmer scope is now rechecked at issuance, confirmation, replay and activation; bounded cloud read deadline and safer client retries added. Remaining: verify PostgreSQL integration CI, actual cloud/scanner tests, inventory historical objects and outstanding URLs, verify private bucket/CDN and lifecycle, audit other readers, reconcile orphan final objects/legacy pending rows, implement transactional quota/resource limits before activation.
- **Acceptance:** Clean/infected/unavailable/oversized cases; no unscanned object accessible through API, direct storage or attachments; scanner health drill.
- **Dependencies:** Code + operator.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-016 — Request identity

- **Implemented / evidence:** Canonical payload/query/actor scope, request identity, stable browser journal and revision binding; legacy rollout and full route coverage open.
- **Remaining work (original scope, minus verified subtasks above):** Bind HTTP keys to canonical body/query, principal, method/path; validate input limits; verify authorization scope and rollout compatibility.
- **Acceptance:** Identical retries replay; changed payload/query/identity conflicts or is isolated; legacy records handled without duplicate writes.
- **Dependencies:** Code + integration.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-017 — Durable replay

- **Implemented / evidence:** Redis lease/replay, PostgreSQL critical write receipts, settlement tombstones, client journals, session locking; retention, remaining routes, cross-device, restart/commit-loss and real failover coverage open.
- **Remaining work (original scope, minus verified subtasks above):** Use atomic owner-scoped Redis leases; eliminate production local fallback; migrate critical domain writes into PostgreSQL idempotent transactions; reconcile ambiguous outcomes; define retention and external-provider idempotency.
- **Acceptance:** Real Redis contention/failure; Postgres concurrent/restart/commit-loss tests; expiry, eviction, stale writer, disconnected client, non-JSON and retry tests; exactly-once claims scoped to atomic DB operations.
- **Dependencies:** Code + integration.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-018 — Operational resilience

- **Implemented / evidence:** Bounded dependency calls, admission control, retention, recovery and deploy guards; load, backlog and actual failover measurements pending.
- **Remaining work (original scope, minus verified subtasks above):** Measure load/latency/queue backlog and resource budgets; run dependency failure drills; design replica and DB failover when measured load justifies it.
- **Acceptance:** Recorded p95/p99, error rates, recovery times and capacity; no unverified HA claim.
- **Dependencies:** Operator + infrastructure.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-019 — Disaster recovery

- **Implemented / evidence:** Pre-deploy private backup guard and restore procedure work; no operator-confirmed actual backup/restore or RPO/RTO.
- **Remaining work (original scope, minus verified subtasks above):** Verify encrypted off-site backup, access policy, retention and restore procedure; run isolated restoration and compare data/attachments.
- **Acceptance:** Timestamped restoration evidence, integrity checks and measured RPO/RTO accepted by operator.
- **Dependencies:** Operator: backup access.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-022 — Organisation onboarding

- **Implemented / evidence:** Public signup remains unassigned; creator-bound provisioning, explicit verified-officer system-admin approval with transaction, membership and session revocation. Prepared hash-chain audit and PostgreSQL tests; revocation, transfers, membership consistency, historical reconciliation and administrative UI remain.
- **Remaining work (original scope, minus verified subtasks above):** Build tenant approval, role provisioning, grants, revocation, export/deletion and lifecycle workflows; prevent privilege escalation.
- **Acceptance:** End-to-end tenancy onboarding/offboarding and authorization tests; audit trail.
- **Dependencies:** Code + operator.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-023 — Commercial readiness

- **Implemented / evidence:** Cost controls partially implemented; COST-01–07 explicitly deferred (separate register); actual costs/billing/legal acceptance pending.
- **Remaining work (original scope, minus verified subtasks above):** Measure provider and infrastructure cost per interaction/tenant; test billing in sandbox, refunds and reconciliation; confirm pricing and legal business terms.
- **Acceptance:** Actual cost data and agreed pricing; verified billing and operational support controls.
- **Dependencies:** Business + operator.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-031 — Documentation consistency

- **Implemented / evidence:** Remediation register, TODO, evidence log, cost register and stage integration register; stale docs/coverage and final revision validation open.
- **Remaining work (original scope, minus verified subtasks above):** Maintain this register and checklist; reconcile stale README/design/deployment/feature status; add capability and link checks.
- **Acceptance:** Current revision, status, test/run links, risks and next gate recorded; no unverified feature claims.
- **Dependencies:** Code + documentation.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-003 — Scientific claim catalogue

- **Implemented / evidence:** Foundry source/decision-case foundation is present; full versioned independently reviewed claim catalogue not accepted.
- **Remaining work (original scope, minus verified subtasks above):** Implement versioned claim/evidence records with source IDs, licensing, independent publisher, direct support/contradiction, crop, country, scope, validity and reviewer identity; enforce review/revocation.
- **Acceptance:** Migration, permissions, revision/revocation tests; genuine independently reviewed sources and contradiction examples.
- **Dependencies:** Code + agronomists.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-004 — Live claim binding

- **Implemented / evidence:** Existing evidence/safety gates and decision-case policy; complete proposition-to-version binding not accepted.
- **Remaining work (original scope, minus verified subtasks above):** Extract each actionable proposition; bind to exact evidence versions; abstain for unknown scope, contradictory, expired or unreviewed claims; preserve high-impact gate.
- **Acceptance:** No high-impact claim reaches farmer unless each required claim passes policy and evidence; adversarial negative tests.
- **Dependencies:** Code + verified catalogue.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-008 — Source rights enforcement

- **Implemented / evidence:** Production registry fail-closed, source fingerprint and rights revalidation, selective foundry rights controls; all-path revocation coverage open.
- **Remaining work (original scope, minus verified subtasks above):** Require registry availability in production; verify revocation, expiry, version, permitted use and scale across every ingestion/retrieval/export path.
- **Acceptance:** Outage and revoke tests; reviewed product-level permissions; audit logs and no stale permission bypass.
- **Dependencies:** Code + licensing.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-021 — Regulatory registry

- **Implemented / evidence:** No independently verified comprehensive regulatory registry.
- **Remaining work (original scope, minus verified subtasks above):** Model country/crop/formulation/product, permitted application, effective dates, source and verifier; use official records; deny unknown/expired treatment authorization.
- **Acceptance:** Independently verified country entries; expiry/revocation/mismatch tests; no invented approvals.
- **Dependencies:** Code + authorities.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-025 — Evidence vocabulary

- **Implemented / evidence:** Evidence/decision policy foundations; full terminology migration not accepted.
- **Remaining work (original scope, minus verified subtasks above):** Replace legacy verified_sources terminology with explicit retrieved/context-only/claim-supported status; migrate API, cache, UI, reports and translations compatibly.
- **Acceptance:** No retrieval score or source count presented as proof; contract and UI tests; compatibility documented.
- **Dependencies:** Code.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-029 — Data foundry

- **Implemented / evidence:** Selective foundry ingestion/source policies, provenance schema, governed evaluation manifests/execution, artifact retrieval/training candidate evidence; full lineage, rights, quality and real data acceptance pending.
- **Remaining work (original scope, minus verified subtasks above):** Define raw, validated and decision-grade data layers with provenance, licensing, quality contracts, freshness, quarantine and lineage; reuse existing storage/queues.
- **Acceptance:** Reproducible ingest and transformations, reject invalid/unauthorized input, source-to-decision lineage and replay tests.
- **Dependencies:** Code + licensed sources.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-005 — Multilingual decision safety

- **Implemented / evidence:** Conservative decision gates and review-bound cache exclusions; independent multilingual accuracy not established.
- **Remaining work (original scope, minus verified subtasks above):** Structured extraction plus deterministic rules and conservative abstention; expand multilingual/adversarial tests; evaluate false negatives and false positives by language.
- **Acceptance:** Predeclared safety thresholds evaluated by independent agronomists; unsupported or uncertain prescriptions withheld.
- **Dependencies:** Code + independent language experts.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-006 — Staff-only candidate provenance

- **Implemented / evidence:** Private withheld candidate provenance, scoped review access and cache containment; retention/erasure and complete access inventory open.
- **Remaining work (original scope, minus verified subtasks above):** Store withheld candidate and delivered response separately; add stable turn/case identity, model/evidence versions, decision rationale, restricted access and retention/deletion policy.
- **Acceptance:** No candidate in farmer-facing API/chat/notification or unrelated tenant; authorized review and erasure tests.
- **Dependencies:** Code + privacy review.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-007 — Review durability (P0 cross-cutting; address during R1)

- **Implemented / evidence:** Transactional advisory delivery/review, automatic and officer-edit outbox, recovery endpoints, keyed review and ambiguous-commit reconciliation; standalone completeness/recovery UI and drills remain.
- **Remaining work (original scope, minus verified subtasks above):** Persist message and review intent atomically or durably record outbox; idempotent worker, backoff, dead-letter, reconciliation, queue health and escalation.
- **Acceptance:** Crash, stalled insert, duplicate worker, retry, transaction rollback and restart tests; truthful queued/pending/failed status.
- **Dependencies:** Code + Postgres integration.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-009 — Diagnosis validation

- **Implemented / evidence:** Governed dataset/evaluation manifests and execution foundations; no independently accepted local diagnosis accuracy.
- **Remaining work (original scope, minus verified subtasks above):** Collect consented independently labelled local images; separate farms/regions/time between train/test; calibrate abstention and evaluate confounders.
- **Acceptance:** Frozen test results by crop, location, condition, device and uncertainty; independent expert sign-off.
- **Dependencies:** Field evidence.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-014 — Offline model

- **Implemented / evidence:** Model manifest/evaluation and training candidate foundations; signed offline package/device testing and real accuracy not accepted.
- **Remaining work (original scope, minus verified subtasks above):** Package signed/versioned model with supported crop labels, calibrated abstention and safe fallback; benchmark low-end devices, memory, latency and offline behavior.
- **Acceptance:** Real installed model, accuracy/calibration and device benchmarks; rollback/version checks.
- **Dependencies:** Model + field data.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-015 — Language/voice validation

- **Implemented / evidence:** Locale key coverage and voice training tests; 14 recovery keys need native review; field recordings/validation outstanding.
- **Remaining work (original scope, minus verified subtasks above):** Review translations with native agronomists; collect consented transcripts; measure speech errors and agricultural intent accuracy; test fallback.
- **Acceptance:** Per-language frozen evaluation and expert acceptance; no unsupported language accuracy claim.
- **Dependencies:** Native speakers + field data.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-020 — Market data coverage

- **Implemented / evidence:** External API retrieval guards and quota controls; licensed local market data coverage not accepted.
- **Remaining work (original scope, minus verified subtasks above):** Obtain licensed country-level feeds; normalize units/currency/grade/time/market; validate coverage, staleness and gaps.
- **Acceptance:** Provenance and freshness tests; independently reconciled market sample; explicit unsupported locations.
- **Dependencies:** Licensed feeds.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-024 — Accessibility and usability

- **Implemented / evidence:** No accepted low-literacy or assistive technology field validation.
- **Remaining work (original scope, minus verified subtasks above):** Screen-reader, keyboard, contrast, low-literacy, offline and low-end device tests; conduct representative user sessions.
- **Acceptance:** Documented remediation of accessibility defects and independent field usability results.
- **Dependencies:** Code + users.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-010 — Field-impact evaluation

- **Implemented / evidence:** No accepted controlled field trial.
- **Remaining work (original scope, minus verified subtasks above):** Preregister controlled pilot, comparison group, outcomes, analysis and consent; collect independent observations and attrition information.
- **Acceptance:** Independent evaluation with uncertainty, missingness and limitations; no synthetic efficacy claims.
- **Dependencies:** Field pilot + independent reviewers.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-013 — Case-specific outcomes

- **Implemented / evidence:** Selective decision-case foundation; independent case outcome verification not accepted.
- **Remaining work (original scope, minus verified subtasks above):** Require case/field/crop/visit/measurement association; prevent outcome reuse across cases; distinguish administrative closure, observed outcome and verified efficacy; preserve audit trail.
- **Acceptance:** Wrong-field/crop/date/visit and reused-record tests; independent verifier and outcome evidence; no causal claim from closure alone.
- **Dependencies:** Code + field data.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-026 — Observation calibration

- **Implemented / evidence:** No accepted prospective observation calibration.
- **Remaining work (original scope, minus verified subtasks above):** Collect prospective observation outcomes; estimate value of information and effort/delay; compare existing heuristic with simple baseline on frozen data.
- **Acceptance:** Calibration and uncertainty metrics, prospective comparison, negative controls and subgroup analysis.
- **Dependencies:** Research + observations.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-027 — Causal inference

- **Implemented / evidence:** No accepted causal identification or independent comparative study.
- **Remaining work (original scope, minus verified subtasks above):** Define estimand, comparison, confounders, missingness and assumptions; test sensitivity and identification; abstain when unsupported.
- **Acceptance:** Preregistered analysis, reproducible code and independent methodological review; distinguish association from causal effect.
- **Dependencies:** Research + comparison data.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-028 — Outcome-driven knowledge refinement

- **Implemented / evidence:** No accepted outcome-driven knowledge update; automatic unvalidated learning remains gated.
- **Remaining work (original scope, minus verified subtasks above):** Propose updates from verified evidence; maintain review/version lineage; prevent self-confirmation and leakage; use frozen holdouts and rollback.
- **Acceptance:** Human-approved updates, independent holdout comparisons, no regression or automatic unvalidated publication.
- **Dependencies:** Code + research.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

### AG-030 — Scientific discovery

- **Implemented / evidence:** Scientific discovery remains gated; no accepted controlled experiments.
- **Remaining work (original scope, minus verified subtasks above):** Generate competing hypotheses, feasible ethical experiments and falsification criteria; preregister; evaluate against baselines and independently replicate.
- **Acceptance:** Reproducible novel findings with negative controls and independent replication; no claims from generated hypotheses alone.
- **Dependencies:** Research + independent verification.
- **Status:** OPEN; do not check off until evidence satisfies acceptance.

## Continuation order

1. Close exact-head CI defects and validate prepared membership audit, transactional provisioning/mutations and real PostgreSQL concurrency. Correct fixture regressions without weakening checks. Verify PR #286 review and operator gates.
2. Merge PR #286 into stage using expected head SHA; verify actual merged stage SHA and stage-only checks. Do not raw merge stale foundry branch. Create exactly one new continuation branch `codex/ag-remediation-continuation` from that verified stage SHA. Do not create parallel implementation branches or close/archive the old branch before successful merge and verification.
3. Continue AG-011/022: remaining admin and farmer access routes/jobs/exports, tenant membership revocation/transfer, role drift, existing memberships, manager deactivation/reassignment, administrative UI and audit retention.
4. Resume AG-007/006, AG-016/017, AG-012 remaining route-specific durability, provenance, resource protection and recovery. Address operational/code parts of AG-001/002/018/019/031. Keep external operator gates separate.
5. COST-01–07 remain deferred until user resumes. Then AG-023 commercial acceptance. Only progress to later R stages after preceding acceptance requirements.

## External blockers (not implementation limitations)

Production credentials and monitoring access; operator-confirmed private backup/restore and soil catalog preflight; actual private cloud/scanner/storage access; independent review, native agronomist/language experts, legal source rights/regulatory records, labelled field data and consented field trials; real provider invoices, billing credentials, business terms and capacity measurements. Never manufacture evidence.

## Branch policy

Existing PR remains the sole active implementation integration until merged. New continuation branch name above is reserved as a plan, not a created ref. On successful merge, record exact stage SHA, prior PR merge link, continuation ref and next TODO in the evidence log. Keep master unchanged and preserve audited historical branches until disposition is separately authorised.

- 2026-12-15 exact-head 55faef61: migration replay/schema parity and SQL check completed (834 statements: 807 prepared, 27 dynamic shapes skipped); [migrated DB regression step](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220767/job/152271985016) passed 85 tests in five suites, including organisation configuration, membership approval hash-chain/rollback/concurrency and shared cache. Directory suite failed to load because migration job had not generated @/shared-api/countries. [Quality Gates](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220764/job/152271880531) stopped on unused _hash binding in the new concurrent approval test. Correction adds shared:sync before the explicit migrated database regression step and uses the hash to assert exactly one post-commit revocation publication. No suppressed checks, no test removal, no new feature scope. Fresh exact-head CI still required; no stage merge or continuation branch created. Operator backup/restore, soil preflight and independent review remain separate gates.

- 2026-12-15 exact-head bb0aaf4b: [backend](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465576740/job/152273165658) passed 3,177 tests (48 skipped), plus 2 hazard SQL tests; [migration replay](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465576740/job/152273165737) passed all 88 contract/route tests, 14 boot tests and 4 expiry tests, with 807/834 SQL shapes prepared (27 dynamic). Application lint/build/test Quality Gates job passed. [Security scan](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465576732/job/152273160385) failed solely on generic-api-key matching ordinary upload-safety prose at historical handover line 44 (no credential). Rephrased the prose and pinned a single historical commit/path/rule/line fingerprint in .gitleaksignore; no detector, directory, branch or general expression disabled. Fresh scan and exact-head CI required; stage merge and new continuation branch still pending operator backup/restore, soil preflight and independent review.

- 2026-12-15: exact-head 2bb07698 all four workflows passed (21 jobs succeeded, stage-only gate skipped); backend 3,177 tests plus 2 hazard checks, frontend 1,323 and Playwright 110, migrated database 88 plus 18 boot/expiry. Independent review blocked by CodeRabbit's 100-file limit (261 changed files). Pre-merge operator evidence remains absent. Restore-drill review identified a concrete code limitation: ignored SQL errors and used vanilla PostgreSQL 16 rather than the deployed extension image. Corrected to pin deployed image ID, isolate container/network, verify gzip and completion marker, log dump digest, support explicit absolute pre-deploy dump, select exact sidecar backup volume, require strict transactional restore into a clean database, and clean up disposable volumes. Added four shell regression scenarios via stand-in Docker; actual host drill and fresh exact-head CI still required. Row counts do not establish full source-data equivalence, RPO/RTO, or attachment recovery. No stage merge or branch creation.

- 2026-12-15 AG-019/release preflight: current head 617ab0f7 frontend script-test step passed, including the strict restore-drill regressions; full CI still active at inspection. Added read-only soil catalog preflight in scripts/soil-fk-preflight.sql, using the exact migration guard with only the duplicate-removal DDL replaced by a notice. Repeatable read, bounded statement/lock deadlines, public schema and rollback; records DB/version/time/duplicate status, no row contents. Static drift test and five real PostgreSQL fixtures (missing/incorrect canonical, conflicting/equivalent duplicate, post-migration) are wired to CI. Operator must run psql -X -v ON_ERROR_STOP=1 against the confirmed stage DB and retain the output alongside backup digest, strict restore and independent review evidence; not performed here. This snapshot cannot exclude subsequent catalog changes or prove actual migration success; deployment still uses immutable guarded migration. No live data or stage branch changed.
