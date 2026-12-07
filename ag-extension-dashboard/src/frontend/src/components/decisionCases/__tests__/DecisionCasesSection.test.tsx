import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { DecisionCasesSection } from '../DecisionCasesSection';
import { addStep, caseWithSteps, casesForFarmer, closeWithoutOutcome, nextChecks, openCase, type DecisionCase } from '../decisionCasesApi';
import { useAppStore } from '@/store/useAppStore';

vi.mock('../decisionCasesApi', async importOriginal => ({
  ...(await importOriginal<typeof import('../decisionCasesApi')>()),
  casesForFarmer: vi.fn(), openCase: vi.fn(), caseWithSteps: vi.fn(), nextChecks: vi.fn(), addStep: vi.fn(), closeWithoutOutcome: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const CASE: DecisionCase = { id: 'case-1', crop: 'maize', problem: 'Yellow leaves from the field edge', status: 'open', opened_at: '2026-12-01T08:00:00Z', closed_at: null };

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ user: { id: 'officer-1', role: 'extension_officer' } as never });
  vi.mocked(caseWithSteps).mockResolvedValue({
    case: CASE,
    events: [{ id: 'e1', seq: 1, kind: 'opened', summary: 'Case opened: maize', actor_role: 'extension_officer', created_at: '2026-12-01T08:00:00Z', detail: null }],
  });
  vi.mocked(nextChecks).mockResolvedValue([{ kind: 'field_photo', title: 'Take clear field photos', request: '…' }]);
});

