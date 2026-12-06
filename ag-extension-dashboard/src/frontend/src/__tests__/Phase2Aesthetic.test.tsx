import React, { ReactNode } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { JourneyBreadcrumbs, JourneyStep } from '../components/JourneyBreadcrumbs';
import { InlineVisitBookingCard } from '../components/InlineVisitBookingCard';
import { ProgressiveProfileChips, ProfileParameter } from '../components/ProgressiveProfileChips';
import { LiveActivityStream, ActivityItem } from '../components/LiveActivityStream';
import { FloatingAIPill } from '../components/FloatingAIPill';
import { LanguageProvider } from '@/lib/LanguageContext';
import { useAppStore, type User } from '@/store/useAppStore';
import { useCallRoomStore } from '@/components/videoCall/callRoomStore';

const { MOCK_ACTIVITIES } = vi.hoisted(() => ({
  MOCK_ACTIVITIES: [
    {
      id: 'act-1',
      farmerName: 'Ezekiel Kiprono',
      phone: '+254 712 998811',
      channel: 'USSD' as const,
      language: 'SW' as const,
      severityScore: 88,
      crop: 'Potatoes / Tomatoes',
      region: 'Nakuru, Kenya',
      issue: 'Late Blight (Phytophthora infestans)',
      aiSummary: 'Water-soaked leaf lesions spreading rapidly after heavy rain. High spore germination risk.',
      timestamp: '2m ago',
      isClaimed: false,
      journeySteps: [
        { label: 'USSD Dialed', dwellTime: '2m ago' },
        { label: 'Diagnosis Menu', dwellTime: '1m ago' },
        { label: 'Leaf Blight Query', dwellTime: 'Now', status: 'active' as const },
      ],
    },
    {
      id: 'act-2',
      farmerName: 'Grace Wambui',
      phone: '+254 722 334455',
      channel: 'SMS' as const,
      language: 'EN' as const,
      severityScore: 74,
      crop: 'Maize',
      region: 'Eldoret, Kenya',
      issue: 'Fall Armyworm Infestation',
      aiSummary: 'Windowpaning on whorl leaves. Larvae detected in upper canopy. Recommends Emamectin benzoate.',
      timestamp: '7m ago',
      isClaimed: false,
      journeySteps: [
        { label: 'SMS Received', dwellTime: '7m ago' },
        { label: 'Pest AI Parser', dwellTime: '6m ago' },
        { label: 'Triage Queue', dwellTime: 'Now', status: 'active' as const },
      ],
    },
  ] as ActivityItem[],
}));

// Mock apiClient so LiveActivityStream fetches sample data
vi.mock('@/api/client', () => ({
  default: {
    get: vi.fn().mockResolvedValue({
      data: { success: true, data: MOCK_ACTIVITIES },
    }),
    post: vi.fn().mockResolvedValue({ data: { success: true } }),
  },
}));

const renderWithLanguage = async (ui: React.ReactElement) => {
  const result = render(<LanguageProvider>{ui}</LanguageProvider>);
  // LanguageProvider loads translations asynchronously in useEffect; flush the
  // pending microtasks inside act so the state updates don't leak outside it.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  return result;
};

// Mock framer-motion
vi.mock('framer-motion', () => {
  type MotionMockProps = { children?: ReactNode; [key: string]: unknown };
  const motionOnlyProps = new Set([
    'animate',
    'exit',
    'initial',
    'layout',
    'layoutId',
    'onAnimationComplete',
    'onAnimationStart',
    'transition',
    'variants',
    'viewport',
    'whileHover',
    'whileInView',
    'whileTap',
  ]);

  const mockComponent = React.forwardRef<HTMLDivElement, MotionMockProps>(
    ({ children, ...props }, ref) => {
      const domProps = Object.fromEntries(
        Object.entries(props).filter(([key]) => !motionOnlyProps.has(key))
      );
      return (
        <div ref={ref} {...domProps}>
          {children as ReactNode}
        </div>
      );
    }
  );

  return {
    motion: {
      div: mockComponent,
      section: mockComponent,
      article: mockComponent,
      button: mockComponent,
      h1: mockComponent,
      h2: mockComponent,
      p: mockComponent,
      span: mockComponent,
    },
    AnimatePresence: ({ children }: MotionMockProps) => <>{children}</>,
    useDragControls: () => ({
      start: vi.fn(),
    }),
  };
});

