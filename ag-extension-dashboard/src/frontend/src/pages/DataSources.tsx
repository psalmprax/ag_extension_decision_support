import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { PageHeader } from '@/components/ui/PageHeader';
import { getApiErrorMessage } from '@/lib/apiError';
import { useLanguage } from '@/lib/LanguageContext';
import { fetchDataSources, recordRights, revokeRights, type RightsRecord } from './dataSources/dataSourcesApi';
import { SourceCard } from './dataSources/SourceCard';

const SOURCES_KEY = ['data-sources'];

/**
 * System administrator: the outside data the platform uses (rainfall, soil, prices, guides), what each
 * may be used for now, and the publisher's rights recorded for it. Recording or revoking rights changes
 * what the features may do at once, and both are kept in the audit log.
 */
export default function DataSources() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const sources = useQuery({ queryKey: SOURCES_KEY, queryFn: fetchDataSources });
  const refresh = () => queryClient.invalidateQueries({ queryKey: SOURCES_KEY });

  const record = useMutation({
    mutationFn: (rights: RightsRecord) => recordRights(rights),
    onSuccess: async (_data, variables) => {
      setNotice(t('data_source_recorded', { defaultValue: 'Rights recorded for {name}.', name: variables.sourceName }));
      await refresh();
    },
    onError: error => { toast.error(getApiErrorMessage(error, t('data_source_record_failed', { defaultValue: 'The rights could not be recorded.' }))); },
  });
  const revoke = useMutation({
    mutationFn: (sourceId: string) => revokeRights(sourceId),
    onSuccess: async () => {
      setNotice(t('data_source_revoked', { defaultValue: 'Rights revoked. Uses that relied on them have stopped.' }));
      await refresh();
    },
    onError: error => { toast.error(getApiErrorMessage(error, t('data_source_revoke_failed', { defaultValue: 'The rights could not be revoked.' }))); },
  });
  const onRecord = async (rights: RightsRecord) => {
    try {
      await record.mutateAsync(rights);
      return true;
    } catch {
      // Shown by the mutation's onError; the form stays open with what was typed.
      return false;
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        photo="aerialFarmland"
        title={t('nav_data_sources', { defaultValue: 'Data sources' })}
        description={t('data_source_page_description', {
          defaultValue: "The outside data the platform uses, what each may be used for now, and the publisher's rights recorded for it.",
        })}
      />
      {notice && <p role="status" className="text-sm text-slate-700 dark:text-theme-text-secondary">{notice}</p>}
      {sources.isLoading && <p className="text-sm text-slate-600 dark:text-theme-text-muted">{t('common_loading', { defaultValue: 'Loading…' })}</p>}
      {sources.isError && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {getApiErrorMessage(sources.error, t('data_source_load_failed', { defaultValue: 'The data sources could not be loaded.' }))}
        </p>
      )}
      {sources.data?.map(source => (
        <SourceCard
          key={source.id}
          source={source}
          saving={record.isPending || revoke.isPending}
          onRecord={onRecord}
          onRevoke={sourceId => revoke.mutate(sourceId)}
        />
      ))}
    </div>
  );
}
