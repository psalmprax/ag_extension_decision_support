import React, { useRef, useState } from 'react';
import { AdvisoryRatesNotice } from './advisoryStudio/AdvisoryRatesNotice';
import { Plus, AlertCircle, X } from 'lucide-react';
import apiClient from '@/api/client';
import { useQueryClient } from '@tanstack/react-query';
import { StudioSidebar } from './advisoryStudio/StudioSidebar';
import { SAVED_PROTOCOLS_KEY, type SavedProtocol } from './advisoryStudio/savedProtocols';
import { useLanguage } from '@/lib/LanguageContext';
import { DEFAULT_TEMPLATES, PALETTE_ITEMS, type PaletteItem, type WorkflowStep } from './advisoryStudio/studioModel';
import { StudioHeader } from './advisoryStudio/StudioHeader';
import { StepCard } from './advisoryStudio/StepCard';
import { PhonePreviewPanel } from './advisoryStudio/PhonePreviewPanel';
import { PageHeader } from '@/components/ui/PageHeader';
import { downloadJson } from '@/lib/downloadJson';
import { useAppStore } from '@/store/useAppStore';
import { browserWorkflowJournal, withWorkflowLock, workflowActorArgs } from './advisoryStudio/workflowRecoveryJournal';
import { confirmedVersion, recoverCommittedWorkflow } from './advisoryStudio/workflowWriteReceipt';
import { WorkflowRecoveryNotice } from './advisoryStudio/WorkflowRecoveryNotice';
import { createWorkflowRetry, isWorkflowConflict, type WriteAction } from './advisoryStudio/workflowRetry';

