import { useEffect, useState } from 'react';
import { toPlotTelemetry, type PlotTelemetry } from '@/pages/farmerChatSafety';

const EMPTY: Omit<PlotTelemetry, 'conversationId'> = { ph: null, soc: null, moisture: null, temp: null, loading: false };

/**
 * The soil readings for the farmer of the open chat. A reading for another chat is never shown,
 * and a failed lookup shows no readings rather than old or made-up ones.
 */
export function useFarmerPlotTelemetry(conversationId: string | null, farmerId: string | undefined) {
  const [state, setState] = useState<PlotTelemetry>({ conversationId: null, ...EMPTY });

  useEffect(() => {
    let cancelled = false;
    setState({ conversationId, ...EMPTY });
    if (!conversationId || !farmerId) return;
    setState(prev => ({ ...prev, loading: true }));
    import('@/api/soilService').then(async mod => {
      try {
        const res = await mod.fetchFarmerSoilProfile(farmerId);
        if (!cancelled) setState(toPlotTelemetry(conversationId, res.data));
      } catch (error) {
        console.warn('Farmer soil profile unavailable:', error);
        if (!cancelled) setState(prev => ({ ...prev, loading: false }));
      }
    }).catch(error => {
      console.warn('Farmer soil service unavailable:', error);
      if (!cancelled) setState(prev => ({ ...prev, loading: false }));
    });
    return () => { cancelled = true; };
  }, [conversationId, farmerId]);

  return state.conversationId === conversationId ? state : EMPTY;
}