describe('Phase 2 KnockKnock Aesthetic Component Suite', () => {
  describe('JourneyBreadcrumbs Component', () => {
    const mockSteps: JourneyStep[] = [
      { label: 'USSD Dialed', dwellTime: '2m' },
      { label: 'Crop Menu', dwellTime: '45s' },
      { label: 'Blight Query', dwellTime: 'Now', status: 'active' },
    ];

    it('renders all steps with dwell time and path header', () => {
      render(<JourneyBreadcrumbs steps={mockSteps} />);

      expect(screen.getByText(/Path:/i)).toBeInTheDocument();
      expect(screen.getByText('USSD Dialed')).toBeInTheDocument();
      expect(screen.getByText('(2m)')).toBeInTheDocument();
      expect(screen.getByText('Blight Query')).toBeInTheDocument();
      expect(screen.getByText('(Now)')).toBeInTheDocument();
    });

    it('returns null when steps array is empty', () => {
      const { container } = render(<JourneyBreadcrumbs steps={[]} />);
      expect(container.firstChild).toBeNull();
    });
  });

  describe('InlineVisitBookingCard Component', () => {
    it('renders slot selection pills and confirms booking', () => {
      const mockBooked = vi.fn();
      render(
        <InlineVisitBookingCard
          farmerName="Ezekiel Kiprono"
          farmerPhone="+254 712 998811"
          issue="Late Blight Outbreak"
          onBooked={mockBooked}
        />
      );

      expect(screen.getByText('Priority field visit recommendation')).toBeInTheDocument();
      expect(screen.getByText(/Tomorrow 09:00 AM/i)).toBeInTheDocument();
      expect(screen.getByText(/Tomorrow 02:30 PM/i)).toBeInTheDocument();

      // Click second slot and book
      fireEvent.click(screen.getByText(/Tomorrow 02:30 PM/i));
      const bookBtn = screen.getByRole('button', { name: /Book & dispatch itinerary/i });
      fireEvent.click(bookBtn);

      expect(mockBooked).toHaveBeenCalledWith('Tomorrow 02:30 PM');
      expect(screen.getByText('CONFIRMED')).toBeInTheDocument();
      expect(screen.getByText(/Visit Scheduled for Tomorrow 02:30 PM/i)).toBeInTheDocument();
    });
  });

  describe('ProgressiveProfileChips Component', () => {
    const mockParams: ProfileParameter[] = [
      { key: 'name', label: 'Farmer', value: 'Samuel Kiprop' },
      { key: 'crop', label: 'Crop', value: 'Potatoes' },
      { key: 'soil', label: 'Soil pH', value: null },
    ];

    it('displays completion percentage and individual parameter chips', () => {
      render(<ProgressiveProfileChips parameters={mockParams} />);

      expect(screen.getByText('Conversational intake profile')).toBeInTheDocument();
      expect(screen.getByText('2/3 (67%)')).toBeInTheDocument();
      expect(screen.getByText('Farmer:')).toBeInTheDocument();
      expect(screen.getByText('Samuel Kiprop')).toBeInTheDocument();
      expect(screen.getByText('Soil pH:')).toBeInTheDocument();
      expect(screen.getByText('Pending')).toBeInTheDocument();
    });
  });

  describe('LiveActivityStream Phase 2 Enhancements', () => {
    it('opens the shared call window from an activity, and keeps the farmer’s link when it is reopened', async () => {
      await renderWithLanguage(<LiveActivityStream />);

      // Wait for async data to load
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      });

      const callButtons = screen.getAllByRole('button', { name: 'Video call' });
      fireEvent.click(callButtons[0]);

      // The shared call window, named for the farmer, with the invite link at hand
      const dialog = await screen.findByRole('dialog', { name: 'Video call' });
      expect(dialog).toHaveTextContent('With Ezekiel Kiprono');
      expect(await screen.findByRole('button', { name: 'Start call' })).toBeInTheDocument();
      const link = (await screen.findByLabelText('Invite link') as HTMLInputElement).value;
      expect(link).toMatch(/\/tele-call\/tele-[0-9a-f]{32}$/);
      expect(screen.queryByText(/DEMO.+WebRTC not connected/i)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Close video call' }));
      expect(screen.queryByRole('dialog', { name: 'Video call' })).not.toBeInTheDocument();

      // The link already sent to the farmer still works when the officer comes back.
      fireEvent.click(screen.getAllByRole('button', { name: 'Video call' })[0]);
      expect((await screen.findByLabelText('Invite link') as HTMLInputElement).value).toBe(link);
    });

    it('toggles Inline Visit Booking card for critical activities', async () => {
      await renderWithLanguage(<LiveActivityStream />);

      // Wait for async data to load
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      });

      const dispatchBtns = screen.getAllByRole('button', { name: /Dispatch visit/i });
      fireEvent.click(dispatchBtns[0]);

      expect(screen.getByText('Priority field visit recommendation')).toBeInTheDocument();
    });
  });

  describe('FloatingAIPill Phase 2 Enhancements', () => {
    it('renders progressive profile chips and Tele-Call tab in drawer', async () => {
      await renderWithLanguage(<FloatingAIPill />);

      // Open drawer
      fireEvent.click(screen.getByRole('button', { name: /AI agronomist/i }));

      // Verify progressive profile header
      expect(screen.getByText('Conversational intake profile')).toBeInTheDocument();

      // Switch to the video call tab: with no officer signed in, it says how calls arrive
      fireEvent.click(screen.getByRole('button', { name: 'Video call' }));
      expect(screen.getByText('Video calls with your officer')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Start a call' })).not.toBeInTheDocument();
    });

    it('lets an extension officer start a video call from the tab, in a new private room', async () => {
      const officer: User = { id: 'officer-1', firstName: 'Daniel', lastName: 'Banda', email: 'daniel@example.com', role: 'extension_officer' };
      useAppStore.setState({ user: officer });
      useCallRoomStore.setState({ rooms: { 'officer-1:ai-panel': 'tele-00000000000000000000000000000001' } });
      try {
        await renderWithLanguage(<FloatingAIPill />);
        fireEvent.click(screen.getByRole('button', { name: /AI agronomist/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Video call' }));

        expect(screen.getByText('Video call a farmer')).toBeInTheDocument();
        expect(screen.getByText('Send the farmer the link')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Start a call' }));

        expect(await screen.findByRole('dialog', { name: 'Video call' })).toBeInTheDocument();
        const link = (await screen.findByLabelText('Invite link') as HTMLInputElement).value;
        expect(link).toMatch(/\/tele-call\/tele-[0-9a-f]{32}$/);

        // A room left over from before (a reload before the call was ended) is never reused.
        expect(link).not.toContain('tele-00000000000000000000000000000001');

        // A call from here is not tied to one farmer: closing it ends it, and the next call has a
        // new link, so the first farmer's link never opens the next farmer's call.
        fireEvent.click(screen.getByRole('button', { name: 'Close video call' }));
        fireEvent.click(screen.getByRole('button', { name: 'Start a call' }));
        expect((await screen.findByLabelText('Invite link') as HTMLInputElement).value).not.toBe(link);
      } finally {
        useAppStore.setState({ user: null });
      }
    });
  });
});