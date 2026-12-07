import type { DataSource, DecisionScale, RightsRecord, SourceUse } from './dataSourcesApi';

/** What the administrator types into the rights form. */
export interface FormState {
  productVersion: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
  publisherPermissionReference: string;
  rightsVerified: boolean;
  permittedUses: SourceUse[];
  attribution: string;
  restrictions: string;
  maximumDecisionScale: DecisionScale;
  reviewNotes: string;
  expiresOn: string;
}

export function initialState(source: DataSource): FormState {
  return {
    productVersion: '',
    licence: source.licence,
    licenceUrl: source.licenceUrl,
    sourceUrl: source.sourceUrl,
    publisherPermissionReference: '',
    rightsVerified: false,
    permittedUses: [],
    attribution: source.attribution,
    restrictions: '',
    maximumDecisionScale: source.maximumDecisionScale,
    reviewNotes: '',
    expiresOn: '',
  };
}

/** The record the API takes, from what the administrator typed. */
export function toRecord(source: DataSource, form: FormState): RightsRecord {
  return {
    sourceId: source.id,
    sourceName: source.name,
    productVersion: form.productVersion.trim(),
    licence: form.licence.trim(),
    licenceUrl: form.licenceUrl.trim(),
    sourceUrl: form.sourceUrl.trim(),
    publisherPermissionReference: form.publisherPermissionReference.trim(),
    rightsVerified: form.rightsVerified,
    permittedUses: form.rightsVerified ? form.permittedUses : [],
    attribution: form.attribution.trim(),
    restrictions: form.restrictions.split('\n').map(line => line.trim()).filter(Boolean),
    maximumDecisionScale: form.maximumDecisionScale,
    reviewNotes: form.reviewNotes.trim(),
    // The end of the chosen day, so the rights hold for all of it.
    expiresAt: form.expiresOn ? new Date(`${form.expiresOn}T23:59:59`).toISOString() : null,
  };
}