export function AdvisoryStudioPage() {
  const actorId = useAppStore(state => state.user?.id);
  const role = useAppStore(state => state.user?.role), tenantId = useAppStore(state => state.user?.tenantId);
  return <AdvisoryEditor key={JSON.stringify([actorId, role, tenantId === undefined ? 'unknown' : tenantId])} actorId={actorId} role={role} tenantId={tenantId} />;
}
function AdvisoryEditor({ actorId, role, tenantId }: { actorId?: string; role?: string; tenantId?: string | null }) {
  const { t } = useLanguage();
  const [workflowId, setWorkflowId] = useState<string | null>(null);
  const [title, setTitle] = useState(DEFAULT_TEMPLATES.maize_armyworm.title);
  const [description, setDescription] = useState(DEFAULT_TEMPLATES.maize_armyworm.description);
  const [category, setCategory] = useState(DEFAULT_TEMPLATES.maize_armyworm.category);
  const [status, setStatus] = useState<'draft' | 'published'>('draft');
  const [version, setVersion] = useState(1);
  const [steps, setSteps] = useState<WorkflowStep[]>(DEFAULT_TEMPLATES.maize_armyworm.steps);
  const [isSaving, setIsSaving] = useState(false);
  const writing = useRef(false);
  const [request] = useState(() => createWorkflowRetry(undefined, actorId ? browserWorkflowJournal(actorId) : undefined));
  const retry = useRef(request);
  const [pendingAction, setPendingAction] = useState<WriteAction | undefined>(request.action);
  const [conflict, setConflict] = useState(false);
  const [reviewRequired, setReviewRequired] = useState(false);
  const editorLocked = () => writing.current || retry.current.action !== undefined;
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState(() => request.storageUnavailable
    ? t('advisory_save_failed', { defaultValue: 'The draft could not be saved. Check your connection and try again.' }) : '');
  const queryClient = useQueryClient();
  const refreshSaved = () => queryClient.invalidateQueries({ queryKey: SAVED_PROTOCOLS_KEY });
  const handleOpenSaved = async (protocol: SavedProtocol) => {
    if (editorLocked()) return;
    if (reviewRequired) {
      writing.current = true;
      setIsSaving(true);
      try { await withWorkflowLock(actorId, async () => {
        const { data } = await apiClient.get<{ data: SavedProtocol }>(`/workflows/${encodeURIComponent(protocol.id)}`, ...workflowActorArgs(actorId, role, tenantId));
        if (data.data?.id !== protocol.id || !Number.isSafeInteger(data.data.version) || data.data.version < protocol.version
            || !Array.isArray(data.data.stepsJson) || !['draft', 'published'].includes(data.data.status)) throw new Error('Invalid saved protocol');
        protocol = data.data;
        retry.current.confirm();
      }); } catch {
        setErrorMsg(t('advisory_saved_error', { defaultValue: 'Saved protocols could not be loaded.' }));
        return;
      } finally { writing.current = false; setIsSaving(false); }
    }
    setErrorMsg('');
    setSaveSuccess(false);
    setReviewRequired(false);
    setWorkflowId(protocol.id);
    setTitle(protocol.title);
    setDescription(protocol.description ?? '');
    setCategory(protocol.category);
    setStatus(protocol.status);
    setVersion(protocol.version);
    setSteps(protocol.stepsJson as WorkflowStep[]);
  };
  const handleSelectTemplate = (key: string) => {
    if (editorLocked() || reviewRequired) return;
    const tpl = DEFAULT_TEMPLATES[key];
    if (!tpl) return;
    setTitle(tpl.title);
    setDescription(tpl.description);
    setCategory(tpl.category);
    setSteps(tpl.steps);
    setStatus('draft');
    setWorkflowId(null);
    setVersion(1);
  };
  const handleAddBlock = (item: PaletteItem) => {
    if (editorLocked() || reviewRequired) return;
    const newStep: WorkflowStep = {
      id: `step-${Date.now()}`,
      type: item.type,
      title: item.title,
      icon: item.icon,
      config: { ...item.defaultConfig },
    };
    setSteps((prev) => [...prev, newStep]);
  };
  const handleMoveStep = (index: number, direction: 'up' | 'down') => {
    if (editorLocked() || reviewRequired) return;
    const targetIdx = direction === 'up' ? index - 1 : index + 1;
    if (targetIdx < 0 || targetIdx >= steps.length) return;

    setSteps((prev) => {
      const copy = [...prev];
      const temp = copy[index]!;
      copy[index] = copy[targetIdx]!;
      copy[targetIdx] = temp;
      return copy;
    });
  };
  const handleDeleteStep = (index: number) => {
    if (editorLocked() || reviewRequired) return;
    setSteps((prev) => prev.filter((_, idx) => idx !== index));
  };
  const handleUpdateCondition = (index: number, condition: string) => {
    if (editorLocked() || reviewRequired) return;
    setSteps((prev) => {
      const copy = [...prev];
      if (copy[index]) {
        copy[index] = { ...copy[index], condition: condition || undefined };
      }
      return copy;
    });
  };
  const handleSaveDraft = async () => {
    if (writing.current || retry.current.restored || conflict || reviewRequired || (retry.current.action && retry.current.action !== 'save')) return;
    writing.current = true;
    setIsSaving(true);
    setErrorMsg('');
    setSaveSuccess(false);
    try { await withWorkflowLock(actorId, async () => {
      if (workflowId) {
        const endpoint = `/workflows/${workflowId}`;
        const payload = retry.current.prepare('save', endpoint, { title, description, category, status, stepsJson: steps, expectedVersion: version });
        const res = await apiClient.put(endpoint, payload, ...workflowActorArgs(actorId, role, tenantId));
        const nextVersion = confirmedVersion(res.data?.data, workflowId, version + 1);
        retry.current.confirm(); setVersion(nextVersion);
      } else {
        const payload = retry.current.prepare('save', '/workflows', { title, description, category, status: 'draft', stepsJson: steps });
        const res = await apiClient.post('/workflows', payload, ...workflowActorArgs(actorId, role, tenantId));
        const created = res.data?.data;
        const createdVersion = confirmedVersion(created, undefined, 1);
        retry.current.confirm(); setWorkflowId(created.id); setVersion(createdVersion);
      }
      setSaveSuccess(true);
      void refreshSaved();
      setTimeout(() => setSaveSuccess(false), 3000);
    }); } catch (error) {
      setConflict(isWorkflowConflict(error));
      console.warn('Failed to save workflow');
      setErrorMsg(t('advisory_save_failed', { defaultValue: 'The draft could not be saved. Check your connection and try again.' }));
    } finally {
      writing.current = false;
      setPendingAction(retry.current.action);
      setIsSaving(false);
    }
  };
  const handlePublish = async () => {
    if (writing.current || retry.current.restored || conflict || reviewRequired || (retry.current.action && retry.current.action !== 'publish')) return;
    writing.current = true;
    setIsSaving(true);
    setErrorMsg('');
    setSaveSuccess(false);
    try { await withWorkflowLock(actorId, async () => {
      const snapshot = { title, description, category, stepsJson: steps };
      let activeId = workflowId;
      let expectedVersion = version;
      const creating = !activeId;
      if (!activeId) {
        const createPayload = retry.current.prepare('publish', '/workflows', { ...snapshot, status: 'draft' });
        const createRes = await apiClient.post('/workflows', createPayload, ...workflowActorArgs(actorId, role, tenantId));
        const created = createRes.data?.data;
        expectedVersion = confirmedVersion(created, undefined, 1);
        activeId = created.id as string;
        setWorkflowId(activeId); setVersion(expectedVersion);
      }
      const endpoint = `/workflows/${activeId}/publish`;
      const payload = creating
        ? retry.current.advancePublication(endpoint, { ...snapshot, expectedVersion })
        : retry.current.prepare('publish', endpoint, { ...snapshot, expectedVersion });
      const publishRes = await apiClient.post(endpoint, payload, ...workflowActorArgs(actorId, role, tenantId));
      const published = publishRes.data?.data;
      if (published?.status !== 'published') throw new Error('Workflow publication was not confirmed');
      const nextVersion = confirmedVersion(published, activeId, expectedVersion + 1);
      retry.current.confirm(); setVersion(nextVersion); setStatus('published');
      setSaveSuccess(true);
      void refreshSaved();
      setTimeout(() => setSaveSuccess(false), 3000);
    }); } catch (error) {
      setConflict(isWorkflowConflict(error));
      console.warn('Failed to publish workflow');
      setErrorMsg(t('advisory_publish_failed', { defaultValue: 'The protocol could not be published. Try again.' }));
    } finally {
      writing.current = false;
      setPendingAction(retry.current.action);
      setIsSaving(false);
    }
  };
  const handleExportJson = () =>
    downloadJson(`workflow-${title.toLowerCase().replace(/\s+/g, '-')}-v${version}.json`, { title, description, category, version, status, steps });
  return (
    <div className="space-y-6">
    <PageHeader photo="farmerInspecting" title={t('nav_advisory_studio')}
      description={t('advisory_studio_desc', { defaultValue: 'Build step-by-step advice for a crop and preview what officers see on their phones.' })} />
    <div className="min-h-screen bg-white dark:bg-theme-bg-primary text-slate-800 dark:text-theme-text-primary flex flex-col rounded-lg border border-slate-900/[0.08] dark:border-white/[0.08] overflow-hidden">
      <StudioHeader title={title} setTitle={value => { if (!editorLocked() && !reviewRequired) setTitle(value); }} status={status} version={version}
        isSaving={isSaving} pendingAction={pendingAction} conflict={conflict || reviewRequired || request.restored || request.storageUnavailable} handleSelectTemplate={handleSelectTemplate}
        handleExportJson={handleExportJson} handleSaveDraft={handleSaveDraft} handlePublish={handlePublish} />
      <AdvisoryRatesNotice />
      {saveSuccess && (
        <div className="bg-slate-50 dark:bg-white/[0.04] border-b border-emerald-500/30 px-6 py-2 flex items-center justify-between text-sm text-emerald-800 dark:text-emerald-200">
          <span role="status">
            {status === 'published'
              ? t('advisory_published', { defaultValue: 'Published.' })
              : t('ui_advisory_studio_page_workflow_schema_synchronized_and_rea')}
          </span>
          <button type="button" onClick={() => setSaveSuccess(false)} aria-label={t('common_close', { defaultValue: 'Close' })} className="text-slate-400 hover:text-slate-900 dark:hover:text-white">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="bg-slate-50 dark:bg-white/[0.04] border-b border-rose-500/30 px-6 py-2 text-xs text-rose-300 font-normal flex items-center gap-1.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span role="alert">{errorMsg}</span>
        </div>
      )}
      {!isSaving && (pendingAction || reviewRequired) && (
        <WorkflowRecoveryNotice reviewing={reviewRequired} conflict={conflict || request.restored} onReview={async () => {
          if (writing.current) return;
          writing.current = true; setIsSaving(true);
          let recovered: SavedProtocol | undefined;
          try { await withWorkflowLock(actorId, async () => {
            if (!conflict && retry.current.requestKey) {
              try { recovered = await recoverCommittedWorkflow(retry.current.requestKey, actorId, role, tenantId); }
              catch { /* Unavailable is not proof of failure; require manual review. */ }
            }
            if (recovered) retry.current.confirm(); else retry.current.review();
          }); } catch { setErrorMsg(t('advisory_saved_error', { defaultValue: 'Saved protocols could not be loaded.' })); return; }
          finally { writing.current = false; setIsSaving(false); }
          setPendingAction(undefined); setConflict(false); setErrorMsg(''); void refreshSaved();
          if (recovered) await handleOpenSaved(recovered); else setReviewRequired(true);
        }} />
      )}
      <div className="flex-1 flex flex-col lg:flex-row lg:overflow-hidden">
        <StudioSidebar workflowId={workflowId} handleOpenSaved={handleOpenSaved} handleAddBlock={handleAddBlock} />

        <main className="flex-1 bg-white dark:bg-theme-bg-primary p-4 sm:p-6 lg:overflow-y-auto flex flex-col items-center">
          <div className="w-full max-w-2xl">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-medium text-slate-800 dark:text-theme-text-primary">{t('ui_advisory_studio_page_protocol_decision_canvas')}</h2>
                <span className="text-xs px-2 py-0.5 rounded bg-slate-100 dark:bg-white/[0.07] text-slate-500 border border-slate-900/[0.08] dark:border-white/[0.08] tabular-nums">
                  {t('ui_advisory_studio_page_steps', { length: steps.length })}
                </span>
              </div>
              <button
                type="button"
                disabled={isSaving || !!pendingAction || reviewRequired}
                onClick={() => { if (!editorLocked() && !reviewRequired) setSteps([]); }}
                className="text-xs text-slate-400 hover:text-rose-400 transition-colors"
              >
                {t('ui_advisory_studio_page_clear_canvas')}
              </button>
            </div>

            <div className="space-y-3">
              {steps.map((step, idx) => (
                <StepCard
                  key={step.id}
                  step={step}
                  index={idx}
                  totalSteps={steps.length}
                  onMoveUp={() => handleMoveStep(idx, 'up')}
                  onMoveDown={() => handleMoveStep(idx, 'down')}
                  onDelete={() => handleDeleteStep(idx)}
                  onUpdateCondition={(cond) => handleUpdateCondition(idx, cond)}
                />
              ))}
            </div>

            <div className="mt-6 flex justify-center">
              <button
                type="button"
                onClick={() => handleAddBlock(PALETTE_ITEMS[0]!)}
                className="px-4 py-2 rounded-lg bg-slate-50 dark:bg-white/[0.04] border border-dashed border-slate-900/[0.08] dark:border-white/[0.08] hover:border-slate-500 text-slate-400 hover:text-slate-800 dark:hover:text-theme-text-primary text-xs font-medium transition flex items-center gap-2"
              >
                <Plus className="w-4 h-4" />
                <span>{t('ui_advisory_studio_page_add_step_to_protocol')}</span>
              </button>
            </div>
          </div>
        </main>

        <PhonePreviewPanel steps={steps} />
      </div>
    </div>
    </div>
  );
}
