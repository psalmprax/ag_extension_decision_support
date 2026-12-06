# Diagnosis dataset governance and evaluation

## Implementation status

The feature branch \`feat/ag-data-foundry-decision-cases\` adds provenance, permission, annotation, split and evaluation controls. It has not yet been merged or run against a production-labelled field dataset.

## Dataset lifecycle

1. An existing active upload is linked to a diagnosis-test image with crop and candidate label.
2. A dataset asset records dataset key, source type, licence, commercial/evaluation/training/redistribution permissions, consent reference, country, region, coordinates, capture time, growth stage, device and split.
3. The original labeller or an authorised manager submits provenance.
4. A different manager/admin reviews the item. Approval requires a confirmed label, review method, reviewer qualification and evidence reference. Rejections remain out of all eligible datasets.
5. The accepted annotation and asset licence/consent determine whether the item can be used for training or held-out evaluation.
6. A run records its exact model identity and SHA-256 dataset-version snapshot.

## Consent and licence

Field-collected photos require a matching active consent record with purpose \`agricultural_ai_dataset_use\`. The consent is checked again during review and when the data are assembled for training/evaluation. A withdrawal makes associated assets ineligible and invalidates their class-status aggregates.

Public datasets require a dataset-specific licence URL and explicit commercial-use permission. Partner-provided datasets require a documented agreement/permission reference. Commercial use, evaluation, model training and redistribution are separate permissions.

The training manifest returns only approved, commercially cleared, consent-eligible, expert-annotated assets in the train split that also have model-training permission.

## Split discipline

Assets have \`train\`, \`validation\`, \`test\` or \`unassigned\` splits. A database trigger prevents images linked to the same farmer from being assigned to different splits. Approved asset splits cannot be silently changed.

The evaluation runner only reads the approved test split, requires an accepted annotation and checks current consent. The default release gate for a crop/problem class requires:
- at least 300 held-out photos;
- at least 30 distinct farmer/dataset units;
- a Wilson 95% lower confidence bound of at least the configured threshold (default 85%);
- a test run for the exact provider/model that generated the prediction.

The thresholds are configurable and are screening criteria, not proof of deployment-wide accuracy. Results should additionally be reported per crop, problem, country, season, device and collection source with confidence intervals and failure analysis. A public dataset grouped under a single dataset key contributes one independent unit, not hundreds of farms.

## APIs

- \`POST /api/v1/diagnosis-tests/images/:id/provenance\`
- \`POST /api/v1/diagnosis-tests/images/:id/provenance/review\`
- \`GET /api/v1/diagnosis-tests/datasets/summary\`
- \`GET /api/v1/diagnosis-tests/datasets/training-manifest\`
- \`GET /api/v1/diagnosis-tests/runs/:id/report\`

These are API-only at present; a dedicated reviewer interface is not yet supplied.

## What this does not prove

A model passing the test split proves performance only on that versioned test dataset. It does not prove that the model improves farm outcomes, is accurate in unrepresented regions/seasons/crops, or can diagnose every field photograph. A field-impact claim requires a separately designed pilot, local experts and independent evaluation. No such result is claimed by this implementation.
