# Agricultural data governance and ingestion

## Implementation status

This document describes the feature branch \`feat/ag-data-foundry-decision-cases\`. The branch is not production deployment. It adds a PostgreSQL registry, licence-review history, ingestion runs and provenance-stamped point-data records.

## Source permission model

Every registered source has distinct permissions for:
- commercial service use;
- AI model training;
- redistribution.

The default state is \`review_required\`, disabled. Ingestion for the commercial service requires the source to be enabled, licence-reviewed and explicitly cleared for commercial use. Training and redistribution require their own explicit permissions. An API being publicly reachable is not a permission grant.

Licence decisions are recorded in an append-only history table. Source entries currently seed:
- NASA POWER and SoilGrids as initial point-data providers, disabled until an administrator records a licence review;
- CHIRPS and Copernicus Sentinel as catalogued sources without direct point-ingestion adapters;
- FAOSTAT, WorldCereal and CABI PlantwisePlus as disabled pending dataset-specific legal review.

FAOSTAT must remain disabled until the applicable database terms and the intended commercial-service and model-training uses are explicitly reviewed. WorldCereal contributions require per-dataset licence review. CABI publication/API rights must be checked before bulk ingestion, embedding, commercial reuse or training.

## Shipped ingestion adapters

The current API implements point ingestion for:
- \`nasa-power\`: daily agroclimate readings for a supplied point and date range;
- \`soilgrids\`: a 250 m modelled soil baseline for a supplied point.

Admin API:
- \`GET /api/v1/agricultural-data/sources\`
- \`POST /api/v1/agricultural-data/sources/:sourceKey/license-reviews\`
- \`POST /api/v1/agricultural-data/ingestions\`
- \`GET /api/v1/agricultural-data/ingestions\`

The ingestion endpoint accepts only NASA POWER and SoilGrids, and their source entries are disabled until an administrator records a licence review and enables them. CHIRPS, Copernicus and WorldCereal are catalogue entries, not working ingestion pipelines. No claim is made that their datasets are presently being downloaded or used.

Each run records source, input coordinates, country/region/crop context, received/stored/rejected counts and failures. Records contain a licence snapshot, data-kind, observation/period information, status and stable idempotency key. NASA POWER and SoilGrids values are marked \`modelled\`, not field-measured. All records have \`grounding_allowed=false\`; the ingestion service does not silently promote them into RAG or model training.

## Field observations and image datasets

Field photographs continue to use the existing upload and diagnosis-test image pipeline. Dataset provenance can then be submitted through:
- \`POST /api/v1/diagnosis-tests/images/:id/provenance\`
- \`POST /api/v1/diagnosis-tests/images/:id/provenance/review\`
- \`GET /api/v1/diagnosis-tests/datasets/summary\`
- \`GET /api/v1/diagnosis-tests/datasets/training-manifest\`

Field-collected photos require a farmer link and an active \`data_consents\` record with purpose \`agricultural_ai_dataset_use\`. Partner-provided data require a documented permission reference. Public datasets require an explicit licence URL and a not-required consent declaration. Withdrawn or unknown consent is not eligible.

A submitter or original labeller cannot approve their own asset. A manager/admin review must record the accepted label, review method, qualification and evidence reference. The API records the qualification supplied by the reviewer; it does not independently verify professional credentials. A human data-governance owner must validate that process and credentials.

Farmer consent is checked again when evaluation/training manifests are assembled and before evaluation. Withdrawal updates related assets to ineligible and invalidates their stored class aggregate. Farmer and account exports include case records; erasure deletes case narratives and their events while leaving a minimal case-deletion receipt.

## Data quality rules

Preserve:
- the provider's source and dataset version;
- source retrieval/observation time separately;
- coordinate, spatial resolution and units;
- whether a value was measured, modelled, estimated or reported;
- original licence and attribution;
- farmer, field, crop, variety and crop stage where consented and available;
- device and capture metadata for photographs;
- expert annotation and independent confirmation method.

Do not treat:
- SoilGrids as a laboratory soil test;
- NASA POWER gridded estimates as a farm weather station;
- a satellite index as a confirmed crop diagnosis;
- an AI prediction as an expert-confirmed disease;
- a source document's publication as evidence that every claim in it is correct.

## Known limitations and required external work

This code does not create partner contracts, buy rights, collect field photos, pay annotators or run laboratory analysis. It provides controlled structures and API workflows for those activities. The pilot country/crop, partner, independent evaluator, consent wording and field protocols still need to be agreed. A dataset must not be represented as commercially cleared simply because it appears in the source registry.
