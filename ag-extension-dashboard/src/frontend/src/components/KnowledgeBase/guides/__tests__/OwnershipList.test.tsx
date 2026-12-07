import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OwnershipList } from '../OwnershipList';
import { listArticleOwnership, setArticleOwnership, type ArticleOwnership } from '../guidesApi';

vi.mock('../guidesApi', () => ({ listArticleOwnership: vi.fn(), setArticleOwnership: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const MANUAL: ArticleOwnership = { id: 'a1', title: 'Nakuru maize manual', source: 'Dynamic Ingestion', sourceUrl: null, ours: false, updatedAt: '2026-12-01T10:00:00Z' };
const LEAFLET: ArticleOwnership = { id: 'a2', title: 'Bean leaflet', source: null, sourceUrl: null, ours: true, updatedAt: '2026-11-01T10:00:00Z' };
const REASON = 'Written by our agronomists for the 2026 season.';

describe('whose text each guide is', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listArticleOwnership).mockResolvedValue([MANUAL, LEAFLET]);
    vi.mocked(setArticleOwnership).mockResolvedValue();
  });

  it('says for each guide whether it is the organisation’s own text', async () => {
    render(<OwnershipList refreshKey={0} />);
    const list = await screen.findByRole('list', { name: 'Guides in use' });
    const [manual, leaflet] = within(list).getAllByRole('listitem');
    expect(manual).toHaveTextContent('Another publisher’s text');
    expect(within(manual).getByRole('button', { name: 'Mark as our own text' })).toBeInTheDocument();
    expect(leaflet).toHaveTextContent('Your organisation’s own text');
    expect(within(leaflet).getByRole('button', { name: 'Not our text' })).toBeInTheDocument();
  });

  it('marks a guide as the organisation’s own only with a reason of at least 20 characters', async () => {
    render(<OwnershipList refreshKey={0} />);
    const manual = (await screen.findAllByRole('listitem'))[0];
    fireEvent.click(within(manual).getByRole('button', { name: 'Mark as our own text' }));
    const form = within(manual).getByRole('form', { name: 'Whose text: Nakuru maize manual' });
    const submit = within(form).getByRole('button', { name: 'Mark as our own text' });
    fireEvent.change(within(form).getByLabelText('How do you know your organisation wrote it?'), { target: { value: 'Ours.' } });
    expect(submit).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('How do you know your organisation wrote it?'), { target: { value: `  ${REASON}  ` } });
    fireEvent.click(submit);
    await waitFor(() => expect(setArticleOwnership).toHaveBeenCalledWith('a1', true, REASON));
    await waitFor(() => expect(manual).toHaveTextContent('Your organisation’s own text'));
    expect(within(manual).queryByRole('form')).not.toBeInTheDocument();
  });

  it('takes it back for a guide marked by mistake', async () => {
    render(<OwnershipList refreshKey={0} />);
    const leaflet = (await screen.findAllByRole('listitem'))[1];
    fireEvent.click(within(leaflet).getByRole('button', { name: 'Not our text' }));
    fireEvent.change(within(leaflet).getByLabelText('Why is it not your organisation’s text?'), { target: { value: 'It is a KALRO leaflet we were given.' } });
    fireEvent.click(within(leaflet).getByRole('button', { name: 'Not our text' }));
    await waitFor(() => expect(setArticleOwnership).toHaveBeenCalledWith('a2', false, 'It is a KALRO leaflet we were given.'));
    await waitFor(() => expect(leaflet).toHaveTextContent('Another publisher’s text'));
  });

  it('keeps the form and the guide as it was when saving fails', async () => {
    vi.mocked(setArticleOwnership).mockRejectedValue(new Error('down'));
    render(<OwnershipList refreshKey={0} />);
    const manual = (await screen.findAllByRole('listitem'))[0];
    fireEvent.click(within(manual).getByRole('button', { name: 'Mark as our own text' }));
    fireEvent.change(within(manual).getByLabelText('How do you know your organisation wrote it?'), { target: { value: REASON } });
    fireEvent.click(within(manual).getByRole('button', { name: 'Mark as our own text' }));
    await waitFor(() => expect(setArticleOwnership).toHaveBeenCalled());
    expect(within(manual).getByRole('form')).toBeInTheDocument();
    expect(manual).toHaveTextContent('Another publisher’s text');
  });

  it('searches by title', async () => {
    render(<OwnershipList refreshKey={0} />);
    await screen.findByRole('list', { name: 'Guides in use' });
    fireEvent.change(screen.getByLabelText('Find a guide by title'), { target: { value: 'maize' } });
    await waitFor(() => expect(listArticleOwnership).toHaveBeenLastCalledWith('maize'));
  });
});
