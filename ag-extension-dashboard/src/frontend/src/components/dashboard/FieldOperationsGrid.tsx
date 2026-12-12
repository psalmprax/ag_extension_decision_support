import React from 'react';
import { EfficacyCard } from '@/components/efficacy/EfficacyCard';
import { AdvisoriesCard } from '@/components/advisories/AdvisoriesCard';
import { AlertsToReviewCard } from '@/components/alerts/AlertsToReviewCard';
import { FieldToolsCard } from '@/components/fieldtools/FieldToolsCard';
import { LeaderboardCard } from '@/components/fieldtools/FieldIntelCards';
import { OutreachDeliveryWidget } from '@/components/campaigns/OutreachDeliveryWidget';
import type { ViewerScope } from '@/lib/viewerScope';

interface FieldOperationsGridProps {
  /** Officers and administrators review crop-stress and outbreak alerts before farmers hear. */
  showReview: boolean;
  /** A last card that depends on the dashboard's own state (role, demo). */
  extra?: React.ReactNode;
  /** Whose officers the leaderboard covers: an officer's or manager's own region, or everyone. */
  scope?: ViewerScope;
}

/**
 * The dashboard's field operations: tools and standings, alerts and advisories, outreach.
 * The cards flow through balanced columns rather than three fixed ones, so a long card (alerts to
 * review with many alerts) does not leave the columns beside it half empty. Each card stays whole.
 */
export const FieldOperationsGrid: React.FC<FieldOperationsGridProps> = ({ showReview, extra, scope }) => {
  const cards: Array<[string, React.ReactNode]> = [
    ['tools', <FieldToolsCard />],
    ['leaderboard', <LeaderboardCard scope={scope} />],
    ...(showReview ? [['review', <AlertsToReviewCard />] as [string, React.ReactNode]] : []),
    ['advisories', <AdvisoriesCard />],
    ['follow-ups', <EfficacyCard />],
    ['outreach', <OutreachDeliveryWidget />],
    ...(extra ? [['extra', extra] as [string, React.ReactNode]] : []),
  ];
  return (
    <div data-testid="field-operations" className="columns-1 md:columns-2 lg:columns-3 gap-4 sm:gap-6 mb-2">
      {cards.map(([key, card]) => (
        <div key={key} className="break-inside-avoid mb-4 sm:mb-6">
          {card}
        </div>
      ))}
    </div>
  );
};
