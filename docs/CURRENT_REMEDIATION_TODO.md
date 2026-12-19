# AG-Extension — consolidated continuation backlog

Baseline: verified stage `4a9ee4562fd64bbe0ae07a802c4f630b1d2b3083`, 19 December 2026.
PR #286 was merged on 15 December, and all eight baseline push workflows succeeded.
The multi-server workflow skipped production/testing deployment; stage's dedicated
deployment workflow succeeded. This baseline does not certify the continuation branch.
The 129 unchecked historical entries in [REMEDIATION_TODO.md](REMEDIATION_TODO.md)
include superseded snapshots and duplicate validation items; preserve that file as the
original acceptance criteria/evidence history, not a second active queue.

All 31 AG requirements remain formally open pending their own acceptance. The rows below
are the single current implementation queue and map back to those original requirements.
The user requested that previously deferred cost work also be addressed; this brings
COST-01–07 back into the queue without declaring them delivered.

| Priority | Workstream and original IDs | Current candidate / remaining engineering | Acceptance evidence still required |
| --- | --- | --- | --- |
| P0 | Tenant/alert isolation (AG-011) | Portfolio-specific alert correlation, mandatory tenant lookup, no stale portfolio cache, demo-aware exports and assignment-bound visits corrected. Audit all other reads/writes, admin grants, jobs, cache and exports. | Real multi-tenant negative tests for every sensitive surface; role change/revocation and migration review. |
| P0 | Deployment safety (AG-002, AG-018, AG-019) | Legacy deploy entry point fails closed; production cutover retry rechecks rehearsed image and no longer removes DB/Redis or rebuilds them on generic failure. Remaining: monitoring issue lifecycle, rehearsal concurrency across deploy entry points, operational recovery and attachment integrity. | Hosted full CI, real host restore evidence, RPO/RTO, outage drill and backup digest. |
| P0 | Database reconciliation (AG-018, AG-031) | Forward migration repairs five named missing relationships and six indexes; refuses orphaned data or unexpected definitions; aggregate read-only preflight. Compare actual production catalog to Prisma and investigate other recorded-but-unrun migrations individually. | Operator-confirmed read-only preflight and rehearsal on actual clone; no arbitrary migration resolution or row deletion. |
| P0 | Workflow durability (AG-007, AG-016, AG-017) | Version-bound DELETE and strict legacy write rollout option; existing journal, receipts and tombstones retained. Finish mixed-client retirement, delete idempotency, retention, session/cross-tab lifecycle, remaining writes and concurrent commit-loss recovery. | Real Postgres/Redis failover, browser recovery, retention and old-client inventory. |
| P0 | Privacy and retention (AG-006, AG-008, AG-012) | Existing scan, conditional immutable staging, rights/provenance and purge-ledger controls. Finish physical storage and cache erasure, orphan budgets, all ingestion/export revocation, log/backups and rights lifecycle. | Actual provider/scanner/storage tests and lawful retention agreement. |
| P0 | Organisation lifecycle (AG-022) | Existing creator-bound provisioning, officer approval and audited membership controls. Finish transfer/revocation/offboarding UI and shared administrative policy; reconcile historical memberships. | End-to-end multi-role and real database concurrency checks. |
| P1 | Distributed resilience and monitoring (AG-001, AG-002, AG-018) | Finish all dependency cancellation and replica coordination, incident lifecycle and resource budgets. | Load/failover p95/p99, monitoring credentials and recovery drills. |
| P1 | Scientific evidence (AG-003, AG-004, AG-005, AG-021, AG-025) | Implement complete versioned claims, proposition-level evidence binding, multilingual adversarial rules, jurisdictional product registry and terminology migration. | Independent agronomists, language experts and official reviewed sources; do not lower existing safety gates. |
| P1 | Data Foundry and market coverage (AG-008, AG-020, AG-029) | Finish full rights/freshness/source-to-decision lineage, quarantine, reproducibility, licensed market normalization and data coverage. | Licensed data and independently reconciled sample. |
| P1 | Offline/field intelligence (AG-009, AG-014, AG-015) | Model manifest remains empty; implement signed offline package, calibration, fallback and native language/voice evaluation. No fabricated model or field metrics. | Frozen lawful dataset, low-end device tests and independent language/diagnosis review. |
| P1 | Cost and commercial readiness (AG-023, AG-018; COST-01–07) | Complete distributed attribution, embedding and answer reuse, qualified tiered routing, budgets, safe batching and unit economics; PayPal v2 migration and sandbox reconciliation. | Actual prices/invoices, representative workload, safety/evidence equivalence and sandbox billing. |
| P1 | Outcomes and research (AG-010, AG-013, AG-026, AG-027, AG-028, AG-030) | Complete case-specific outcome checks, observation calibration, causal inference, governed refinement and experiment/falsification workflow. No automatic unvalidated knowledge publication or claims of discovery. | Consented field data, independent analysis and replication. |
| P2 | Maintainability and accessibility (AG-024, AG-031) | Remove grandfathered type/component debt without weakening gates; expand screen-reader, keyboard and low-literacy testing; reconcile integration and prototype choices. | Lint/typecheck, behavior regression, native assistive-tech/user validation. |
| P2 | Documentation and acceptance (AG-031) | This queue supersedes stale progress snapshots for scheduling. Keep original IDs and historical evidence, close only on matching acceptance. | Exact-head CI, independent review and truthful deployment/field evidence. |

