import React from 'react';
import { AdvisoryPreferencesSection } from '@/components/advisories/AdvisoryPreferencesSection';
import { FarmerRecordingsSection } from '@/components/partners/FarmerRecordingsSection';
import { DecisionCasesSection } from '@/components/decisionCases/DecisionCasesSection';
import type { Farmer } from '@/types/dashboard';

/** The sections under a farmer's tabs: their advisory preferences, partner recordings for them, and their problem cases. */
export function FarmerSections({ farmer }: { farmer: Farmer }) {
  return (
    <>
      <AdvisoryPreferencesSection farmerId={farmer.id} />
      <DecisionCasesSection farmerId={farmer.id} crops={farmer.crops ?? []} />
      <FarmerRecordingsSection farmerId={farmer.id} farmerName={`${farmer.firstName} ${farmer.lastName}`} />
    </>
  );
}
