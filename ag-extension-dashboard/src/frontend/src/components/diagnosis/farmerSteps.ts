import type { DiagnosisStepKey } from '@ag-extension/shared/api';

/** The steps a farmer can take today; the record-keeping and fertiliser-test steps are the officer's. */
export const FARMER_STEP_KEYS: DiagnosisStepKey[] = ['monitor', 'do_not_move', 'no_product_from_photo', 'check_moisture'];