## Candidate validation for this continuation

- Local dependency installation and Prisma client generation succeeded.
- Targeted backend tests: 45 passing in the final portfolio, route-schema and workflow
  run; related alert scope suites passed in the preceding run. PostgreSQL 16.16:
  25 passing in workflow, legacy relationship and alert-correlation suites using isolated
  fixtures (workflow table definitions drawn from the actual migrations; not a replay of
  the entire application schema). Includes stale version refusal, receipt recovery,
  strict rollout, orphan/conflicting definition rejection and atomic rollback.
- Backup and migration-rehearsal shell regressions: 50 passing using stand-in Docker.
- Docker Compose rendering and live host deploy/restore are not verified locally.
- Exact-head remote CI remains mandatory; no production readiness claim.

## Controlled workflow rollout

Current browser writes already carry a key and expected revision. Bound DELETE requests
now require `X-Workflow-Version` with the last acknowledged positive integer revision.
Stale accessible or inaccessible versioned deletes return conflict rather than deleting
a newer row. Legacy clients remain compatible by default. After identifying and migrating
all legacy consumers, enable `REQUIRE_VERSIONED_WORKFLOW_WRITES=true` to require request
keys for create/update/publish, expected revisions for update/publish, and a revision for
DELETE. The flag is not an assertion that the rollout has happened. DELETE does not yet
have a durable replay receipt. Do not change receipt retention without an approved policy.

## Known historical schema repair

Run [relationship-gap-preflight.sql](../scripts/relationship-gap-preflight.sql) with
read-only approved access to the intended clone before deployment. Review orphan counts,
catalog and backup. The migration refuses data requiring cleanup; it does not null
references to manufacture success or mark anything applied. Rehearse on the live dump
before cutover. The other missing historical migration effects remain a separate audit.

## External blockers, explicitly separate

Host credentials, operator-confirmed backup/restoration and catalog, provider storage
inventories and invoices, licensing and legal terms, native translation and agronomic
review, labelled/consented field data, actual device/field tests and independent
peer review cannot be manufactured by a code change. Do not count these as completed or
use them to excuse unfinished engineering. No deployment, production mutation or
scientific acceptance is authorized by this queue alone.

## Continuation: scope, replay, calibrated offline inference and integrity

The following changes build on `f109c254c3c86a9c2a943a6ea53692f2152ef1e0`.
They are not a blanket closure of the 14 workstreams. The existing acceptance
criteria and original AG/COST IDs above remain authoritative.

