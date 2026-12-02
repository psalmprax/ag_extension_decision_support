import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FarmerPopupCard } from '../FarmerPopupCard';
import type { FarmerData } from '../mapConstants';

vi.mock('@/components/audio/AudioReaderButton', () => ({
  AudioReaderButton: ({ text, language }: { text: string; language?: string }) => <span data-testid="spoken" data-language={language}>{text}</span>,
}));

const alinafe: FarmerData = {
  id: 'e4000000-0000-4000-8000-000000000015',
  name: 'Alinafe Kachale',
  lat: -11.46,
  lng: 34.02,
  crop: 'maize',
  region: 'Northern Region (Mzuzu)',
  size: 4,
  phone: '+265999000015',
};

function renderCard(farmer: FarmerData, rights: { canCall: boolean; canChat: boolean }) {
  const onCall = vi.fn();
  const onOpen = vi.fn();
  render(<FarmerPopupCard farmer={farmer} {...rights} onCall={onCall} onOpen={onOpen} />);
  return { onCall, onOpen };
}

describe("a farm's card on the map", () => {
  it('shows no harvest figure when none is recorded, and no database id', () => {
    renderCard(alinafe, { canCall: true, canChat: true });
    expect(screen.getByText('Farm area')).toBeInTheDocument();
    expect(screen.queryByText('Last harvest')).toBeNull();
    expect(screen.queryByText(/kg$/)).toBeNull();
    expect(screen.queryByText(/e4000000/)).toBeNull();
    expect(screen.queryByRole('button', { name: /estimated yield/i })).toBeNull();
  });

  it('shows the last recorded harvest in tonnes per hectare', () => {
    renderCard({ ...alinafe, lastHarvest: 3.4 }, { canCall: true, canChat: true });
    expect(screen.getByText('Last harvest')).toBeInTheDocument();
    expect(screen.getByText('3.4 t/ha')).toBeInTheDocument();
  });

  it('reads the farm aloud in the app language, with the harvest only when there is one', () => {
    renderCard(alinafe, { canCall: true, canChat: true });
    const spoken = screen.getByTestId('spoken').textContent ?? '';
    expect(spoken).toMatch(/^Alinafe Kachale, Northern Region \(Mzuzu\)\. Main crop: maize\. Farm area: .+\.$/);
    expect(spoken).not.toMatch(/Mkulima|harvest/);
  });

  it('asks for a voice in the language the text is written in', () => {
    renderCard(alinafe, { canCall: true, canChat: true });
    expect(screen.getByTestId('spoken')).toHaveAttribute('data-language', 'en');
  });

  it('adds the harvest to what it reads aloud', () => {
    renderCard({ ...alinafe, lastHarvest: 3.4 }, { canCall: true, canChat: true });
    expect(screen.getByTestId('spoken').textContent).toMatch(/Last recorded harvest: 3\.4 tonnes per hectare\.$/);
  });

  it('lets an officer call the farmer or open the chat', () => {
    const { onCall, onOpen } = renderCard(alinafe, { canCall: true, canChat: true });
    fireEvent.click(screen.getByRole('button', { name: 'Call Alinafe Kachale' }));
    expect(onCall).toHaveBeenCalledWith(alinafe);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(onOpen).toHaveBeenCalledWith(alinafe);
  });

  it('opens the farmer details for someone who may not chat, with no dead buttons', () => {
    const { onOpen } = renderCard(alinafe, { canCall: false, canChat: false });
    expect(screen.queryByRole('button', { name: /call/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Farmer details' }));
    expect(onOpen).toHaveBeenCalledWith(alinafe);
  });

  it('offers no call for a farmer with no number', () => {
    renderCard({ ...alinafe, phone: undefined }, { canCall: true, canChat: true });
    expect(screen.queryByRole('button', { name: /call/i })).toBeNull();
  });
});
