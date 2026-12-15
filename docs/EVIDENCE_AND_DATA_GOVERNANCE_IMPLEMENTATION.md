# Evidence, data rights and decision continuity — implementation record

Status: implementation present on master and stage at the 2026-12-14 review baseline.
Feature activation, runtime configuration and scientific field validation remain separate
requirements. See REMEDIATION_REGISTER.md for acceptance gates.

## What the branch implements

### 1. Product-level data-rights registry

Migration: `20261212120000_data_source_policy_registry`.

The `data_source_policies` table stores a publisher/product version, exact licence and source URLs,
publisher permission reference, whether rights have been reviewed, permitted use categories, attribution,
restrictions, spatial decision scale, reviewer, review notes, expiry and lifecycle status. Records are
versioned; licence facts are immutable, and superseded/revoked versions are retained rather than deleted.

Admin API (under `/api/v1/data-source-policies`):
- `GET /policies`: list recorded product-level decisions.
- `POST /policies`: register a new version with the reviewer's attestation and evidence links.
- `POST /policies/:sourceId/revoke`: revoke current active versions without erasing history.

The API validates the record shape and saves the administrator's review. It does not automatically prove
that a publisher URL contains valid legal permission. A human administrator must verify the source terms,
intended commercial/service use, AI-training permission, storage and redistribution rights, attribution,
territory, expiry and third-party material. An absent, expired, revoked or unknown source is denied.
The resolver uses the latest registry row even when revoked, so an old static allow-list cannot silently
re-enable a source.

Built-in baseline decisions:
- CHIRPS v3 monthly Africa: CC BY 4.0, with attribution and modification notices; a 0.05° grid is regional
  context, not a local gauge or a plot-specific agronomic test.
- SoilGrids: CC BY 4.0, regional baseline only, not a farm soil test.
- NASA POWER: free use with the project's requested citation and notifications; gridded/modelled values
  are not local station observations.
- Copernicus Sentinel: the permission applies to Sentinel products under the Copernicus data policy, not
  automatically to every third-party item displayed in a portal.
- FAOSTAT and FAO FPMA/GIEWS commercial use remains denied unless the exact applicable permission is
  recorded and reviewed. Public access/download is not treated as blanket commercial permission.
- CABI, FAO publications, CGIAR/IITA, FEWS NET and WorldCereal remain blocked for persistent storage,
  model training or advisory grounding until the individual resource/product rights are entered.

The ingestion worker, RAG evidence builder, market-price service and cached price retrieval consult the
same registry. Scraped content is not made usable merely because it was fetched.

### 2. CHIRPS v3 monthly Africa raster extraction

The backend service samples publisher-hosted monthly Africa GeoTIFFs from the Climate Hazards Center
(UCSB), using GDAL and the official `data.chc.ucsb.edu` host. It is rate limited and cached. The endpoint is:

`GET /api/v1/soil/rainfall/chirps/monthly?lat={latitude}&lon={longitude}&month=YYYY-MM`

It validates coordinates against the Africa product coverage, rejects future months, checks advisory
licence rights, and returns a labelled `regional_estimate` or `unavailable`. It never manufactures a
rainfall value when a raster is missing or cannot be sampled. Resolution is explicitly disclosed as
0.05 degrees (about 5.5 km at the equator). Docker development and production stages install `gdal-bin`.
The source product is delayed: a month that has not yet been published returns unavailable, not zero.

### 3. Decision case and outcome continuity

Migration: `20261211100000_decision_cases`.

The `decision_cases`, `decision_events` and `decision_case_deletions` tables link one farm problem to
existing farmer, field, diagnosis, review, visit, recommendation-outcome and follow-up records. They do
not replace or duplicate the current farm/field/crop-cycle model. Case events are sequenced and hash-chained;
database triggers reject event mutation and write content-free deletion tombstones. Each API mutation
adds a global tamper-evident audit-chain anchor in the same transaction.

The feature-gated API is under `/api/v1/decision-cases`:
- open/list cases for a visible farmer;
- read a case timeline;
- append an observation or link an existing same-farmer record;
- ask for the next missing field observations;
- close a case with a recorded recommendation outcome and grade;
- abandon a case with a reason.

