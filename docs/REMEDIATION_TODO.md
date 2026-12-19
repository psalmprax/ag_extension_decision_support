# AG-Extension — Implementation TODO and acceptance checklist

> Historical snapshot and acceptance criteria. For active scheduling after PR #286 merged, use [CURRENT_REMEDIATION_TODO.md](CURRENT_REMEDIATION_TODO.md). Original acceptance gates remain in force.


Updated 2026-12-14. Source findings: [remediation register](REMEDIATION_REGISTER.md). Evidence ledger: [progress log](REMEDIATION_PROGRESS.md). Scope: consolidated PR [#286](https://github.com/psalmprax/ag_extension_decision_support/pull/286), target stage; #283 superseded. This is a working checklist, not a completion claim.

## Mandatory development policy

Address outstanding limitations before advancing. Fix regressions on the same PR; verify the exact current code revision. Mark a task checked only after its acceptance evidence is recorded. An implementation commit, mock test, green CI, staging activation and field effectiveness are separate maturity levels. No unsupported high-impact advice or unvalidated automatic learning is enabled. External blockers remain explicitly open; never fabricate evidence or credentials. R1 is the active stage; R2–R7 remain gated. P0 review durability (AG-007) is cross-cutting and belongs in the R1 remediation work even though its final acceptance also belongs to R3.

## Checklist

### AG-R1 — Production foundations

- [ ] **AG-001 — Production monitoring authentication**
  - Work: Inspect issue #264 and approved deployment secret injection; reconcile token without logging it; verify minimum length and Compose escaping; execute authenticated smoke check.
  - Acceptance: Authenticated 200 on production failure-summary endpoint; secret never appears in logs or repo; scheduled check succeeds.
  - Dependency: Operator: production credentials.
- [ ] **AG-002 — Monitoring incident lifecycle**
  - Work: Keep explicit failures for unavailable summaries; validate issue creation, deduplication, recovery close and notification; distinguish intentional failure from API failure.
  - Acceptance: Controlled 403/404/timeout/200 and outage/recovery drill with recorded issue/run links.
  - Dependency: Code + operator.
- [ ] **AG-011 — Tenant isolation**
  - Work: Inventory routes and background jobs; specify platform vs tenant admin; migrate role grants with least privilege; enforce tenant scoping, add DB defense in depth and revocation tests.
  - Acceptance: Cross-tenant negative tests for all sensitive reads/writes, exports, jobs and uploads; migration/rollback verified.
  - Dependency: Code + deployment.
- [ ] **AG-012 — Upload safety**
  - Work: Implemented production new-upload rejection, read/attachment scan and file digest gates, strict deletion reporting, isolated staging/final keys, bounded fresh object read, clean scan, CAS promotion, replay and expired pending cleanup; production remains opt-in. Current account/tenant/farmer scope is now rechecked at issuance, confirmation, replay and activation; bounded cloud read deadline and safer client retries added. Remaining: verify PostgreSQL integration CI, actual cloud/scanner tests, inventory historical objects and outstanding URLs, verify private bucket/CDN and lifecycle, audit other readers, reconcile orphan final objects/legacy pending rows, implement transactional quota/resource limits before activation.
  - Acceptance: Clean/infected/unavailable/oversized cases; no unscanned object accessible through API, direct storage or attachments; scanner health drill.
  - Dependency: Code + operator.
- [ ] **AG-016 — Request identity**
  - Work: Bind HTTP keys to canonical body/query, principal, method/path; validate input limits; verify authorization scope and rollout compatibility.
  - Acceptance: Identical retries replay; changed payload/query/identity conflicts or is isolated; legacy records handled without duplicate writes.
  - Dependency: Code + integration.
- [ ] **AG-017 — Durable replay**
  - Work: Use atomic owner-scoped Redis leases; eliminate production local fallback; migrate critical domain writes into PostgreSQL idempotent transactions; reconcile ambiguous outcomes; define retention and external-provider idempotency.
  - Acceptance: Real Redis contention/failure; Postgres concurrent/restart/commit-loss tests; expiry, eviction, stale writer, disconnected client, non-JSON and retry tests; exactly-once claims scoped to atomic DB operations.
  - Dependency: Code + integration.
- [ ] **AG-018 — Operational resilience**
  - Work: Measure load/latency/queue backlog and resource budgets; run dependency failure drills; design replica and DB failover when measured load justifies it.
  - Acceptance: Recorded p95/p99, error rates, recovery times and capacity; no unverified HA claim.
  - Dependency: Operator + infrastructure.
- [ ] **AG-019 — Disaster recovery**
  - Work: Verify encrypted off-site backup, access policy, retention and restore procedure; run isolated restoration and compare data/attachments.
  - Acceptance: Timestamped restoration evidence, integrity checks and measured RPO/RTO accepted by operator.
  - Dependency: Operator: backup access.
- [ ] **AG-022 — Organisation onboarding**
  - Work: Build tenant approval, role provisioning, grants, revocation, export/deletion and lifecycle workflows; prevent privilege escalation.
  - Acceptance: End-to-end tenancy onboarding/offboarding and authorization tests; audit trail.
  - Dependency: Code + operator.
- [ ] **AG-023 — Commercial readiness**
  - Work: Measure provider and infrastructure cost per interaction/tenant; test billing in sandbox, refunds and reconciliation; confirm pricing and legal business terms.
  - Acceptance: Actual cost data and agreed pricing; verified billing and operational support controls.
  - Dependency: Business + operator.
- [ ] **AG-031 — Documentation consistency**
  - Work: Maintain this register and checklist; reconcile stale README/design/deployment/feature status; add capability and link checks.
  - Acceptance: Current revision, status, test/run links, risks and next gate recorded; no unverified feature claims.
  - Dependency: Code + documentation.

### AG-R2 — Scientific evidence and governance

- [ ] **AG-003 — Scientific claim catalogue**
  - Work: Implement versioned claim/evidence records with source IDs, licensing, independent publisher, direct support/contradiction, crop, country, scope, validity and reviewer identity; enforce review/revocation.
  - Acceptance: Migration, permissions, revision/revocation tests; genuine independently reviewed sources and contradiction examples.
  - Dependency: Code + agronomists.
- [ ] **AG-004 — Live claim binding**
  - Work: Extract each actionable proposition; bind to exact evidence versions; abstain for unknown scope, contradictory, expired or unreviewed claims; preserve high-impact gate.
  - Acceptance: No high-impact claim reaches farmer unless each required claim passes policy and evidence; adversarial negative tests.
  - Dependency: Code + verified catalogue.
- [ ] **AG-008 — Source rights enforcement**
  - Work: Require registry availability in production; verify revocation, expiry, version, permitted use and scale across every ingestion/retrieval/export path.
  - Acceptance: Outage and revoke tests; reviewed product-level permissions; audit logs and no stale permission bypass.
  - Dependency: Code + licensing.
- [ ] **AG-021 — Regulatory registry**
  - Work: Model country/crop/formulation/product, permitted application, effective dates, source and verifier; use official records; deny unknown/expired treatment authorization.
  - Acceptance: Independently verified country entries; expiry/revocation/mismatch tests; no invented approvals.
  - Dependency: Code + authorities.
- [ ] **AG-025 — Evidence vocabulary**
  - Work: Replace legacy verified_sources terminology with explicit retrieved/context-only/claim-supported status; migrate API, cache, UI, reports and translations compatibly.
  - Acceptance: No retrieval score or source count presented as proof; contract and UI tests; compatibility documented.
  - Dependency: Code.
- [ ] **AG-029 — Data foundry**
  - Work: Define raw, validated and decision-grade data layers with provenance, licensing, quality contracts, freshness, quarantine and lineage; reuse existing storage/queues.
  - Acceptance: Reproducible ingest and transformations, reject invalid/unauthorized input, source-to-decision lineage and replay tests.
  - Dependency: Code + licensed sources.

### AG-R3 — Decision safety and review

- [ ] **AG-005 — Multilingual decision safety**
  - Work: Structured extraction plus deterministic rules and conservative abstention; expand multilingual/adversarial tests; evaluate false negatives and false positives by language.
  - Acceptance: Predeclared safety thresholds evaluated by independent agronomists; unsupported or uncertain prescriptions withheld.
  - Dependency: Code + independent language experts.
- [ ] **AG-006 — Staff-only candidate provenance**
  - Work: Store withheld candidate and delivered response separately; add stable turn/case identity, model/evidence versions, decision rationale, restricted access and retention/deletion policy.
  - Acceptance: No candidate in farmer-facing API/chat/notification or unrelated tenant; authorized review and erasure tests.
  - Dependency: Code + privacy review.
- [ ] **AG-007 — Review durability (P0 cross-cutting; address during R1)**
  - Work: Persist message and review intent atomically or durably record outbox; idempotent worker, backoff, dead-letter, reconciliation, queue health and escalation.
  - Acceptance: Crash, stalled insert, duplicate worker, retry, transaction rollback and restart tests; truthful queued/pending/failed status.
  - Dependency: Code + Postgres integration.

### AG-R4 — Field intelligence

- [ ] **AG-009 — Diagnosis validation**
  - Work: Collect consented independently labelled local images; separate farms/regions/time between train/test; calibrate abstention and evaluate confounders.
  - Acceptance: Frozen test results by crop, location, condition, device and uncertainty; independent expert sign-off.
  - Dependency: Field evidence.
- [ ] **AG-014 — Offline model**
  - Work: Package signed/versioned model with supported crop labels, calibrated abstention and safe fallback; benchmark low-end devices, memory, latency and offline behavior.
  - Acceptance: Real installed model, accuracy/calibration and device benchmarks; rollback/version checks.
  - Dependency: Model + field data.
- [ ] **AG-015 — Language/voice validation**
  - Work: Review translations with native agronomists; collect consented transcripts; measure speech errors and agricultural intent accuracy; test fallback.
  - Acceptance: Per-language frozen evaluation and expert acceptance; no unsupported language accuracy claim.
  - Dependency: Native speakers + field data.
- [ ] **AG-020 — Market data coverage**
  - Work: Obtain licensed country-level feeds; normalize units/currency/grade/time/market; validate coverage, staleness and gaps.
  - Acceptance: Provenance and freshness tests; independently reconciled market sample; explicit unsupported locations.
  - Dependency: Licensed feeds.
- [ ] **AG-024 — Accessibility and usability**
  - Work: Screen-reader, keyboard, contrast, low-literacy, offline and low-end device tests; conduct representative user sessions.
  - Acceptance: Documented remediation of accessibility defects and independent field usability results.
  - Dependency: Code + users.

### AG-R5 — Outcome verification

- [ ] **AG-010 — Field-impact evaluation**
  - Work: Preregister controlled pilot, comparison group, outcomes, analysis and consent; collect independent observations and attrition information.
  - Acceptance: Independent evaluation with uncertainty, missingness and limitations; no synthetic efficacy claims.
  - Dependency: Field pilot + independent reviewers.
- [ ] **AG-013 — Case-specific outcomes**
  - Work: Require case/field/crop/visit/measurement association; prevent outcome reuse across cases; distinguish administrative closure, observed outcome and verified efficacy; preserve audit trail.
  - Acceptance: Wrong-field/crop/date/visit and reused-record tests; independent verifier and outcome evidence; no causal claim from closure alone.
  - Dependency: Code + field data.

### AG-R6 — Learning and inference

- [ ] **AG-026 — Observation calibration**
  - Work: Collect prospective observation outcomes; estimate value of information and effort/delay; compare existing heuristic with simple baseline on frozen data.
  - Acceptance: Calibration and uncertainty metrics, prospective comparison, negative controls and subgroup analysis.
  - Dependency: Research + observations.
- [ ] **AG-027 — Causal inference**
  - Work: Define estimand, comparison, confounders, missingness and assumptions; test sensitivity and identification; abstain when unsupported.
  - Acceptance: Preregistered analysis, reproducible code and independent methodological review; distinguish association from causal effect.
  - Dependency: Research + comparison data.
- [ ] **AG-028 — Outcome-driven knowledge refinement**
  - Work: Propose updates from verified evidence; maintain review/version lineage; prevent self-confirmation and leakage; use frozen holdouts and rollback.
  - Acceptance: Human-approved updates, independent holdout comparisons, no regression or automatic unvalidated publication.
  - Dependency: Code + research.

### AG-R7 — Scientific discovery

- [ ] **AG-030 — Scientific discovery**
  - Work: Generate competing hypotheses, feasible ethical experiments and falsification criteria; preregister; evaluate against baselines and independently replicate.
  - Acceptance: Reproducible novel findings with negative controls and independent replication; no claims from generated hypotheses alone.
  - Dependency: Research + independent verification.

## Release gates (all unchecked until verified)

- [ ] Current head CI and security checks pass; document skipped checks and why.
- [ ] All code-level regressions repaired; real dependency integration tests run for critical controls.
- [ ] Review remaining P0 risks, operational blockers, migration compatibility and rollback.
- [ ] Independent human approval, staging smoke, backup restore and production readiness evidence as applicable.
- [ ] Update the register and append a revision-specific evidence entry in the progress log.
- [ ] Proceed to the next stage only after prerequisites are accepted; no automatic stage promotion.

## Progress recording rule

For every completed implementation record date, finding ID, exact commit SHA, changed files, validation/run links, results and remaining limitations in REMEDIATION_PROGRESS.md. Update the matching register row and checklist item in the same PR. Do not mark the entire finding complete when only a subtask is implemented. If CI has not completed, use pending; if a regression is found, record and reopen the affected item. Production/field acceptance requires evidence beyond CI.

### Active CI hold (AG-R1)

- [ ] Verify the corrected direct-upload recovery error against modern web guidance and the complete current-head CI; regression test must confirm no raw request configuration/cause is exposed. Then resume AG-012 transactional quota and orphan reconciliation. No later-stage promotion.

### AG-012 logical quota candidate (validation pending)

Shared per-owner transaction lock and fresh quota check for standard upload record insertion and direct reservation are prepared. Real PostgreSQL boundary tests and strict cleanup regression added. Do not mark accepted until candidate CI passes; logical quota does not bound temporary physical bytes or exempt imports. Durable orphan reconciliation and production resource budgets remain required. See the [progress log](REMEDIATION_PROGRESS.md).

- [ ] AG-012: verify mixed upload contention with both writers beyond the early quota check, and reconcile failed erasure purges and orphan bytes before claiming physical storage compliance.

### AG-012 farmer upload erasure candidate (not yet accepted)

- [ ] Verify durable deletion_pending/acknowledged purge and quota retention on failed removal; verify staged-key deferral and retry, active-farmer lock, migration and HTTP 202 response with current CI and real provider tests. Account-cascade-independent orphan ledger, historical inventory, secondary readers, full erasure/retention evidence, queue monitoring and physical storage budgets remain outstanding. See the [progress log](REMEDIATION_PROGRESS.md).

### AG-012 independent deletion ledger candidate

- [ ] Verify hard-deletion/cascade capture, transaction rollback, reference checks, claim fencing, recent-key deferral, retry and strict purge with current CI and real storage. Account anonymisation retention, pre-record orphan inventory, physical capacity, key non-reuse and provider-wide erasure remain open. See [progress evidence](REMEDIATION_PROGRESS.md).

- [ ] AG-012: verify duplicate deletion-job identity fails closed with original intent and source record retained; separately enforce object-key non-reuse across concurrent/external writers.

- [ ] AG-012: validate key registry migration against existing data, staged activation, cross-column collision, rollback and post-purge key reuse refusal. Review deployment lock duration, registry retention and legacy collisions. Implement durable pre-write intent and conditional object writes before claiming global non-reuse or orphan prevention.

- [ ] AG-012: verify conditional cloud media creation and local exclusive writes, no unsafe downgrade on refusal, and preserved existing bytes. Test actual provider support and failures, implement durable pre-write intent and allocation, and reconcile objects left by ambiguous or partial writes before claiming physical storage compliance.

- [ ] AG-012: require successful populated legacy-schema backfill and collision rollback tests, competing local create-only writers, and both standard/direct conditional refusal regressions before accepting the prepared key-registry and conditional-write changes.

### Branch integration gate

- [ ] Follow [STAGE_INTEGRATION_REGISTER.md](STAGE_INTEGRATION_REGISTER.md): validate PR #283 and reconcile `feat/ag-data-foundry-decision-cases` without regressing current stage; re-audit all branches before merge. Voice training branch is superseded, not a pending merge.

### AG-006/007 candidate acceptance

- [ ] Verify exact current head for automatic advisory message + outbox atomicity, private provenance, durable review identity, retry/dead-letter, erasure and tenant access; run actual PostgreSQL tests. Finish manual/officer-edit/knowledge paths, bounded admission and recovery monitoring/requeue, retention and independent operational review. Do not mark the entire finding complete on candidate CI alone.


### AG-017 keyed manual-review persistence candidate

- [ ] Verify 43562381 or successor on all exact-head CI, including concurrent HTTP retries, changed payload, revoked scope, rollback and post-deletion resurrection refusal. Validate populated identity backfill and account-erasure behavior, bound and approve retention, coordinate old writers, exercise connection loss during commit, add stable client identities and migrate remaining domain writes. Manual keyless requests are not protected. Do not mark the full AG-017 finding accepted.


### AG-006/007 continuation — cache containment

- [ ] Verify review-bound answer cache exclusion and namespace rotation on exact-head CI; verify legacy cache expiry and retention policy in deployment. Stable standalone review identity and ambiguous-write recovery remain separate acceptance requirements.

- [ ] AG-007: validate standalone review UUID/ambiguous-commit reconciliation against PostgreSQL; implement durable HTTP operation identity, atomic safe history/private evidence persistence and uncommitted-intent recovery before acceptance.

- [ ] AG-007: validate atomic safe-history/private-review persistence and failure HTTP semantics on exact head; complete durable cross-request identity, full quota reservation, retention/erasure and recovery of uncommitted intents.

- [ ] AG-007/017: validate durable keyed knowledge admission, migrations, client key propagation, full safe replay, mandatory/compatible key policy, concurrent quota reservation, retention and uncommitted-intent recovery.

- [ ] AG-007: validate internal history operation-scope marker and history-only acknowledgement reconciliation, including changed role/profile and erased-review controls; complete retrieval-time profile binding and scoped retention.

- [ ] AG-007: validate retrieval snapshot, role and original farmer binding on exact head; complete profile ambiguity/lifecycle and ordinary history retention controls.

### Maintainability review follow-up
- [ ] Validate migration-backed backend CI and review fixtures on exact head; migrate remaining hand-written fixtures where practical.
- [ ] Confirm FarmerServices extraction and two type-debt reductions; continue reducing remaining grandfathered components and explicit-any baseline, then address oversized backend modules.
- [ ] Simplify knowledge SQL via typed query boundaries and smaller testable operations without weakening atomicity or authorization.
- [ ] Audit root-document references before archiving historical plans; preserve compatibility aliases until callers migrate.
- [ ] Refresh locale fallback inventory, prioritize farmer-facing Luganda and pilot languages, commission native safety terminology review before marking translations approved.
- [ ] Independent human review of maintainability/security changes and exact-head CI acceptance before feature expansion.

- [ ] Database schema parity: validate 21 index-name mappings against migration replay; reconcile remaining foreign-key actions/names, missing or extra indexes and precision differences one by one. Keep strict live-schema comparator available and structural migration check mandatory; do not drop constraints or change deletion semantics to silence drift.

- [ ] Verify migration diff stdout/stderr separation on exact head; confirm measured remaining drift and continue targeted schema reconciliation without weakening structural checks.

- [ ] Verify actor indexes and deployed index/FK mappings against fresh migrations; assess redundant API key lookup index separately using query plans; reconcile remaining foreign-key update rules, duplicate constraints, support-ticket ownership and precision only from verified deployed definitions.

- [ ] Verify FK declaration alignment and support-ticket removal from the raw table allowlist on fresh migration replay. Audit soil_lab_results duplicate constraints using actual catalog definitions before any forward migration. Revisit classifier handling of duplicate and unique constraints rather than silently accepting losses.

- [ ] Validate soil FK guarded migration and strict zero non-allowlisted schema parity on exact head; ensure native PostgreSQL constraints remain enforced. Audit the remaining raw-SQL allowlist and test the classifier against more composite and unique-constraint cases.

- [ ] Validate raw ownership guard and required table presence; add targeted raw-SQL constraint/column contract tests for critical raw tables as needed. Zero non-allowlisted drift verified at defbd200; retain strict parity gates.

- [ ] Validate the 12-table catalog contract suite on fresh migration replay and backend CI; evaluate additional default/index/trigger/function contract coverage where required. Keep raw SQL ownership distinct from Prisma-managed parity.

- [ ] Verify raw table default and lookup-index contracts with exact-head PostgreSQL CI; audit shared SQL routines and trigger semantics independently, and document which indexes/constraints are intentionally redundant.

- [ ] Verify legacy cosine migration and 16 routine tests on exact head; confirm boot no longer overwrites routine. Audit remaining runtime DDL ownership and high-risk trigger behavior, then return to maintainability debt. Avoid using legacy cosine for indexed retrieval.

- [ ] Verify runtime bootstrap removal on fresh CI and dev boot, including no tenant/demo reassignment and migration failure propagation. Audit dev seed isolation, bound boot-time migration subprocess and advisory lock, and review remaining trigger contracts before wider feature development.

- [ ] Verify removal of implicit startup seeding and bounded migration lifecycle; validate actual process timeout and lock contention on real PostgreSQL, explicit dev fixture command isolation, and remaining trigger contracts. No automatic fixture data on boot.

### External review release hold
- [ ] Consolidated PR #286: fresh exact-head CI, all four workflows and actual PostgreSQL tests; no acceptance inherited from #283 or cancelled runs.
- [ ] Verify stage backup guards and SHA binding, obtain fresh operator pre-merge backup plus restore evidence; inspect stage soil catalog and lock exposure. Do not bypass guarded migration or auto-resolve it.
- [ ] Native review of 14 advisory recovery locale keys, Luganda first; validate placeholders and delivery/requeue semantics, then pilot languages. English-equal inventory is not native approval.
- [ ] Finish branch disposition and retire old feature branch only after unique work is reconciled; do not raw merge.

- [ ] Verify real-process and real PostgreSQL boot migration tests on exact head; add POSIX descendant termination control and audit Windows development process behavior if supported. Keep explicit fixture seed safety and trigger coverage open; do not promote stage without the consolidated backup/review gates.

- [ ] Verify PortfolioPage drawer extraction (size exemption removed) with frontend lint, typecheck, regression suite and behavior review; continue remaining grandfathered components.
- [ ] Verify German advisory recovery candidate and obtain native Luganda review using ADVISORY_RECOVERY_LOCALE_REVIEW.md before activating Luganda translations; complete other pilot locales.

- [ ] Verify Advisory Studio atomic snapshot publication, incomplete acknowledgement and tenant-scoped update on exact-head CI and actual PostgreSQL; address concurrency/version conflicts, idempotency and ordinary update scope consistency separately.

- [ ] Verify two POSIX descendant controls and process-group cleanup on exact head. Native Windows automatic boot migration intentionally unsupported; document explicit migration plus DB_SYNC_ON_BOOT=false. Audit manual fixture isolation and database trigger contracts next. Do not promote stage without full exact-head checks and backup/review gates.

- [ ] Verify revision-guarded advisory workflow mutations against actual PostgreSQL concurrent writers, actor role/tenant/inactive/demo negatives, omitted field preservation and exact UI acknowledgements; complete durable request identity and versionless-client retirement policy.

- [ ] Verify actual migrated PostgreSQL advisory workflow route tests, including parameter binding, simultaneous writers and current account scope. Complete durable request identity and legacy version policy before accepting the finding.

- [ ] Verify transactional advisory workflow write receipts and migration parity, integrate stable client request keys, confirm retention and legacy writer policy, and implement conflict/reload UX before closing the workflow gate.

### Cost-aware intelligence (AG-023 / AG-018 cross-cutting workstream)

- [ ] **COST-01 — Baseline and attribution:** Measure requests, cache outcomes, provider attempts (including failed/fallback calls), reported input/output tokens, latency, CPU, database/Redis overhead, and actual invoiced cost. Separate unknown pricing/usage from zero. Use bounded, privacy-safe telemetry and authorized tenant aggregates. Acceptance: reproducible workload, cost reconciliation and measurement coverage.
- [ ] **COST-02 — Embedding efficiency:** Coalesce identical concurrent requests, keep bounded cache/in-flight work, distinguish model/provider/dimensions, reject unsafe vectors and measure hit/coalescing counts. Candidate implemented; validate CI, contention, failure/timeout and workload impact.
- [ ] **COST-03 — Answer and external data reuse:** Measure validated exact/shared hits, rejected stale hits, and provider/API calls avoided; deduplicate eligible weather/market/satellite fetches with correct location, time, licence, tenant and freshness boundaries. No private answer sharing or unsafe review reuse. Acceptance: real concurrent tests and stale/unauthorized negative controls.
- [ ] **COST-04 — Tiered reasoning:** Evaluate deterministic verified retrieval, symbolic rules/constraints, lightweight models, advanced inference, and mandatory scientific/human review. Escalate for uncertainty; never treat retrieval as proof or bypass existing claim, safety and rights gates. Acceptance: frozen representative questions and independent agronomic adjudication, comparison with current quality/latency/cost.
- [ ] **COST-05 — Budgets and model routing:** Version provider price schedules, preserve unknowns, measure token and tool budgets, route only among capability- and safety-qualified providers, validate fallback and quota behavior; use local models only after measured cost/quality comparison.
- [ ] **COST-06 — Precomputation and batch efficiency:** Evaluate regional evidence materialization, safe request coalescing, asynchronous noninteractive processing and resource utilization with freshness/revocation controls.
- [ ] **COST-07 — Unit economics and release gate:** Report cost per question, verified recommendation and active farmer, incremental cache infrastructure expense, p50/p95 latency, quality and safety. Compare cold/warm and concurrent workloads, provider invoice reconciliation and uncertainty. No savings claim without measured baseline. R2–R7 remain gated by remediation policy.

- [ ] Verify Advisory Studio keyed UI retries and conflict recovery in CI; complete reload/session/cross-tab recovery, locale translations, receipt retention, and legacy writer policy before closing the workflow gate.

- [ ] COST-03 candidate: verify external API coalescing, quota preservation, cache publication, full weather/market key identity and counters on exact head. Audit remaining rounded-coordinate and direct fetch paths; do not broaden to personalized advice or bypass ingestion/source permissions.

- [ ] Validate account-bound tab-local workflow recovery candidate on exact head: remount and account switch, storage failure, manual review and PostgreSQL actor mismatch. Complete same-account tenant/role lifecycle, cross-tab coordination, receipt retention, legacy writer policy and uncommitted draft handling before acceptance.

- [ ] Verify atomic create-to-publication journal handoff, failed replacement/clear, remount recovery and private workflow no-store response controls on exact head; complete remaining authenticated scope and cross-tab lifecycle before acceptance.

- [ ] Verify scope-bound workflow browser writes, same-account role/tenant reset, profile tenant contract and PostgreSQL scope checks; audit older clients and DELETE before mandatory revision policy, and complete cross-tab/session lifecycle.

- [ ] Verify the TS2345 pending-state and PostgreSQL tenant parameter binding corrections against complete current-head CI and the positive/negative scope-bound integration cases. No later-stage promotion based on a09468ad results.

- [ ] Validate browser-wide Web Lock and shared metadata recovery, including real two-tab contention, tab closure and legacy marker transfer/conflict. Audit unsupported browsers, mixed-version clients, storage retention/erasure, same-account scope and server in-flight reconciliation before full acceptance.

- [ ] Verify explicit tenant placeholder, extracted feedback/journal modules, and bounded cached external fetch wait against fresh CI. Complete transport cancellation, cross-replica sharing and uncached ingestion bounds; do not claim all remediation work complete.

- [ ] Verify shared cached/uncached admission and abort propagation, real transport cancellation and migrated PostgreSQL keyed session recheck; complete other transports, legacy unkeyed/delete/receipt paths and session rotation consistency before acceptance.

- [ ] Verify explicit abort-reason lifecycle and all guarded weather/market/USDA Axios cancellation paths, including late result refusal and existing caller contract tests. Audit CHIRPS and remaining unguarded/uncached transports separately.

- [ ] Verify CHIRPS cancellation, policy-scoped cache identity, storage permission and revocation tests; validate real GDAL cancellation/descendants and physical cache erasure. No claim of atomic revocation across services.

- [ ] Verify updated provider-artifact callback contract and combined ingestion deadlines against exact-head backend typecheck and cancellation regressions; retain all external approval gates.

- [ ] Verify owner-fenced cross-replica external cache coordination, real Redis multi-process concurrency/failure tests, Redis command timeout behavior and operational lease tuning; ensure no unverified cost savings claim.

- [ ] Verify actual Redis separate-connection lease and atomic quota tests in both hosted suites; exercise cluster/failover and multi-process behavior before distributed production acceptance.

- [ ] Verify v4 tagged cache namespace, real follower contention/cancellation isolation, and publication handoff identity failure controls. Coordinate mixed-version rollout and validate actual Redis Cluster/failover separately.

- [ ] Verify explicit workflow settlement and cancellation tombstone in PostgreSQL and frontend recovery tests; complete empty-list recovery UX, safe tombstone retention and mixed-client rollout before acceptance.

- [ ] Verify explicit fresh-canvas recovery after terminal settlement, including empty saved list and journal-clear failure; native translation review remains pending.

- [ ] Verify transaction-bound legacy mutations, deletion and read-only receipts in exact-head CI; complete universal revision policy, legacy client migration and receipt retention separately.

- [ ] COST-01/03: verify external retrieval accounting candidate on exact head; aggregate across replicas and reconcile provider spend before asserting cost savings. See the progress log.

- [ ] COST-02/03: verify finite embedding and successful reuse counters, exact shared source-set validation and guarded hit accounting; exercise actual PostgreSQL concurrent replacement/source invalidation and review cache maintenance and latency before acceptance.

- [ ] COST-03: verify single-statement shared cache admission, missing article refusal and lock-contention behavior against migrated PostgreSQL; measure contention-driven misses and latency before acceptance.

- [ ] COST-03: verify bounded shared-cache admission and expiry cleanup; implement independent retention maintenance and measure expiry backlog, contention-driven misses and database/provider cost before acceptance.

- [ ] COST-03: validate independent retention startup/shutdown, bounded cleanup, database lock behavior and backlog without advisory traffic; measure retention SLO and pool pressure before acceptance.

- [ ] COST-03: validate durable global retention cadence on migration replay and cross-session execution; verify rollback, required runtime privileges, backlog and retention throughput before acceptance.

- [ ] COST-03: verify backlog age logging, rollback of maintenance admission and deletion, boot readiness, and load/retention SLO; validate deployment privileges.

- [ ] COST-03: validate optional checkout deadlines, late-client release and statement cancellation under saturation; assess cache-hit contention and actual latency/cost.

- [ ] COST-03: validate bounded contention retry, scope-coalescing and SQL hit-count semantics under actual replica load; measure provider fallbacks and cache cost.

- [ ] COST-03: validate opt-in generation coordination against actual Redis replicas, long-running generation, provider costs and per-request audit behavior; decide rollout after measurement.

- [ ] COST-03: validate renewed lease lifecycle and bounded follower takeover on Redis and combined PostgreSQL/provider workloads; measure duplicate starts and latency before rollout.

- [ ] COST-03: verify publication ordering migration, sequence grants, cross-session replay and older-generation rejection; assess whether strict ownership fencing is required separately from cache availability semantics.

### User-directed workstream switch (2026-12-15)

- [ ] COST-01–07 deferred, not closed: see [consolidated cost register](COST_REMEDIATION_REGISTER.md). Preserve all acceptance gates.
- [ ] AG-011/022 active: verify organisation configuration tenant boundaries, current role/revocation, demo exclusions, migrated PostgreSQL and real session behavior. Next audit user provisioning, tenant membership and admin route inventory; distinguish platform and tenant roles.

- [ ] AG-011/022: validate unassigned public registration and creator-only placement, implement explicit approved membership lifecycle and atomic scoped user provisioning; audit historical geographic auto-assignment and directory/mutation authorization.

- [ ] AG-011: verify current-actor tenant directory predicates across list/detail/role picker and legacy fallback; next bind write authorization to transactional actor/target scope and validate manager links.

- [ ] Repair verification: rerun exact-head backend lint, typecheck, unit and actual dependency integration suites after lease helper extraction; do not inherit migration success for code tests.

- [ ] AG-011: validate transactional user mutation scope, same-tenant manager link, last-admin concurrency and atomic deactivation/session revocation on migrated PostgreSQL; address creation and remaining membership lifecycle.

- [ ] AG-011: verify directory CI test corrections, atomic creator-bound provisioning and rollback with actual PostgreSQL; membership approval remains next within AG-022.

- [ ] AG-022: validate explicit officer approval on migrated PostgreSQL and real sessions; implement audited membership revocation/transfer and historical reconciliation; address durable audit chain and membership consistency.

- [ ] AG-022: verify transactional chained approval audit, rollback and concurrent duplicate rejection on migrated PostgreSQL; then implement reviewed revocation and transfer.


- 2026-12-15 user-requested handover: [IMPLEMENTATION_HANDOVER.md](IMPLEMENTATION_HANDOVER.md) consolidates all 31 original requirements, implemented subtasks, remaining work, acceptance and external dependencies; COST remains deferred. f050ff22 CI failed 39 tests in three suites. Corrected locked-user test fixtures, atomic DELETE rollback expectation, legacy create tenant assertion, and route inventory. Includes 400ea624 prepared audit candidate. Publish to existing PR and recheck exact head; no stage merge or continuation branch until required gates satisfied. Planned sole continuation branch codex/ag-remediation-continuation from actual merged stage SHA.

- 2026-12-15 exact-head 55faef61: migration replay/schema parity and SQL check completed (834 statements: 807 prepared, 27 dynamic shapes skipped); [migrated DB regression step](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220767/job/152271985016) passed 85 tests in five suites, including organisation configuration, membership approval hash-chain/rollback/concurrency and shared cache. Directory suite failed to load because migration job had not generated @/shared-api/countries. [Quality Gates](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220764/job/152271880531) stopped on unused _hash binding in the new concurrent approval test. Correction adds shared:sync before the explicit migrated database regression step and uses the hash to assert exactly one post-commit revocation publication. No suppressed checks, no test removal, no new feature scope. Fresh exact-head CI still required; no stage merge or continuation branch created. Operator backup/restore, soil preflight and independent review remain separate gates.

- 2026-12-15: exact-head 2bb07698 all four workflows passed (21 jobs succeeded, stage-only gate skipped); backend 3,177 tests plus 2 hazard checks, frontend 1,323 and Playwright 110, migrated database 88 plus 18 boot/expiry. Independent review blocked by CodeRabbit's 100-file limit (261 changed files). Pre-merge operator evidence remains absent. Restore-drill review identified a concrete code limitation: ignored SQL errors and used vanilla PostgreSQL 16 rather than the deployed extension image. Corrected to pin deployed image ID, isolate container/network, verify gzip and completion marker, log dump digest, support explicit absolute pre-deploy dump, select exact sidecar backup volume, require strict transactional restore into a clean database, and clean up disposable volumes. Added four shell regression scenarios via stand-in Docker; actual host drill and fresh exact-head CI still required. Row counts do not establish full source-data equivalence, RPO/RTO, or attachment recovery. No stage merge or branch creation.

- 2026-12-15 AG-019/release preflight: current head 617ab0f7 frontend script-test step passed, including the strict restore-drill regressions; full CI still active at inspection. Added read-only soil catalog preflight in scripts/soil-fk-preflight.sql, using the exact migration guard with only the duplicate-removal DDL replaced by a notice. Repeatable read, bounded statement/lock deadlines, public schema and rollback; records DB/version/time/duplicate status, no row contents. Static drift test and five real PostgreSQL fixtures (missing/incorrect canonical, conflicting/equivalent duplicate, post-migration) are wired to CI. Operator must run psql -X -v ON_ERROR_STOP=1 against the confirmed stage DB and retain the output alongside backup digest, strict restore and independent review evidence; not performed here. This snapshot cannot exclude subsequent catalog changes or prove actual migration success; deployment still uses immutable guarded migration. No live data or stage branch changed.
