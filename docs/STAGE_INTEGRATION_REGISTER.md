# Stage integration register

Snapshot: 2026-12-14. Repository: psalmprax/ag_extension_decision_support. Integration baseline: `79c726435dbc026d554c8f77a09abb7b25986e47`. The user requires limitations addressed and validated before advancing; preserve a single consolidated remediation PR while active. Refresh every branch HEAD, PR status and actual content before integration. A divergent history is not proof of missing code; a mergeable flag is not an acceptance decision.

## Complete branch inventory (before attaching the prepared candidate)

| Branch | Audited HEAD | Ahead | Behind | Disposition |
|---|---|---:|---:|---|
| `ag-extension-evidence-loop-stage` | `1c06160e535bc5337d505135b6ffc9c321ea61ff` | 0 | 232 | Already ancestor of stage |
| `claude/access-safety` | `5c3c161ff3906b0882d5b42408543031c7fb71e0` | 0 | 25 | Already ancestor of stage |
| `claude/backup-safety` | `ae50b4bd9ca00ea606bc0eade3b2238b08186c09` | 0 | 24 | Already ancestor of stage |
| `claude/base-image-cves` | `6e7a19f3ec0b5c989f87036327bb5583de36144a` | 0 | 56 | Already ancestor of stage |
| `claude/dashboard-empty-states` | `14b35cd8f3bcaaa6dff02329feeec73a4f3bd63f` | 0 | 24 | Already ancestor of stage |
| `claude/review-239-fixes` | `eafdc193b6dc8a38ce5a7cc1c37d4089544497b2` | 0 | 30 | Already ancestor of stage |
| `claude/seed-demo-flags` | `ca1cb9d1585bb27dcaf4063d6fe64321457c1bbe` | 0 | 27 | Already ancestor of stage |
| `claude/stage-journey-copy` | `5be09839d0c752e287833cc71bc9b446e2e9212d` | 0 | 63 | Already ancestor of stage |
| `claude/tele-call-link` | `9fb3ad5eb606639eef2a340c8a8e6bf3b14fdd87` | 0 | 59 | Already ancestor of stage |
| `claude/tts-training-kit` | `7010ee8e02d07cfa6346322ec11a6d14e12cf2c7` | 11 | 58 | Equivalent changes integrated; superseded |
| `codex/ag-extension-evidence-decision-layer-20261206` | `5483c1f1affde7b70df6d80f783ea0e03880c44d` | 0 | 144 | Already ancestor of stage |
| `codex/ag-extension-remediation-20261214` | `7881218313b7531926574514dbc9550889079ec1` | 19 | 0 | PR #283; complete validation before merge |
| `codex/agricultural-intelligence-foundation` | `1c06160e535bc5337d505135b6ffc9c321ea61ff` | 0 | 232 | Already ancestor of stage |
| `copilot/fix-code-for-review-comments` | `7c719f310ad2825cda679ef66f768428537f7d0e` | 0 | 671 | Already ancestor of stage |
| `copilot/research-compare-stage-master-branches` | `1baf244a35241a5bf233da35501296c3a2034be0` | 0 | 890 | Already ancestor of stage |
| `copilot/resolve-merge-conflicts-pr-111` | `7cba6c9bdd28166d9e5ed60ee3b4c03a9af21143` | 0 | 848 | Already ancestor of stage |
| `feat/ag-data-foundry-decision-cases` | `1923e0212283b25c79d88f48798cd537322f16ec` | 15 | 232 | Reconcile missing and overlapping changes; no blind merge |
| `feature/evidence-decision-closure` | `1c06160e535bc5337d505135b6ffc9c321ea61ff` | 0 | 232 | Already ancestor of stage |
| `master` | `59571cbf7d96957aadeff70a98d4eb998bb64c19` | 14 | 0 | Same tree; no source merge needed |
| `stage` | `79c726435dbc026d554c8f77a09abb7b25986e47` | 0 | 0 | Integration target |

## Integration queue

