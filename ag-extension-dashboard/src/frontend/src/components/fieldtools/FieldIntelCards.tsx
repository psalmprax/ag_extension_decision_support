import { useQuery } from '@tanstack/react-query';
import { Award } from 'lucide-react';
import { fieldIntelService } from '@/api/fieldIntelService';
import { useThemeClasses } from '@/hooks/useThemeClasses';
import { useDemoMode } from '@/demo';
import { DEMO_LEADERBOARD } from '@/demo/demoMode';
import { useLanguage } from '@/lib/LanguageContext';
import type { ViewerScope } from '@/lib/viewerScope';

// ── Route planner ────────────────────────────────────────────────────────────


// ── Leaderboard ──────────────────────────────────────────────────────────────

/**
 * The 30-day officer standings. An officer or a regional manager is shown only the officers of
 * their own region and organisation, so their empty state says so rather than "no activity";
 * nothing is called empty while the standings load or after they fail.
 */
export function LeaderboardCard({ scope = 'organisation' }: { scope?: ViewerScope }) {
    const { t } = useLanguage();
    const { cardClass } = useThemeClasses();
    const { isDemo } = useDemoMode();
    // isPending, not isLoading: until the standings first arrive (also while the request waits
    // to be sent) the card says it is loading, never that no one was active.
    const { data, isPending, isError } = useQuery({
        queryKey: ['leaderboard', isDemo],
        queryFn: async () => {
            if (isDemo) return DEMO_LEADERBOARD;
            return fieldIntelService.getLeaderboard();
        },
        // The demo standings are local: they never wait for a connection.
        networkMode: isDemo ? 'always' : 'online',
    });

    return (
        <div className={`${cardClass} p-4 sm:p-5`}>
            <div className="flex items-center gap-2 mb-3">
                <Award className="w-4 h-4 text-amber-500" />
                <h3 className="text-sm font-medium  ">{t('ui_field_intel_cards_officer_leaderboard')}</h3>
                <span className="text-xxs text-gray-400 ms-auto">{t('ui_field_intel_cards_30_days')}</span>
            </div>
            {!data || data.length === 0 ? (
                <p className="text-xs text-gray-400">
                    {isPending
                        ? t('common_loading', 'Loading…')
                        : isError
                            ? t('ui_field_intel_cards_leaderboard_unavailable', 'The leaderboard could not be loaded.')
                            : scope === 'organisation'
                                ? t('ui_field_intel_cards_no_officer_activity_in_the_last_30_d')
                                : t('ui_field_intel_cards_no_officer_activity_in_your_region', 'No officer in your region completed a visit or recorded an outcome in the last 30 days.')}
                </p>
            ) : (
                <ol className="space-y-2">
                    {data.slice(0, 5).map((o, idx) => (
                        <li key={o.officerId} className="flex items-center gap-2.5 text-xs">
                            <span className={`w-6 h-6 shrink-0 rounded-full font-medium flex items-center justify-center ${idx === 0 ? 'bg-amber-500/20 text-amber-500' : 'bg-gray-500/10 text-gray-400'}`}>
                                {idx + 1}
                            </span>
                            <span className="min-w-0 flex-1 truncate">
                                <span className="font-medium">{o.officerName}</span>
                                <span className="text-gray-400"> · {o.visitsCompleted} {t('ui_field_intel_cards_visits')} {o.efficacySuccessRate !== null ? `${o.efficacySuccessRate}% efficacy` : 'no outcomes yet'}</span>
                            </span>
                            <span className="flex gap-1 shrink-0">
                                {o.badges.slice(0, 2).map(b => (
                                    <span key={b} className="px-1.5 py-0.5 rounded bg-primary-500/10 text-primary-600 dark:text-primary-400 text-xxs font-medium" title={b}>
                                        {b}
                                    </span>
                                ))}
                            </span>
                        </li>
                    ))}
                </ol>
            )}
        </div>
    );
}


// ── Soil lab import ──────────────────────────────────────────────────────────