Access uses the existing farmer-scope policy. Mutations lock both the case and farmer row and re-check
scope/active status. Export and account/farmer erasure paths include case data; case event narratives
are deleted on erasure while content-free tombstones and the global audit chain preserve the fact of
deletion.

The API defaults to disabled: `DECISION_CASES_ENABLED=false`. Enable only after migration, Prisma,
PostgreSQL integrity, cross-tenant access, concurrent append, deletion and export tests pass.

### 4. Claim-level evidence and pre-delivery gate

The shared decision module separates source citations from support for a proposition. A high-impact
claim needs direct claim-specific links, permission to use those links, valid dates, matching jurisdiction,
at least two independent publishers and an authoritative/expert source; contradictions mark it contested.
A citation count or retrieval similarity cannot substitute for claim adjudication.

The chat and knowledge pipelines run a pre-delivery gate. For high-impact diagnoses/treatments/doses,
missing claim-level adjudication or unknown jurisdiction causes a safe response and a reviewer queue item,
rather than sending the generated prescription. Quarantine alerts escalate. The same guard runs for
extractive fallback and cached answers; cached text is rechecked against current source rights.

**Important current limitation:** no production claim-to-source adjudication catalogue is yet populated
from expert-reviewed claims. Live paths therefore pass no claim-evidence links and intentionally withhold
high-impact prescriptions. The module and gates are implemented; the expert evidence workflow/UI and
verified catalogue must still be built/populated before the system can safely make specific treatment
recommendations.

### 5. Next-best-observation workflow

An officer can record structured observations such as a field photo, symptom distribution, crop stage,
recent weather, soil test, planting/input history, lab result or extension visit. The next-observation
endpoint ranks missing checks using an explicit heuristic that considers information gain, impact, farmer
effort, urgency and actionability. Recorded facts are derived only from explicit case events, not from
natural-language mentions.

This index is a transparent triage heuristic, not a calibrated probability or validated value-of-information
estimate. It needs prospective evaluation with extension officers and farmers.

## Deployment sequence

1. Merge only after branch CI and code review pass.
2. Run Prisma validation and deploy all four migrations on a staging database with a rollback/backup plan:
   `20261211100000_decision_cases`, `20261212120000_data_source_policy_registry`,
   `20261213100000_diagnosis_validation_farm_diversity`, and
   `20261214100000_knowledge_content_origin`.
3. Build the backend image with `gdal-bin`; confirm `gdal_translate --version` in the deployed container.
4. Configure `DECISION_CASES_ENABLED=false` initially. Run the PostgreSQL integrity and data-rights suites.
5. Administrators must enter and review exact source/product rights and permissions. Do not copy generic
   licence statements into the registry without checking each publisher/product.
6. Verify CHIRPS extraction against independent known pixels and a local rain gauge before using it as
   advisory context. Preserve the source URL, month, grid resolution, retrieval time and missing-data state.
7. Enable the decision-case feature only after the access-control, concurrency, export and deletion suites
   pass. Pilot with a small officer group before wider rollout.

## What code cannot complete without external evidence

The branch cannot create field ground truth or legal permissions. Still required:
- a written rights decision for FAOSTAT/FPMA and all commercial datasets where terms are ambiguous;
- independent agronomist/laboratory-labelled disease cases with farm-, region- and time-separated test sets;
- a versioned crop/country regulatory source of truth, reviewed by local authorities or qualified agronomists;
- independent on-farm trials with comparison groups, measured harvests, intervention adherence and pre-registered analysis;
- consented farmer and farm data, data-owner agreements, and local-language review by native agronomists;
- a production claim catalogue and reviewer console that link each claim to the exact sources and validity scope;
- a complete Copernicus/WorldCereal product ingestion and ground-validation pipeline, not merely a source policy;
- an officer-facing case/observation UI and training programme.

A green software CI run would show that the code builds and passes its automated tests. It would not show
that a diagnosis is agronomically correct, that pesticide advice is locally authorised, or that yields
improve in real farms.
