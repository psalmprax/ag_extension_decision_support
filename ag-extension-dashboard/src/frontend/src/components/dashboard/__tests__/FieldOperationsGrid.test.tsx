import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FieldOperationsGrid } from '../FieldOperationsGrid';

vi.mock('@/components/efficacy/EfficacyCard', () => ({ EfficacyCard: () => <section>Follow-ups</section> }));
vi.mock('@/components/advisories/AdvisoriesCard', () => ({ AdvisoriesCard: () => <section>Advisories</section> }));
vi.mock('@/components/alerts/AlertsToReviewCard', () => ({ AlertsToReviewCard: () => <section>Alerts to review</section> }));
vi.mock('@/components/fieldtools/FieldToolsCard', () => ({ FieldToolsCard: () => <section>Field tools</section> }));
vi.mock('@/components/fieldtools/FieldIntelCards', () => ({
  LeaderboardCard: ({ scope }: { scope?: string }) => <section>Officer leaderboard{scope ? ` (${scope})` : ''}</section>,
}));
vi.mock('@/components/campaigns/OutreachDeliveryWidget', () => ({ OutreachDeliveryWidget: () => <section>Outreach</section> }));

describe('the dashboard field operations', () => {
  it('flows every card through balanced columns, each kept whole', () => {
    render(<FieldOperationsGrid showReview extra={<section>System</section>} />);

    const grid = screen.getByTestId('field-operations');
    expect(grid).toHaveClass('columns-1', 'md:columns-2', 'lg:columns-3');
    expect([...grid.children].map(card => card.textContent)).toEqual([
      'Field tools', 'Officer leaderboard', 'Alerts to review', 'Advisories', 'Follow-ups', 'Outreach', 'System',
    ]);
    for (const card of grid.children) expect(card).toHaveClass('break-inside-avoid');
  });

  it("gives the leaderboard the viewer's scope, so its empty state can say whose officers it covers", () => {
    render(<FieldOperationsGrid showReview={false} scope="officer" />);
    expect(screen.getByText('Officer leaderboard (officer)')).toBeInTheDocument();
  });

  it('leaves out the review card and the extra card when they do not apply', () => {
    render(<FieldOperationsGrid showReview={false} extra={null} />);

    expect(screen.queryByText('Alerts to review')).not.toBeInTheDocument();
    expect(screen.getByTestId('field-operations').children).toHaveLength(5);
  });
});
