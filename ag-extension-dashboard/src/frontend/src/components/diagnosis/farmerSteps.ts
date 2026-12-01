import type { DiagnosisStepKey } from '@ag-extension/shared/api';

/** The steps a farmer can take today; the record-keeping and fertiliser-test steps are the officer's. */
export const FARMER_STEP_KEYS: DiagnosisStepKey[] = [
  'remove_infected', 'clean_tools', 'do_not_move', 'check_moisture', 'monitor', 'keep_checking', 'no_product_from_photo',
];

/** Steps a farmer reads in other words: a farmer asks an officer rather than weighing products. */
const FARMER_WORDING: Partial<Record<DiagnosisStepKey, DiagnosisStepKey>> = { no_product_from_photo: 'ask_before_spray' };

/** A result's steps as a farmer sees them, in the order the server gave them. */
export function farmerSteps(keys?: DiagnosisStepKey[]): DiagnosisStepKey[] | undefined {
  return keys?.filter(key => FARMER_STEP_KEYS.includes(key)).map(key => FARMER_WORDING[key] ?? key);
}
