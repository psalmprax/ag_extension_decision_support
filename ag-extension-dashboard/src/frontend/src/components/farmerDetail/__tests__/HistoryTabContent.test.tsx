import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HistoryTabContent } from '../HistoryTabContent';

describe('the farmer’s message history', () => {
  it('says a message to a test or demo number was not sent, rather than showing a raw status', () => {
    render(
      <HistoryTabContent
        isLoadingHistory={false}
        radiusClass="rounded-lg"
        interactions={[
          { id: 'm1', type: 'SMS', date: '7 Dec 2026', status: 'suppressed', content: 'Rain expected tomorrow' },
          { id: 'm2', type: 'SMS', date: '7 Dec 2026', status: 'delivered', content: 'Visit on Monday' },
        ]}
      />
    );
    expect(screen.getByText('Not sent: a test or demo number')).toBeInTheDocument();
    expect(screen.queryByText('suppressed')).not.toBeInTheDocument();
    expect(screen.getByText('delivered')).toBeInTheDocument();
  });
});
