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