| Workstream | Implemented in this continuation | Still open |
|---|---|---|
| Tenant and alert isolation | Match named alerts to the farmer's tenant in both visibility and projected farmer IDs. Outcome summaries and follow-ups share farmer scope; route centroid is scoped. Outcome INSERT rechecks farmer, visit and scanned image association. | Remaining routes, background jobs, global-admin policy and concurrent revocation audit. |
| Deployment safety | SHA-256 of the backup before and after the restore rehearsal; protected digest sidecar only after successful rehearsal. | Host-level deployment coordination, signed/immutable backup provenance, actual restore drill and measured RPO/RTO. |
| Database reconciliation | Read-only aggregate `scripts/lifecycle-integrity-preflight.sql` reports membership, manager, assignment, outcome-reference and basic catalog inconsistencies without exporting identifiers. | Execute against authorised actual clone; complete catalog/migration comparison and separately reviewed repairs. |
| Workflow durability | DELETE accepts a UUID `X-Workflow-Request-Key` with expected `X-Workflow-Version`; strict clients require both. Atomic, actor/role/tenant/ID/version-bound content-free tombstones support lost-response replay; stale/mismatched requests conflict. | Legacy client retirement, receipt retention, failover and broader workflow operations. |
| Privacy and retention | Embedding cache partitioned by authenticated actor (anonymous requests by correlation ID), with periodic TTL removal. | Physical provider/backup erasure, subject-targeted cache removal, rights and retention across all replicas, and review of background cache use. |
| Organisation lifecycle | Reconciliation inventory exposes conflicting user/membership/manager/assignment state; existing guarded approval and deactivation retained. | Explicit transfer/revocation/offboarding UI and safe reassignment policy; no automatic change to real affiliations. |
| Distributed resilience | Deletion retries serialize on unique transactional receipts; embedding cache remains capacity bounded. | Real multi-replica Redis/DB failover and cancellation/monitoring verification. |
| Scientific evidence | Quarantine accepts review/revocation/expiry status as well as tags, including normalized case. Sources retrieved are not claim verification; UI no longer uses a green verification shield for that badge. | Versioned claim registry, claim-to-source entailment, independent review, jurisdictional and multilingual evidence. |
| Data Foundry | Complete texture totals must be within five percentage points of 100%; reject inconsistent composition rather than normalizing it. Finite soil conversion factors required. | Licensed data, full lineage, market coverage and independent source reconciliation. |
| Offline intelligence | Validate manifest shape, SHA-256 model bytes (64 MiB limit), output labels and probability distribution; skipping online checks requires explicit crop-specific sample evidence (20 or more photos, matching training gate). Unverifiable models fall back to heuristic. | Signed manifest/package, real released model and frozen field corpus, low-end device and voice/language validation. |
| Cost optimization | Actor-scoped deduplication retains same-actor savings without cross-actor sharing. | Actual billing, distributed attribution and budget enforcement; no measured monetary saving claimed. |
| Outcome and learning | Require a visible farmer, validate visit/image references, and mark summaries observational rather than causal. | Consented data, duplicates/retention, selection bias, causal and experimental design, governed learning. |
| Maintainability/accessibility | Reuse shared scope and add accessible status for evidence notices, neutral source badge. | Screen-reader/keyboard testing across application, remaining type/component debt. |
| Documentation | This continuation records actual partial closure and remaining acceptance; new PostgreSQL scope regression is added to migration CI. | Exact-head hosted CI and external field/operational evidence. |

Verification in a disposable development environment: frontend edge model
suite (21 tests); backend scope, workflow, provider and policy regression
suites; real PostgreSQL workflow, artifact and alert/outcome fixtures; deployment
rehearsal mock suite (27 tests). PostgreSQL tests used synthetic fixtures and
selected migrated definitions, not a restored production backup. No deployment
or scientific validation is implied.