describe('DecisionCasesSection', () => {
  it('shows nothing where the site has decision cases turned off', async () => {
    vi.mocked(casesForFarmer).mockResolvedValue(null);
    const { container } = render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    await vi.waitFor(() => expect(casesForFarmer).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing in the demo, which has no cases', () => {
    useAppStore.setState({ isDemo: true, user: { id: 'demo', role: 'extension_officer', isDemo: true } as never });
    try {
      vi.mocked(casesForFarmer).mockResolvedValue([]);
      const { container } = render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
      expect(container).toBeEmptyDOMElement();
      expect(casesForFarmer).not.toHaveBeenCalled();
    } finally {
      useAppStore.setState({ isDemo: false });
    }
  });

  it('shows nothing to a farmer', () => {
    useAppStore.setState({ user: { id: 'farmer-1', role: 'farmer' } as never });
    vi.mocked(casesForFarmer).mockResolvedValue([]);
    const { container } = render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    expect(container).toBeEmptyDOMElement();
    expect(casesForFarmer).not.toHaveBeenCalled();
  });

  it('opens a case for a problem, and shows what happened and what to check next', async () => {
    vi.mocked(casesForFarmer).mockResolvedValueOnce([]).mockResolvedValue([CASE]);
    vi.mocked(openCase).mockResolvedValue(CASE);
    render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    expect(await screen.findByText('No cases for this farmer yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open a case' }));
    const form = screen.getByRole('form', { name: 'Open a case' });
    expect(within(form).getByLabelText('Crop')).toHaveValue('maize');
    fireEvent.change(within(form).getByLabelText('What is wrong'), { target: { value: 'Yellow leaves from the field edge' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Open case' }));
    await vi.waitFor(() => expect(openCase).toHaveBeenCalledWith('farmer-1', { crop: 'maize', problem: 'Yellow leaves from the field edge' }));
    expect(await screen.findByRole('list', { name: 'What happened' })).toHaveTextContent('Case opened: maize');
    expect(screen.getByRole('list', { name: 'What to check next' })).toHaveTextContent('Take clear field photos');
  });

  it('records an observation step, and closes a case only with a reason', async () => {
    vi.mocked(casesForFarmer).mockResolvedValue([CASE]);
    render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    fireEvent.click(await screen.findByRole('button', { name: /maize: Yellow leaves/ }));
    const step = await screen.findByRole('form', { name: 'Add a step' });
    fireEvent.change(within(step).getByLabelText('What was checked'), { target: { value: 'symptom_distribution' } });
    fireEvent.change(within(step).getByLabelText('What you found or did'), { target: { value: 'Patches along the eastern edge' } });
    fireEvent.click(within(step).getByRole('button', { name: 'Save step' }));
    await vi.waitFor(() => expect(addStep).toHaveBeenCalledWith('case-1', { kind: 'observation', summary: 'Patches along the eastern edge', observationKind: 'symptom_distribution' }));

    const close = screen.getByRole('form', { name: 'Close without an outcome' });
    expect(within(close).getByRole('button', { name: 'Close without an outcome' })).toBeDisabled();
    fireEvent.change(within(close).getByLabelText('Why it is closed without an outcome'), { target: { value: 'Farmer moved away' } });
    const closeButton = within(close).getByRole('button', { name: 'Close without an outcome' });
    await vi.waitFor(() => expect(closeButton).toBeEnabled());
    fireEvent.click(closeButton);
    await vi.waitFor(() => expect(closeWithoutOutcome).toHaveBeenCalledWith('case-1', 'Farmer moved away'));
  });

  it('keeps a closed case read-only', async () => {
    const closed = { ...CASE, status: 'abandoned' as const };
    vi.mocked(casesForFarmer).mockResolvedValue([closed]);
    vi.mocked(caseWithSteps).mockResolvedValue({ case: closed, events: [] });
    render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    fireEvent.click(await screen.findByRole('button', { name: /maize: Yellow leaves/ }));
    expect(await screen.findByText('This case is closed. Its steps are kept as they were.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add a step' })).not.toBeInTheDocument();
  });

  it('shows a case even when its check list fails', async () => {
    vi.mocked(casesForFarmer).mockResolvedValue([CASE]);
    vi.mocked(nextChecks).mockRejectedValue(new Error('ranking unavailable'));
    render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    fireEvent.click(await screen.findByRole('button', { name: /maize: Yellow leaves/ }));
    expect(await screen.findByRole('list', { name: 'What happened' })).toHaveTextContent('Case opened: maize');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for no check list for a closed case', async () => {
    const closed = { ...CASE, status: 'closed' as const };
    vi.mocked(casesForFarmer).mockResolvedValue([closed]);
    vi.mocked(caseWithSteps).mockResolvedValue({ case: closed, events: [] });
    render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    fireEvent.click(await screen.findByRole('button', { name: /maize: Yellow leaves/ }));
    expect(await screen.findByText('This case is closed. Its steps are kept as they were.')).toBeInTheDocument();
    expect(nextChecks).not.toHaveBeenCalled();
  });

  it('shows the server\'s own words for a check this screen does not know', async () => {
    vi.mocked(casesForFarmer).mockResolvedValue([CASE]);
    vi.mocked(nextChecks).mockResolvedValue([{ kind: 'drone_survey', title: 'Fly a drone over the field', request: 'Map the yellow patches from above.' }]);
    render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    fireEvent.click(await screen.findByRole('button', { name: /maize: Yellow leaves/ }));
    expect(await screen.findByRole('list', { name: 'What to check next' })).toHaveTextContent('Fly a drone over the field: Map the yellow patches from above.');
  });

  it('keeps only the latest list: an older answer arriving late does not bring back an old status', async () => {
    vi.mocked(casesForFarmer).mockResolvedValueOnce([CASE]);
    render(<DecisionCasesSection farmerId="farmer-1" crops={['maize']} />);
    fireEvent.click(await screen.findByRole('button', { name: /maize: Yellow leaves/ }));
    const step = await screen.findByRole('form', { name: 'Add a step' });

    // The list asked for after the first step answers late, with the case still open.
    let answerLate: (cases: DecisionCase[]) => void = () => undefined;
    vi.mocked(casesForFarmer)
      .mockImplementationOnce(() => new Promise(resolve => { answerLate = resolve; }))
      .mockResolvedValue([{ ...CASE, status: 'advised' }]);
    const summary = within(step).getByLabelText('What you found or did');
    const save = within(step).getByRole('button', { name: 'Save step' });
    fireEvent.change(summary, { target: { value: 'Patches along the eastern edge' } });
    fireEvent.click(save);
    await vi.waitFor(() => expect(casesForFarmer).toHaveBeenCalledTimes(2));
    fireEvent.change(within(step).getByLabelText('Step', { exact: true } as never), { target: { value: 'advice' } });
    fireEvent.change(summary, { target: { value: 'Advised a soil test first' } });
    await vi.waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    const toggle = screen.getByRole('button', { name: /maize: Yellow leaves/ });
    await vi.waitFor(() => expect(toggle).toHaveTextContent('Advice given'));
    answerLate([CASE]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(toggle).toHaveTextContent('Advice given');
  });
});
