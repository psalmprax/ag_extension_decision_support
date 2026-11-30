import { useState } from 'react';
import { CheckCircle2, TrendingUp, ClipboardList, X } from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { efficacyService, OutcomeVerdict } from '@/api/efficacyService';
import { useThemeClasses } from '@/hooks/useThemeClasses';
import { useLanguage } from '@/lib/LanguageContext';
import { CardHeading } from '@/components/ui/CardHeading';

// Fewer outcomes than this show only the counts: "100%" from one outcome claims far more than it says.
const MIN_OUTCOMES_FOR_RATE = 5;

const VERDICTS: { key: OutcomeVerdict; label: string; tone: string }[] = [
    { key: 'resolved', label: 'Resolved', tone: 'bg-green-500/10 text-green-600 dark:text-green-400 border-green-500/30' },
    { key: 'improved', label: 'Improved', tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' },
    { key: 'unresolved', label: 'Unresolved', tone: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30' },
    { key: 'worsened', label: 'Worsened', tone: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30' },
    { key: 'lost_to_followup', label: 'Lost to follow-up', tone: 'bg-gray-500/10 text-gray-500 border-gray-500/30' },
];

function OutcomeModal({ item, onClose }: { item: { visitId: string; farmerName: string | null; notes: string | null }; onClose: () => void }) {
    const { t } = useLanguage();
    const queryClient = useQueryClient();
    const [verdict, setVerdict] = useState<OutcomeVerdict | null>(null);
    const [crop, setCrop] = useState('');
    const [category, setCategory] = useState('');
    const [notes, setNotes] = useState('');
    const { cardClass } = useThemeClasses();

    const mutation = useMutation({
        mutationFn: () =>
            efficacyService.recordOutcome({
                visitId: item.visitId,
                crop: crop.trim(),
                adviceCategory: category.trim(),
                adviceSummary: item.notes || 'Follow-up visit outcome',
                outcome: verdict!,
                officerNotes: notes.trim() || undefined,
            }),
        onSuccess: () => {
            toast.success('Outcome recorded — efficacy updated');
            void queryClient.invalidateQueries({ queryKey: ['efficacy-summary'] });
            void queryClient.invalidateQueries({ queryKey: ['efficacy-followups'] });
            onClose();
        },
        onError: () => toast.error('Failed to record outcome'),
    });

    const canSubmit = verdict && crop.trim() && category.trim();

    return (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
            <div className={`${cardClass} relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 space-y-4`}>
                <div className="flex items-center justify-between">
                    <h3 className="text-base font-medium">{t('ui_efficacy_card_record_advice_outcome')}</h3>
                    <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/5">
                        <X className="w-4 h-4" />
                    </button>
                </div>
                <p className="text-xs text-gray-500 dark:text-theme-text-muted">
                    {t('ui_efficacy_card_follow_up_for')} <span className="font-medium">{item.farmerName || 'farmer'}</span>
                    {item.notes ? ` — ${item.notes.slice(0, 90)}` : ''}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input value={crop} onChange={e => setCrop(e.target.value)} placeholder="Crop (e.g. maize) *" className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-white/[0.12] bg-white dark:bg-theme-bg-tertiary text-sm focus:ring-2 focus:ring-primary-500 focus:border-transparent" />
                    <input value={category} onChange={e => setCategory(e.target.value)} placeholder="Advice category (e.g. pest) *" className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-white/[0.12] bg-white dark:bg-theme-bg-tertiary text-sm focus:ring-2 focus:ring-primary-500 focus:border-transparent" />
                </div>

                <div className="flex flex-wrap gap-2">
                    {VERDICTS.map(v => (
                        <button
                            key={v.key}
                            onClick={() => setVerdict(v.key)}
                            aria-pressed={verdict === v.key}
                            className={`px-3 py-2 rounded-xl text-xs font-medium border transition-colors ${verdict === v.key ? `${v.tone} ring-2 ring-offset-1 ring-current` : 'border-gray-200 dark:border-white/[0.12] opacity-70 hover:opacity-100'}`}
                        >
                            {v.label}
                        </button>
                    ))}
                </div>

                <textarea
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Officer notes (optional)"
                    rows={3}
                    className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-white/[0.12] bg-white dark:bg-theme-bg-tertiary text-sm focus:ring-2 focus:ring-primary-500 focus:border-transparent resize-none"
                />

                <button
                    disabled={!canSubmit || mutation.isPending}
                    onClick={() => mutation.mutate()}
                    className="w-full py-2.5 rounded-xl bg-primary-600 text-white text-sm font-medium disabled:opacity-50"
                >
                    {mutation.isPending ? 'Saving…' : 'Save Outcome'}
                </button>
            </div>
        </div>
    );
}

export function EfficacyCard() {
    const { t } = useLanguage();
    const [selected, setSelected] = useState<{ visitId: string; farmerName: string | null; notes: string | null } | null>(null);
    const { cardClass } = useThemeClasses();

    const summary = useQuery({ queryKey: ['efficacy-summary'], queryFn: () => efficacyService.getSummary({ days: 90 }) });
    const followups = useQuery({ queryKey: ['efficacy-followups'], queryFn: () => efficacyService.getFollowUps() });

    return (
        <div className={`${cardClass} p-4 sm:p-5`}>
            <CardHeading
                icon={<TrendingUp className="w-[18px] h-[18px] text-primary-500" aria-hidden="true" />}
                title={t('ui_efficacy_card_advice_efficacy')}
                subtitle={t('ui_efficacy_card_subtitle')}
            />

            {summary.isLoading ? (
                <div className="h-16 animate-pulse bg-gray-100 dark:bg-theme-bg-tertiary rounded-xl" data-testid="efficacy-skeleton" />
            ) : summary.data ? (
                <div className="flex items-center gap-4 mb-3">
                    <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-8 h-8 text-green-500" />
                        <div>
                            {/* Too few tracked outcomes is "not measured yet", not a 0% or 100% success rate. */}
                            <p className="text-2xl font-medium leading-none">{summary.data.totalOutcomes >= MIN_OUTCOMES_FOR_RATE ? `${summary.data.overallSuccessRate}%` : '—'}</p>
                            <p className="text-xxs text-gray-400">{t('ui_efficacy_card_success_rate')}</p>
                        </div>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-theme-text-muted">
                        {t('ui_efficacy_card_of_tracked_outcomes_improved_or_reso', { successCount: summary.data.successCount, totalOutcomes: summary.data.totalOutcomes })}
                    </p>
                </div>
            ) : null}

            {(followups.data?.length ?? 0) > 0 && (
                <div className="border-t border-gray-100 dark:border-white/[0.08] pt-3 mt-3">
                    <div className="flex items-center gap-2 mb-2">
                        <ClipboardList className="w-3.5 h-3.5 text-amber-500" />
                        <p className="text-xs font-medium">
                            {followups.data!.length} {t('ui_efficacy_card_follow_up')}{followups.data!.length > 1 ? 's' : ''} {t('ui_efficacy_card_due')}
                        </p>
                    </div>
                    <ul className="space-y-1.5 max-h-40 overflow-y-auto">
                        {followups.data!.slice(0, 5).map(f => (
                            <li key={f.visitId} className="flex items-center justify-between gap-2 text-xs">
                                <span className="truncate">
                                    <span className="font-medium">{f.farmerName || 'Farmer'}</span>
                                    <span className="text-gray-400"> {t('ui_efficacy_card_d_ago', { daysOverdue: f.daysOverdue })}</span>
                                </span>
                                <button
                                    onClick={() => setSelected({ visitId: f.visitId, farmerName: f.farmerName, notes: f.notes })}
                                    className="shrink-0 px-2.5 py-1 rounded-lg bg-primary-500/10 text-primary-600 dark:text-primary-400 font-medium hover:bg-primary-500/20"
                                >
                                    {t('ui_efficacy_card_record')}
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {selected && <OutcomeModal item={selected} onClose={() => setSelected(null)} />}
        </div>
    );
}
