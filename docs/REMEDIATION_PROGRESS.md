# AG-Extension — Remediation progress and evidence log

Source: [register](REMEDIATION_REGISTER.md) · [TODO checklist](REMEDIATION_TODO.md) · [PR #283](https://github.com/psalmprax/ag_extension_decision_support/pull/283).

## Baseline and verified history

Baseline stage 79c726435dbc026d554c8f77a09abb7b25986e47, same tracked tree as master 59571cbf7d96957aadeff70a98d4eb998bb64c19. The PR is draft, mergeable, unmerged; no production deployment or field data changes are evidenced.

| Date | Code revision | Work | Validation |
|---|---|---|---|
| 2026-12-14 | [630cbafe](https://github.com/psalmprax/ag_extension_decision_support/commit/630cbafe8771f68129054c4dc23846a0a552c7c1) | AG-002/006/007/008/016/017/031: initial safety, replay and documentation repairs | Backend timeout and monitoring script regression failed; no acceptance. |
| 2026-12-14 | [db3a3872](https://github.com/psalmprax/ag_extension_decision_support/commit/db3a38721ccbcccff7563b167873a06bb83bcb3a) | Corrected monitoring test contract; bounded review wait to 2s; truthful queued flag; added success/rejected/stalled tests | All four workflows passed; [CI/CD](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49193144524), [security](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49193144496), [quality](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49193144574), [web](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49193144558). Ten executed CI/CD jobs passed; stage-push gate skipped. |
| 2026-12-14 | [a7fe14f5](https://github.com/psalmprax/ag_extension_decision_support/commit/a7fe14f53f1f260c490afb40c6ee9a0faeab21fa) | AG-012/016/017: production scanning enforced, atomic Redis reservation/completion, operation/entity identity checks and new regression tests | Current code CI snapshot below; full acceptance pending. |

## Implemented subtasks (not entire findings)

- [x] AG-002: missing token/unexpected status causes explicit workflow failure; updated script tests passed at db3a3872.
- [x] AG-006: withheld candidate retained in staff review queue, not farmer message metadata; structured provenance and access/retention testing remain.
- [x] AG-007: bounded confirmation of review insert; successful/rejected/stalled tests passed at db3a3872. Transactional outbox and recovery remain.
- [x] AG-008: deny production source use when registry pool absent; regression test included in green db3a3872 baseline. Full rights-path and outage verification remain.
- [x] AG-016: fingerprint body/query, reject differing payload replays; regression test passed at db3a3872. New atomic implementation awaits its own CI.
- [x] AG-017: atomic Redis reservation/owner completion and operation/entity identity implemented at a7fe14f5; real dependency testing and transactional route migration remain.
- [x] AG-012: production rejects missing/unavailable scanner even if legacy fail-open configured; Compose default changed to false; regression tests added at a7fe14f5. Historical object inventory, direct access and actual scanner drill remain.
- [x] AG-031: initial register and stale design updates, now split detailed TODO and evidence ledger; documentation coverage audit remains.

Checked boxes here mean the named subtask was implemented or previously verified as described; they do not mean the whole finding is accepted. 31 original findings are tracked; 8 have documented implementation/documentation progress, 23 have no completed remediation subtask in this PR. No finding has been declared fully accepted against its end-to-end gates.

## Latest code CI snapshot (a7fe14f5, checked 2026-12-14)

| Workflow | Result at snapshot |
|---|---|
| [Modern web guidance](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49196807046) | Passed |
| [Cybersecurity audit](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49196806994) | Running; six jobs passed, Trivy running |
| [Quality Gates](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49196806972) | Running |
| [CI/CD](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49196806996) | Running; eight jobs passed, backend/frontend running, stage-push-only gate skipped |

Zero reported failures at this snapshot; not a current-head guarantee. This documentation commit will have its own revision and potentially new runs. Recheck exact head before claiming green.

## Next work in dependency order

1. Confirm latest CI; repair any failure without disabling checks.
2. AG-007/006: review outbox, atomic persistence, retries and restricted provenance.
3. AG-017/016: real Redis/Postgres integration, route-specific transactional writes, ambiguous response handling and legacy rollout.
4. AG-012: historical upload inventory and object access scan gates; verify deployment scanner.
5. AG-011/022: role separation and cross-tenant enforcement, onboarding.
6. AG-001/002/018/019/023: operational credential reconciliation, monitoring drill, load/failover, restore and cost evidence. These need operator access or decisions.
7. Update ledger/register; only then consider R2 gate. R2–R7 remain blocked.

## Progress entry template (append after each implementation and validation)

- Date / finding IDs:
- Exact commit and PR:
- Completed subtask and changed paths:
- Test commands / workflow and job links:
- Actual results (passed, failed, skipped, pending):
- Remaining risks / blockers:
- Next acceptance gate and decision (continue within stage / hold / accepted):

## 2026-12-14 — AG-012 follow-up

- Code commit: [c626a11b](https://github.com/psalmprax/ag_extension_decision_support/commit/c626a11b507a374eed8aba2f0ee1b890cb2f5b7b). Same PR #283; no deployment.
- Implemented: active file reads and attachment selection/listing require clean scan in production; media API responses are private/no-store; production upload results return the authenticated URL rather than configured public URL. Disable production direct-upload presign and confirmation until private staging and immutable promotion are implemented (existing signed PUTs could otherwise modify already-scanned bytes). Strict purge surfaces disk/cloud deletion errors to quarantine monitoring; skipped scanner replies no longer become clean.
- Changed paths under backend src: routes/upload.ts, services/{uploadAttachments,uploadService,objectStorageService,uploadRescan}.ts, tests objectStorage.test.ts, upload.spooling.test.ts, uploadAttachments.scan.test.ts.
- Regression cases added for non-clean and null scan state, clean access/cache headers, production presign/confirm rejection, attachment predicates, and strict deletion failure. Tests not executed locally; current-head CI pending.
- Prior documentation head 22d706bc: web guidance, cybersecurity and backend jobs passed, CI/CD frontend and Quality Gates still running at last check; no reported failure. This does not certify the new commit.
- Operational limitations: bucket/CDN exposure and old signed URLs cannot be revoked by this code alone; audit public access, purge CDN caches, inventory legacy direct uploads (including previously confirmed records), revoke/expire old write URLs and rescan before deployment. Review other media readers and static routes. Direct uploads temporarily unavailable in production; verify standard upload fallback and size limits. No object deletion, external credential change or production configuration change performed here. AG-012 remains open; AG-R1 remains active. All other finding counts unchanged.

## 2026-12-14 — AG-012 direct upload staging and integrity

### Prior head verification

All four workflows passed on 11f8edc48bade8f37f2aeceb793dda88da18d3c7: [web](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49198248023), [quality](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49198248022), [security](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49198248115), [CI/CD](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49198247999). Prior upload-gate code is CI verified, not production validated.

### New implementation

- Code revisions [eb03203e](https://github.com/psalmprax/ag_extension_decision_support/commit/eb03203e514f169f4fd7d0fab61ceb02bed22e0a), [5f69639e](https://github.com/psalmprax/ag_extension_decision_support/commit/5f69639e74d3be3c222db8830fb6598c57e826a1), [e1f532ad](https://github.com/psalmprax/ag_extension_decision_support/commit/e1f532ad496400f644615f864ef4c0cfdbfe1c8f); same PR #283.
- Added nullable unique direct_staging_key and a migration constraint preventing an active record from pointing at its client-writable staging key. Legacy direct keys cannot be confirmed. Signed PUT targets staging only and expires in 15 minutes; the pending reservation expires after one hour. No public staging URL is issued. Production staging remains off unless both explicit flags are enabled and no public storage URL is configured; flags are operator attestations, not verification of external storage policy.
- Fresh cloud GET bypasses local cache and rejects wrong response length/stream byte count; exact bytes must pass content signature and malware scan. New server-generated final key receives the scanned bytes (not a server-side copy of mutable staging). Compare-and-set activation updates final key, SHA-256 and clean scan state; repeated confirmation returns the existing result; competing loser removes only its own unused final key. Ambiguous DB outcomes do not delete potentially committed content.
- Production authenticated GET now checks the actual served bytes against recorded SHA-256, including historical clean records. Expired pending staged records are reclaimed by scheduled leader job after strict storage removal; failures retain quota and retry. Existing signed PUT may recreate staging until expiry, so bucket lifecycle is still mandatory.
- Changed paths: backend prisma schema and new migration, services/uploadService.ts and objectStorageService.ts, routes/upload.ts, index.ts, tests directUploadStaging.test.ts, objectStorage.test.ts and upload.spooling.test.ts, dashboard .env.example and docker-compose.yml.
- Tests added/reworked: reservation and 15-minute PUT, invalid lengths, public URL and production opt-in rejection, exact scanned bytes, clean-only activation, repeat confirmation, concurrent-loser path, ambiguous commit protection, expired cleanup success/failure, bounded fresh cloud stream, and changed-byte retrieval rejection. These are unit/mock tests, not actual S3 or concurrent DB integration. Current code CI pending; no local full suite run.
- Remaining acceptance: actual bucket access policy and staging-prefix lifecycle, previously issued URL expiration/revocation, historical inventory and re-scan, real S3/R2 plus PostgreSQL race/restart tests, transport timeouts and concurrency/resource limits, current farmer/tenant authorization recheck at confirm, orphan final key/legacy pending record reconciliation, quota concurrency and frontend retry/fallback behavior. Confirm deployment migration and rollback before enabling both flags. No production config, credentials or objects changed by these commits.
- AG-012 stays open; AG-R1 remains active. All other finding counts unchanged. Do not advance to AG-R2.

## 2026-12-14 — AG-012 scope, transport deadline and retry follow-up

- Code revisions [5a7b04ac](https://github.com/psalmprax/ag_extension_decision_support/commit/5a7b04ac9ed3f0e57ead813c7694ba1cdedee044) and [da861929](https://github.com/psalmprax/ag_extension_decision_support/commit/da861929a9da58c504c1a3fac8ccf6319891c805); same PR #283. Prior head f90932fe: cybersecurity and modern web guidance passed; backend and migration-replay jobs passed; frontend and Quality Gates still running at last check; no reported failures. Full prior or new-head CI acceptance not claimed.
- Direct upload SQL now checks active non-demo account, current role and tenant, active non-demo farmer and role-specific scope when issuing, reading or activating a reservation. Only explicitly designated system administrators may reserve across tenant boundaries; ordinary admins must be in the farmer's tenant. Recheck also at replay; the generic HTTP replay cache is bypassed for direct confirmation so it cannot return stale authorization results. This is a statement-level scope check, not a claim that every route or concurrently changing role/assignment is transactionally isolated. AG-011 remains open.
- Fresh staging GET has a 60-second abort/stream deadline and single bounded buffer. Client PUT has a 15-minute timeout. Confirmation returns compatible filename/mimetype DTO fields; frontend falls back to standard upload only for explicit unavailable presign, never for denied/ambiguous reservation or after confirmation begins. One ambiguous confirmation retry uses the same staging key; errors retain staging identity for caller recovery. No automatic cross-session recovery yet.
- Changed paths: backend services/uploadService.ts, objectStorageService.ts, routes/upload.ts, middleware/idempotencyMiddleware.ts, tests security.idempotency.test.ts, objectStorage.test.ts, directUploadStaging.postgres.integration.test.ts; frontend api/uploadService.ts and tests directUploadRetry.test.ts; .github/workflows/ci-cd.yml.
- Regression tests: stalled GET timeout, confirmation cache bypass, client fallback/retry boundaries; PostgreSQL integration uses a dedicated temporary schema, the actual staging migration and service SQL, with mocked cloud and scanner. Cases cover reassignment, tenant transfer, ordinary/system admin distinction, revocation after scan and competing confirmations/replay. Enabled via DIRECT_UPLOAD_TEST_DATABASE_URL on CI backend's PostgreSQL service. The new tests are not yet executed/verified in this environment; await CI.
- Remaining: real cloud/scanner integration and transport/write deadlines, private bucket/CDN and lifecycle policy, historical objects/old URL inventory, orphan final key/legacy pending cleanup, transactional quota and concurrency/resource limits, full scope across other upload readers, durable frontend recovery, migration/rollback and controlled deployment. Current checks do not establish linearizable revocation when permissions change simultaneously with the activation statement. Production direct upload remains default off. No external storage, production data or secrets changed.
- AG-012 remains open; AG-R1 remains active; later stages gated. Update this log again with exact current-head CI and actual acceptance evidence.

## 2026-12-14 — AG-012 CI regression repair

- Verified failure on 6471fc699172c0b0fc24aa52436605a1bc1392b8: [Modern web guidance run 49210060015](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49210060015/job/151387430731), Legacy platform scan, Fail on new findings. Exactly one modernization finding: js/error-cause at frontend src/api/uploadService.ts line 142, manually attached cause.
- Root-cause repair: strip raw transport error at API/UI boundary; keep safe recovery message and stagingKey only. Do not retain request configuration or signed request details. Extended frontend regression test to check absence of cause/config and no multipart fallback.
- Other workflows were queued/running during the inspection. No current-head full-suite verification or local test execution claimed. No code for quota or durable object reconciliation added in this batch: current CI regression takes precedence. AG-012/AG-R1 remain open. No external storage, credentials or production data changed.

## 2026-12-14 — AG-012 logical quota candidate

- Baseline f8fd3d3580a87265056b14a623be3b687efce2f1: modern web guidance, cybersecurity and quality workflows passed; CI/CD backend, migration, RAG, extension, Fallow, vulnerability and voice jobs passed. Backend log [151388380026](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49210317987/job/151388380026) reports 2,832 passing tests, 48 skipped, 291 passing suites; directUploadStaging.postgres.integration.test.ts passed. Frontend Playwright still running at last inspection. Do not treat this as full baseline acceptance.
- Candidate code [cd41a164](https://github.com/psalmprax/ag_extension_decision_support/commit/cd41a164438899aadb571f32fe454c12714f9c38): shared per-owner row lock and separate READ COMMITTED quota check within the same transaction as direct reservation or standard upload record insertion. Early check retained to avoid unnecessary scan/storage; authoritative check prevents concurrent committed non-exempt records from exceeding quota. No cloud I/O inside DB lock. Quota-exempt partner import behavior retained. Definite pre-insert rejection attempts strict storage removal; ambiguous insert/commit outcomes retain bytes for reconciliation rather than deleting potentially live media.
- Modified uploadService.ts, objectStorage.test.ts, dataGovernance.test.ts, directUploadStaging.test.ts and directUploadStaging.postgres.integration.test.ts. Added real-PostgreSQL contention tests at quota boundary, including two competing direct reservations synchronized after the initial quota check, and mixed standard/direct writers; regression for strict cleanup on authoritative quota refusal. Candidate not locally executed; no CI claim for this code.
- Limitations: logical committed-record quota is not physical cloud capacity. Standard object writes still occur before the authoritative record insertion; rejected, failed or ambiguous writes can leave temporary/orphan bytes. Explicit quota exemptions, other independent writers or mixed-version deployments must be audited; durable orphan reconciliation, physical resource/concurrency budgets, actual external storage and production rollout remain open. No new stage promotion.
- Candidate prepared without moving the PR head while existing CI remained active. Publish only after verifying unchanged baseline head and all four baseline workflows succeeded; if baseline fails, repair it first and rebase/review this candidate. Record the subsequent candidate CI result separately.

### Quota candidate review — 2026-12-14

- Reviewed the candidate diff from f8fd3d35 to 379ba266. Strengthened the mixed direct/standard PostgreSQL test with a barrier after both early quota checks, asserting one quota-specific rejection, exact recorded quota and removal of the standard writer's unused object when it loses. This prevents a false-positive sequential test. Not executed yet.
- Checked repository code-search matches for upload_records insertions and reviewed the matching production services. The examined non-upload-service paths did not contain another literal INSERT into upload_records. This is a targeted source audit, not a proof of all ORM, migration or external writers. Found the existing farmer-erasure path marks active records deleted before object purge; a failed purge can leave physical bytes outside the logical quota. Durable physical-object reconciliation and erasure verification remain open; do not infer physical quota compliance from the logical test.
- Baseline CI still had three successful workflows and Playwright active at inspection. Candidate remains detached pending the unchanged baseline's full CI; do not create another PR or cancel ongoing validation.

## 2026-12-14 — AG-012 farmer-upload erasure retry candidate

- Code commit [22874f99](https://github.com/psalmprax/ag_extension_decision_support/commit/22874f99742beca37c75cb6fa7e68fdf7703d612) and follow-up farmer-lock hardening; builds on detached quota candidate d7a25f0f. No production or PR-head change at preparation.
- New upload_records purge_attempted_at and purge_confirmed_at fields (migration 20261219100000_upload_erasure_retry) distinguish logical erasure from acknowledged app-managed removal. Farmer anonymisation transaction also marks affected upload rows deletion_pending, including historical deleted rows lacking purge acknowledgement when the erasure is requested again. Pending rows remain non-readable via active-only routes and count in the logical quota. Only after strict final/staging removal does the worker CAS to deleted and record acknowledgement. A failed object purge or failed completion update leaves a retryable record; periodic leader worker retries least recently attempted eligible rows. Recently issued staging keys are deferred for one hour; real lifecycle and long-running signed PUT controls still required. Endpoint returns 202/deletion_pending while outstanding, rather than claiming deletion; audit event distinguishes pending/completed app-managed purges. Stale rescan writes cannot overwrite deletion_pending. Both standard and direct reservation paths lock active farmer row in quota transaction to serialize linked record creation against anonymisation. No external storage I/O during the database lock.
- Tests added/reworked: dataRights.erase, uploadErasure, uploadRescan, objectStorage and directUploadStaging.postgres.integration. Cover failed removal, truthful pending response, dual-key purge, retry, deferred staging, stale-state predicates and post-anonymisation insertion refusal. All candidate tests remain unexecuted here. Changed backend schema/migration, services/uploadErasure.ts, uploadService.ts, uploadRescan.ts, routes/dataRights.ts, index.ts, and related tests.
- Scope and blockers: retry state lives in upload_records and does not survive account cascade/hard deletion; independent durable orphan/deletion ledger still required. This acknowledges deletion from configured app storage only, not verified provider version/replica/cache/backup erasure. Previously issued legacy URLs, historical orphan inventory, all secondary media readers, other account/tenant deletion paths, physical resource caps and provider policy remain open. Farmer notes/chat erasure and audit consistency outside the upload transaction still need review; no blanket GDPR compliance claim. Real PostgreSQL and provider tests, frontend handling of 202, operational queue monitoring, transport deletion deadlines and deployment acceptance required. Stage gate stays closed.

## 2026-12-14 — AG-012 independent hard-deletion ledger candidate

- Previous baseline f8fd3d35 passed all four workflows before publishing 78812183. On 78812183, Modern Web Guidance passed; other workflows remained queued/running at inspection. No current-head full CI acceptance claimed.
- Candidate [1eba91f9](https://github.com/psalmprax/ag_extension_decision_support/commit/1eba91f973ad037a0b9549b8d3855c0af600215f) and follow-up claim hardening: add upload_deletion_jobs (no FK to account, farmer or upload) and AFTER DELETE trigger, capturing opaque final/staging keys in the same transaction as record deletion, including account FK cascades. Recent keys defer for one hour. Rollback of source deletion also rolls back the job. A scheduled leader worker claims eligible jobs with a retry interval, checks for existing record references, rejects malformed keys, strictly purges unique keys and removes the job only after acknowledged removal with matching attempt generation. Cloud DeleteObject uses a 30-second abort deadline. Current account must be active when either upload path takes the quota lock. No changes to account anonymisation/retention policy.
- Paths: backend prisma schema, migration 20261220100000_upload_deletion_ledger, services/uploadDeletionLedger.ts, uploadService.ts, objectStorageService.ts, index.ts; tests uploadDeletionLedger.test.ts and uploadDeletionLedger.postgres.integration.test.ts. Cases cover owner cascade, rollback, retry, deferred keys, referenced/malformed key refusal, claim contention, superseded claim, partial purge. Real PostgreSQL tests use existing DIRECT_UPLOAD_TEST_DATABASE_URL CI setting and mock cloud transport. New tests not executed locally, current candidate CI pending.
- Limitations: this is a hard-deletion capture/retry queue, not full orphan discovery or physical quota enforcement. Account self-erasure currently anonymises instead of deleting the account; its media retention policy and other personal content paths require review. The ledger does not track objects written before any record existed, ambiguous promotion losers, historical already-missing records, TRUNCATE/disabled triggers, or provider versions, replicas, backups and CDN. Key-reuse prevention relies on existing server-generated random identity; reference lookup alone is not a linearizable guard against arbitrary external writers. No real cloud policy or object deletion verified; queue age, retention and failure monitoring remain needed. Keep production staging default disabled. AG-012 and AG-R1 remain open.
- Candidate prepared without moving PR head during outstanding baseline CI. Publish only after verifying full green baseline (or repair failures first); subsequent candidate CI must be separately recorded.

### Deletion ledger candidate review — 2026-12-14

- Verified backend job [151397245124](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49213122424/job/151397245124) on active head 7881218313b7531926574514dbc9550889079ec1: 2,840 tests passed, 48 skipped, 292 suites passed, zero failures in the main backend suite. The separate two-test suite passed as well. directUploadStaging.postgres.integration, directUploadStaging, dataRights.erase and uploadErasure suites passed. This validates the tested quota and erasure paths, not cloud rollout. Other workflows still pending/running at inspection.
- Reviewed detached ledger candidate 63923b9a. Removed silent ON CONFLICT DO NOTHING on deletion capture: a duplicate upload identity must abort the deletion transaction rather than discard potentially different object keys. Added actual PostgreSQL regression for duplicate-identity conflict, surviving new record and preserved prior intent. This is fail-closed capture, not a global key non-reuse guarantee. Candidate tests not yet run. Full CI and production acceptance remain gated.
