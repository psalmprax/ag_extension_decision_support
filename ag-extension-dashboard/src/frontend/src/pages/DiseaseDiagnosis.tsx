import React, { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import {
  Activity,
  Camera,
  FlaskConical,
  Layers,
  Search,
  Video,
} from 'lucide-react';
import { useLanguage } from '../lib/LanguageContext';
import { useThemeClasses } from '@/hooks/useThemeClasses';
import { useAppStore } from '../store/useAppStore';
import { getDiseaseInfo, getAllDiseases, getSavedDiagnosisResult, type DiagnosisHistoryEntry, type DiseaseInfo } from '../api/diseaseService';

// Import sub-components
import { SymptomDiagnosisTab } from './diagnostics/SymptomDiagnosisTab';
import { ImageAnalysisTab, type ImageAnalysisData } from './diagnostics/ImageAnalysisTab';
import { SavedPhotoResult } from './diagnostics/SavedPhotoResult';
import { SoilDiagnosticsTab } from './diagnostics/SoilDiagnosticsTab';
import { DiseaseLibraryTab } from './diagnostics/DiseaseLibraryTab';
import { DiseaseInfoModal } from './diagnostics/DiseaseInfoModal';
import { EdgeVisionScannerModal } from '@/components/EdgeVisionScannerModal';
import { VideoAnalysisTab } from './diagnostics/VideoAnalysisTab';
import { DiagnosisTestingTab } from '@/components/diagnosisTests/DiagnosisTestingTab';

type DiagnosisTab = 'symptoms' | 'image' | 'video' | 'soil' | 'library' | 'testing';
import { DiagnosisHistoryPanel } from './diagnostics/DiagnosisHistoryPanel';
import { PageHeader } from '@/components/ui/PageHeader';
import { TAB_ROW, tabButtonClass } from '@/components/ui/controlStyles';

export function DiseaseDiagnosis() {
  const online = useOnlineStatus();
  const { t } = useLanguage();
  const { radiusClass, btnClass } = useThemeClasses();
  const { addNotification, user } = useAppStore();
  const canTest = user?.role === 'admin' || user?.role === 'regional_manager';

  // Shared State
  const [activeTab, setActiveTab] = useState<DiagnosisTab>('image');
  const [cropType, setCropType] = useState('');

  // Disease Library State
  const [allDiseases, setAllDiseases] = useState<string[]>([]);

  // Modal State
  const [selectedDisease, setSelectedDisease] = useState<string | null>(null);
  const [diseaseInfo, setDiseaseInfo] = useState<DiseaseInfo | null>(null);
  const [isLoadingInfo, setIsLoadingInfo] = useState(false);
  const [showScannerModal, setShowScannerModal] = useState(false);

  // A past photo check opened from the history, shown in the photo tab's result column.
  const [openedEntry, setOpenedEntry] = useState<DiagnosisHistoryEntry | null>(null);
  const savedResult = useQuery({
    queryKey: ['ai', 'diseases', 'history', 'result', openedEntry?.id],
    queryFn: async () => (await getSavedDiagnosisResult<ImageAnalysisData>(openedEntry?.id ?? '')).data,
    enabled: !!openedEntry,
    retry: false,
  });
  const openHistoryEntry = (entry: DiagnosisHistoryEntry) => {
    setActiveTab('image');
    setOpenedEntry(entry);
  };

  // Load available diseases
  useEffect(() => {
    const loadDiseases = async () => {
      try {
        const res = await getAllDiseases();
        if (res.success) {
          setAllDiseases(res.data);
        }
      } catch (error) {
        console.error('Failed to load diseases:', error);
      }
    };
    loadDiseases();
  }, []);

  const handleViewDiseaseInfo = async (diseaseName: string) => {
    setSelectedDisease(diseaseName);
    setIsLoadingInfo(true);
    try {
      const res = await getDiseaseInfo(diseaseName);
      if (res.success) {
        setDiseaseInfo(res.data);
      }
    } catch (error) {
      console.error('Failed to load disease info:', error);
    } finally {
      setIsLoadingInfo(false);
    }
  };

  const getSeverityColor = (severity: string) => {
    switch (severity.toLowerCase()) {
      case 'mild':
        return 'text-emerald-400 bg-emerald-500/10 border border-emerald-500/30';
      case 'moderate':
        return 'text-amber-400 bg-amber-500/10 border border-amber-500/30';
      case 'severe':
        return 'text-rose-400 bg-rose-500/10 border border-rose-500/30';
      default:
        return 'text-slate-400 bg-slate-500/10 border border-slate-500/30';
    }
  };

  const history = <DiagnosisHistoryPanel onOpen={openHistoryEntry} openedId={openedEntry?.id ?? null} />;

  return (
    <div className="space-y-6">
        <PageHeader photo="leafCloseUp"
          title={t('ui_disease_diagnosis_crop_doctor_plant_pathology_clinic')}
          description={t('ui_disease_diagnosis_upload_a_photo_or_video_or_describe')}
          meta={
            <span role="status" className="inline-flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${online ? 'bg-emerald-600' : 'bg-amber-500'}`} aria-hidden="true" />
              {online
                ? t('diagnosis_online', { defaultValue: 'Online: analysis available' })
                : t('diagnosis_offline', { defaultValue: 'Offline: analysis needs a connection' })}
            </span>
          }
        />

        {/* Diagnostic tabs */}
        <div className={TAB_ROW} role="tablist">
          {[
            { id: 'image', label: t('diagnosis_tab_photo', { defaultValue: 'Leaf photo' }), icon: Camera },
            { id: 'video', label: t('diagnosis_tab_video', { defaultValue: 'Video' }), icon: Video },
            { id: 'symptoms', label: t('diagnosis_tab_symptoms', { defaultValue: 'Describe symptoms' }), icon: Activity },
            { id: 'soil', label: t('diagnosis_tab_soil', { defaultValue: 'Soil' }), icon: Layers },
            { id: 'library', label: t('diagnosis_tab_library', { defaultValue: 'Disease library' }), icon: Search },
            ...(canTest ? [{ id: 'testing', label: t('diagnosis_tab_testing', { defaultValue: 'Testing' }), icon: FlaskConical }] : []),
          ].map(tab => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id as DiagnosisTab)}
              className={tabButtonClass(activeTab === tab.id)}
            >
              <tab.icon className="w-4 h-4" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* Tab content on one card; the photo tab's two panels are cards themselves, so they sit on the page. */}
        <div className={activeTab === 'image' ? 'text-slate-800 dark:text-theme-text-primary' : 'bg-white dark:bg-white/[0.03] border border-slate-900/[0.08] dark:border-white/[0.08] rounded-lg p-5 sm:p-6 text-slate-800 dark:text-theme-text-primary'}>
          {activeTab === 'symptoms' && (
            <SymptomDiagnosisTab
              cropType={cropType}
              setCropType={setCropType}
              radiusClass={radiusClass}
              btnClass={btnClass}
              t={t}
              addNotification={
                addNotification as unknown as (n: { type: string; message: string }) => void
              }
              onViewDiseaseInfo={handleViewDiseaseInfo}
              getSeverityColor={getSeverityColor}
            />
          )}

          {activeTab === 'image' && (
            <ImageAnalysisTab
              cropType={cropType}
              setCropType={setCropType}
              radiusClass={radiusClass}
              btnClass={btnClass}
              t={t}
              addNotification={
                addNotification as unknown as (n: { type: string; message: string }) => void
              }
              getSeverityColor={getSeverityColor}
              onOpenScanner={() => setShowScannerModal(true)}
              aside={history}
              onNewCheck={() => setOpenedEntry(null)}
              saved={openedEntry && (
                <SavedPhotoResult
                  createdAt={openedEntry.createdAt}
                  result={{ isLoading: savedResult.isLoading, isError: savedResult.isError, data: savedResult.data, retry: () => void savedResult.refetch() }}
                  onClose={() => setOpenedEntry(null)}
                  getSeverityColor={getSeverityColor}
                />
              )}
            />
          )}

          {activeTab === 'video' && <VideoAnalysisTab />}
          {activeTab === 'testing' && canTest && <DiagnosisTestingTab />}

          {activeTab === 'soil' && (
            <SoilDiagnosticsTab
              cropType={cropType}
              setCropType={setCropType}
              radiusClass={radiusClass}
              btnClass={btnClass}
              addNotification={
                addNotification as unknown as (n: { type: string; message: string }) => void
              }
            />
          )}

          {activeTab === 'library' && (
            <DiseaseLibraryTab
              allDiseases={allDiseases}
              radiusClass={radiusClass}
              onViewDiseaseInfo={handleViewDiseaseInfo}
            />
          )}
        </div>

        {/* Everything the signed-in account has concluded so far; the photo tab shows it beside its result. */}
        {activeTab !== 'image' && history}

        {/* Disease Info Modal */}
        <DiseaseInfoModal
          selectedDisease={selectedDisease}
          setSelectedDisease={setSelectedDisease}
          isLoadingInfo={isLoadingInfo}
          diseaseInfo={diseaseInfo}
          radiusClass={radiusClass}
        />

        {/* Offline Edge Camera Scanner Modal */}
        <EdgeVisionScannerModal
          isOpen={showScannerModal}
          onClose={() => setShowScannerModal(false)}
          defaultCrop={cropType || 'Maize'}
        />
      </div>
  );
}

export default DiseaseDiagnosis;
