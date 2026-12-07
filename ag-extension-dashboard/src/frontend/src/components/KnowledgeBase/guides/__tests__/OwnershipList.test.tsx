import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OwnershipList } from '../OwnershipList';
import { listArticleOwnership, setArticleOwnership, type ArticleOwnership } from '../guidesApi';

vi.mock('../guidesApi', () => ({ listArticleOwnership: vi.fn(), setArticleOwnership: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const MANUAL: ArticleOwnership = {
  id: 'a1', title: 'Nakuru maize manual', source: 'Dynamic Ingestion', sourceUrl: '/uploads/m.txt', ours: false, updatedAt: '2026-12-01T10:00:00Z',
  usedInAnswers: false, basis: 'no_rights', publisher: 'dynamic-ingestion', usedIfNotOurs: false, knownPublisherHost: null,
};
const LEAFLET: ArticleOwnership = {
  id: 'a2', title: 'Bean leaflet', source: 'Dynamic Ingestion', sourceUrl: '/uploads/b.txt', ours: true, updatedAt: '2026-11-01T10:00:00Z',
  usedInAnswers: true, basis: 'own_text', publisher: 'dynamic-ingestion', usedIfNotOurs: false, knownPublisherHost: null,
};
const MARKED = { ...MANUAL, ours: true, usedInAnswers: true, basis: 'own_text' as const };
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
    expect(manual).toHaveTextContent('Not allowed in answers: no rights are recorded for its publisher (dynamic-ingestion)');
    expect(within(manual).getByRole('button', { name: 'Mark as our own text' })).toBeInTheDocument();
    expect(leaflet).toHaveTextContent('Your organisation’s own text');
    expect(leaflet).toHaveTextContent('Allowed in answers, as your own text');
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
    vi.mocked(listArticleOwnership).mockResolvedValue([MARKED, LEAFLET]);
    fireEvent.click(submit);
    await waitFor(() => expect(setArticleOwnership).toHaveBeenCalledWith('a1', true, REASON, false));
    // The list is read again: what the answers do now comes from the server.
    await waitFor(() => expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Allowed in answers, as your own text'));
    expect(within(screen.getAllByRole('listitem')[0]).queryByRole('form')).not.toBeInTheDocument();
  });

  it('takes it back for a guide marked by mistake', async () => {
    render(<OwnershipList refreshKey={0} />);
    const leaflet = (await screen.findAllByRole('listitem'))[1];
    fireEvent.click(within(leaflet).getByRole('button', { name: 'Not our text' }));
    fireEvent.change(within(leaflet).getByLabelText('Why is it not your organisation’s text?'), { target: { value: 'It is a KALRO leaflet we were given.' } });
    vi.mocked(listArticleOwnership).mockResolvedValue([MANUAL, { ...LEAFLET, ours: false, usedInAnswers: false, basis: 'no_rights' }]);
    fireEvent.click(within(leaflet).getByRole('button', { name: 'Not our text' }));
    await waitFor(() => expect(setArticleOwnership).toHaveBeenCalledWith('a2', false, 'It is a KALRO leaflet we were given.', false));
    await waitFor(() => expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('Another publisher’s text'));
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

  it('asks for an explicit word before marking a known publisher’s text as ours', async () => {
    vi.mocked(listArticleOwnership).mockResolvedValue([{ ...MANUAL, sourceUrl: 'https://www.cabi.org/x', knownPublisherHost: 'www.cabi.org', basis: 'no_rights', publisher: 'cabi-plantwise' }]);
    render(<OwnershipList refreshKey={0} />);
    const item = (await screen.findAllByRole('listitem'))[0];
    fireEvent.click(within(item).getByRole('button', { name: 'Mark as our own text' }));
    fireEvent.change(within(item).getByLabelText('How do you know your organisation wrote it?'), { target: { value: REASON } });
    const submit = within(item).getByRole('button', { name: 'Mark as our own text' });
    expect(submit).toBeDisabled();
    fireEvent.click(within(item).getByRole('checkbox', { name: 'This came from www.cabi.org. My organisation wrote it, not www.cabi.org.' }));
    fireEvent.click(submit);
    await waitFor(() => expect(setArticleOwnership).toHaveBeenCalledWith('a1', true, REASON, true));
  });

  it('says when taking “ours” back will not stop the answers using it', async () => {
    vi.mocked(listArticleOwnership).mockResolvedValue([{ ...LEAFLET, source: 'internal', sourceUrl: null, usedIfNotOurs: true }]);
    render(<OwnershipList refreshKey={0} />);
    const item = (await screen.findAllByRole('listitem'))[0];
    fireEvent.click(within(item).getByRole('button', { name: 'Not our text' }));
    expect(within(item).getByRole('note')).toHaveTextContent('It will still be allowed in answers');
  });

  it('searches by title', async () => {
    render(<OwnershipList refreshKey={0} />);
    await screen.findByRole('list', { name: 'Guides in use' });
    fireEvent.change(screen.getByLabelText('Find a guide by title'), { target: { value: 'maize' } });
    await waitFor(() => expect(listArticleOwnership).toHaveBeenLastCalledWith('maize'));
  });
});
