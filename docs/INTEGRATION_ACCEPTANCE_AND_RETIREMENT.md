# Integration acceptance and branch retirement

## Current release boundary

This register supersedes progress wording that could be read as final acceptance. The intended permanent branches remain `master` and `stage`. No stage/master deployment, production evidence insertion, media deletion, training or external provider fetch was performed in preparing the candidate.

- Remediation PR #283, exact head `e4d6ad3b1fc66393e0cb007382dde966d9e2fd0e`: all four workflows passed, 2,879 backend tests passed and 48 skipped. Thirteen code findings formally resolved. Legacy quota recovery and in-flight signed PUT quiescence remain open pending actual operational evidence.
- Data Foundry PR #286: draft. The previous head `af0b1784b672f53c1ed4418d72c72eaa995ecca8` passed migration replay and actual PostgreSQL dataset/provenance/evaluation tests; 2,898 backend tests passed, 48 skipped and three AIHubMix response-model fixtures failed. Subsequent commits repair those fixtures and add provider retrieval, training candidate manifest and run reporting. They require a new exact-head CI run and review.
- `.github/workflows/deploy-all.yml` deploys on a stage push. A merge to stage is therefore a deployment action, not merely branch housekeeping. No automatic merge while operational gates are unaccepted.

## Reconciliation of original Data Foundry branch

Original feature head `1923e0212283b25c79d88f48798cd537322f16ec` remains intact. Its 29 changed paths are grouped by their disposition rather than blindly cherry-picked.

| Original paths / area | Candidate disposition |
| --- | --- |
| 2 old migrations, Prisma schema | Replaced by forward migrations using current reviewed policy, immutable artifact, dataset asset and evaluation models; avoid conflicting decision case schemas. |
| Source policy/ingestion services, agriculturalData route, app wiring | Recovered under current data-source-policies routes; exact reviewed version and current system-admin checks, bounded fresh fetch, no auto grounding, no second licence authority. |
| DatasetPolicy and datasetProvenance services, diagnosis routes/testSet/evaluate/gate | Recovered through reviewed asset and immutable manifest design; separate train metadata and test eligibility; no photo export. |
| SourcePolicy, datasetPolicy, diagnosisTests tests | Superseded by typed input, real PostgreSQL policy, dataset, manifest, and provider adapter regressions; require fresh pass. |
| Decision case policy/route/tests | Keep stage's scoped transaction-locked event lifecycle and existing PostgreSQL/route/frontend tests. It has dedicated outcome and abandonment endpoints and evidence linkage, not the older permissive generic transition function. |
| account/dataRights/auditChain | Retain stage's existing export/erasure and hash-chain design; new FK/eligibility triggers apply to admitted dataset versions. Retention and deletion of historical derived copies need independent policy. |
| README and feature/governance/design documents | Preserve truthful versioned progress in this register and REMEDIATION_PROGRESS.md. Do not copy stale endpoint names or claims of deployment. |

This maps the original feature families but is not yet a signed acceptance of every old path or API compatibility. Old API names are not promised as aliases. Original branch may be retired only after final functional comparison, green consolidated stage and human acceptance.

## Operator gates (must not be simulated)

1. Rehearse all migrations against an authorized disposable database clone and verify recovery/backups. With old writers still present, disable direct signing and inventory every active signer, storage principal, gateway, replica and worker. Do not assume one-hour expiry or a successful HEAD/delete proves that no in-flight PUT can finish.
2. Run `psql -X -v ON_ERROR_STOP=1 -f scripts/upload-reconciliation-inventory.sql` using an already configured read-only connection to the migrated clone. The script emits aggregate counts only. Missing schema/timeout is a failed audit. The application inventory does not enumerate provider objects, remote versions or historical untracked keys.
3. For each real storage backend/namespace, obtain documented irreversible write fencing/draining evidence and validate with non-production test keys. Include old URLs, concurrent started requests, retry clients, replicas and any remaining direct writer. For ambiguous final-object intents also independently verify exclusive application ownership or absence. An operator must review exact key identity, evidence timestamp and evidence reference. Never seed the barrier table with fabricated or blanket attestations. Verify application runtime cannot create/modify operator evidence; isolate migration and evidence privileges. No evidence insertion is automated in this register.
4. Compare provider inventories, local legacy caches, backup/versioning/replication retention and the application queues. Reconcile only confirmed application-owned objects using the implemented guarded workers. Confirm quota and deletion states after retry. Any surviving or unverified physical copy remains a separate erasure obligation.
5. Before enabling automatic provider retrieval, approve the actual product release, source terms, access and commercial storage rights. NASA POWER response hashing establishes retrieved bytes, not independent product version. SoilGrids REST was reported paused by ISRIC; keep disabled until restoration and actual contracts verified.
6. Before external diagnosis evaluation, enumerate every configured processor and fallback, verify consent wording, processor agreements, lawful transfer and retention/deletion obligations. Model identifiers are provider declarations. Keep evaluation and metadata training manifest flags false until reviewed. No field efficacy is established by CI.
7. Adopt a documented retention schedule and lawful basis for immutable split-binding hashes, evaluation commitments, source artifacts, licence snapshots and logs. A hash can remain pseudonymous. Erasure of an asset invalidates old runs; it does not prove provider model unlearning, backup erasure or downstream recipient deletion. Do not add a blanket deletion policy without owner approval and verified record dependencies.

## Final merge and retirement sequence

PR #283 is closed, unmerged, and superseded by consolidated draft PR #286; its exact head is retained in the candidate ancestry at 2295f99c. All former #283 operational gates remain applicable to #286. Accept only the exact current #286 head after fresh CI, independent review, actual operator pre-merge backup/restore and migration preflight evidence, and all applicable source/dataset/retention gates. Do not merge #283 separately. After authorized #286 integration, verify stage push CI and deployment health, then retire only reconciled branches with current-head checks and preserved commit/PR references. Never delete master or stage, or unmerged useful work. This register does not authorize or execute deployment or deletion.

## Sources used for provider adapter decisions

- NASA POWER daily API: https://power.larc.nasa.gov/docs/services/api/temporal/daily/
- NASA POWER temporal data services and resolution: https://power.larc.nasa.gov/docs/services/
- ISRIC SoilGrids service status: https://isric.org/explore/soilgrids/
- ISRIC conversion factors: https://docs.isric.org/globaldata/soilgrids/SoilGrids_faqs_01.html

## Production evidence privilege gate (candidate)

The consolidated candidate now checks the actual SQL session's evidence-table privileges before production direct signing/confirmation, and in the evidence-dependent cleanup predicates themselves. A privileged runtime cannot consume a barrier row merely because its timestamp looks valid. Normal cleanup without a client-write barrier is not disabled. Both current_user and session_user and their reachable roles are checked; the test/development path retains explicit fixture behavior. This is a conservative runtime tripwire, not complete database privilege attestation (e.g. SECURITY DEFINER functions, privileged extension code, other connections and infrastructure control still need review). Provision a genuinely independent role and verify provider fencing before production activation. No live role changes were made.