1. `codex/ag-extension-remediation-20261214` — [PR #283](https://github.com/psalmprax/ag_extension_decision_support/pull/283), audited head `7881218313b7531926574514dbc9550889079ec1`. All four workflows passed on that exact head (runs 49213122417, 49213122409, 49213122433, 49213122424). Prepared candidate `7d49af40bf047ae94bc9e0b654ccb6054ca3ae38` includes independent deletion ledger, key retirement, conditional creation and regression tests; candidate itself is unvalidated. Attach the candidate and this register to the existing PR only after verifying the baseline; recheck all CI on the new head. Do not mark AG-R1 accepted solely because CI passes: outstanding research, deployment and operational gates remain.
2. `feat/ag-data-foundry-decision-cases` — `1923e0212283b25c79d88f48798cd537322f16ec`, 15 commits ahead / 232 behind, 29 merge-base changed files, no associated PR found. Must reconcile against current stage and remediation changes. Compare semantically, preserve newer safety and evidence controls, review schemas and migration dependencies, and port only missing compatible work. Do not raw-merge stale code. Missing-path candidates include agricultural data foundation and model-scoped evaluation migrations, agriculturalData route, data ingestion/source policy, decision-case policy, dataset policy/provenance, related tests and governance/evaluation documents. Some functions may already exist under other paths; missing file is not proof of missing capability. Require real PostgreSQL, privacy/consent, evidence, data-rights and case verification regressions. Integrate foundation prerequisites within the gated roadmap; no separate PR while #283 is active unless user changes the consolidation policy.

## Exclusions and evidence

- `claude/tts-training-kit` diverged (11 commits ahead, 58 behind). Closed unmerged PR #236 does not mean work is absent: stage contains all 11 matching commit subjects in equivalent sequence, including `898128af` through `7e76c7cc`. All 11 changed files under scripts/ml/tts have identical blobs to stage's equivalent commit `7e76c7cc`; the voice-training CI job is also present and matches. Later stage commits `b7152b5a`, `4a0c2f50`, `a798fee0` and `eafdc193` add fixes. Do not merge this older branch or roll back later changes. Full workflow file differs due to other changes; retain stage workflow.
- 15 feature branches are ancestors of stage with zero ahead commits. No merge required.
- `master` is 14 commits ahead in history but has zero changed files relative to stage; no back-merge needed for this snapshot.
- Detached candidate lineage must be carried forward before any merge. Do not lose candidate `7d49af40bf047ae94bc9e0b654ccb6054ca3ae38` (parent of this documentation commit).

## Closure checklist

- [ ] Verify current exact head of #283, all required CI, relevant limitations and review before merge to stage.
- [ ] Reconcile the data-foundry branch capability by capability against latest stage and current remediation, retaining newer controls.
- [ ] Record each disposition (ported, already equivalent, superseded, rejected with reason), tests and commit provenance; do not silently discard unique work.
- [ ] Re-audit all live branches and open PRs against updated stage; verify master/stage release relationship separately.
- [ ] No destructive branch cleanup, stage/master merge, or production deployment without the appropriate authorization and acceptance checks.

## 2026-12-14 — external review follow-up and consolidation

- Reviewed SHA `dae75ca3e41ddf4336f43993538aaea39749892a`: Modern web guidance 49395002118 and cybersecurity 49395002158 succeeded; CI/CD 49395002351 and Quality Gates 49395002174 were cancelled. Passing migration/backend steps do not imply successful whole workflows.
- Comprehensive candidate `2f270ee8a0edcf3005df79f6db462fbafc0b7170` on PR #286: 109 ahead/0 behind stage `79c726435dbc026d554c8f77a09abb7b25986e47`, 181 changed paths, 21 new Prisma migrations. Exact-head modern guidance 49400995469 passed when checked; Quality Gates 49400995500, CI/CD 49400995481 and security 49400995542 were running. No green acceptance transferred to a successor commit.
- PR #283 head `e4d6ad3b1fc66393e0cb007382dde966d9e2fd0e` is one commit outside the comprehensive candidate lineage. Inspected that commit's only code change: governance test fixture; both heads have identical test blob `b4fbcc22d8be6da1a4fff8dbad6cb96926c2027e`. Preserve its history as second parent and its evidence below. PR #286 is the intended consolidated candidate; no stage promotion.
- Recovered historical #283 record: Quality Gates run 49276995783 on 3f0d9482 compiled successfully; backend suite 2,856 passed, one failed, 70 skipped. The failure was an obsolete dataGovernance mock missing durable-intent query results. Fixture updated to exercise reservation, write acknowledgement, activation and retirement ordering. No production checks or tests disabled. Four exact-head workflows on e4d6ad3 succeeded (49277968028, 49277968186, 49277967965, 49277967993).
- Backup safety: automatic stage deploy lacked the production pre-deploy dump guard; add the existing private, completion-checked, fail-closed dump before extension DDL and backend recreation, and guard manual stage safe deploy before its cutover. Automatic stage deploy refuses a non-stage ref and a remote/checked-out revision different from the tested workflow SHA. Missing or unavailable DB requires operator bootstrap/recovery, not a silent bypass. Added three static regression cases. Fresh CI and actual host backup/restore evidence required; no host command executed here. Snapshot is not a full point-in-time recovery plan, and a pre-merge backup remains an operator prerequisite.
- Soil migration `20270106100000_reconcile_soil_foreign_keys` has a five-second lock timeout, transaction, catalog validation and equivalent duplicate-only removal. Do not force migration resolution on unexpected constraints. Operator must inspect actual catalog, verify fresh backup and restore drill, and record approval before stage merge. No historic migration changed.
- Locale audit comparing stage with the candidate: English and Luganda both contain 3,673 leaf keys; no missing Luganda keys. Exact English-equal Luganda entries increased from 231 to 245; all 14 added advisory recovery strings match English. Exact equality is an inventory signal, not proof all matching terms are untranslated. Native review remains required; no translation is represented as approved. Keys: advisory_recovery_title, advisory_recovery_description, advisory_recovery_refresh, advisory_recovery_retry, advisory_recovery_loading, advisory_recovery_load_error, advisory_recovery_pending, advisory_recovery_due, advisory_recovery_dead, advisory_recovery_exhausted, advisory_recovery_oldest, advisory_recovery_no_pending, advisory_recovery_requeued, advisory_recovery_uncertain. Preserve {date}, {count}, retry limits and the distinction between requeued and delivered. No language coverage claim.
- Old feature branch `feat/ag-data-foundry-decision-cases` remains at `1923e0212283b25c79d88f48798cd537322f16ec` (15 ahead, 232 behind stage). Do not raw merge. Mark retirement candidate only; archive after disposition of unique changes and authorized cleanup. No deletion performed.


- 2026-12-15 user-requested handover: [IMPLEMENTATION_HANDOVER.md](IMPLEMENTATION_HANDOVER.md) consolidates all 31 original requirements, implemented subtasks, remaining work, acceptance and external dependencies; COST remains deferred. f050ff22 CI failed 39 tests in three suites. Corrected locked-user test fixtures, atomic DELETE rollback expectation, legacy create tenant assertion, and route inventory. Includes 400ea624 prepared audit candidate. Publish to existing PR and recheck exact head; no stage merge or continuation branch until required gates satisfied. Planned sole continuation branch codex/ag-remediation-continuation from actual merged stage SHA.

- 2026-12-15 exact-head 55faef61: migration replay/schema parity and SQL check completed (834 statements: 807 prepared, 27 dynamic shapes skipped); [migrated DB regression step](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220767/job/152271985016) passed 85 tests in five suites, including organisation configuration, membership approval hash-chain/rollback/concurrency and shared cache. Directory suite failed to load because migration job had not generated @/shared-api/countries. [Quality Gates](https://github.com/psalmprax/ag_extension_decision_support/actions/runs/49465220764/job/152271880531) stopped on unused _hash binding in the new concurrent approval test. Correction adds shared:sync before the explicit migrated database regression step and uses the hash to assert exactly one post-commit revocation publication. No suppressed checks, no test removal, no new feature scope. Fresh exact-head CI still required; no stage merge or continuation branch created. Operator backup/restore, soil preflight and independent review remain separate gates.
