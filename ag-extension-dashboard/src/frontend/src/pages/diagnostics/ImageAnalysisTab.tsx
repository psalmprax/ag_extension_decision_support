import React from 'react';
import { OnDevicePhotoResult } from '@/components/edgeVision/OnDevicePhotoResult';
import { useLanguage } from '@/lib/LanguageContext';
import { usePhotoCheck } from './usePhotoCheck';
import { ImageUploadViewfinder } from './PhotoPicker';
import { AnalysisResultsHUD } from './PhotoResult';

export { AnalysisResultsHUD, type ImageAnalysisData } from './PhotoResult';

interface Props {
  cropType: string;
  setCropType: (val: string) => void;
  radiusClass: string;
  btnClass: string;
  t: (key: string) => string;
  addNotification: (notification: { type: string; message: string }) => void;
  getSeverityColor: (severity: string) => string;
  /** Opens the live camera scanner, which also works without a connection. */
  onOpenScanner: () => void;
  /** Shown under the photo, in the space beside a long result (the diagnosis history). */
  aside?: React.ReactNode;
  /** A past result opened from the history; shown until a new photo is chosen or checked. */
  saved?: React.ReactNode;
  /** A new photo is chosen or checked, so a past result makes way. */
  onNewCheck?: () => void;
}

/**
 * The leaf photo tab: the photo (and the history under it) on one side, the result on the
 * other. On a wide screen the result keeps to the screen's height and scrolls on its own, so a
 * long result does not leave an empty column beside it.
 */
export function ImageAnalysisTab({
  cropType,
  setCropType,
  getSeverityColor,
  onOpenScanner,
  addNotification,
  aside,
  saved,
  onNewCheck,
}: Props) {
  const { t } = useLanguage();
  const check = usePhotoCheck(cropType, addNotification);
  const newCheck = <A extends unknown[]>(action: (...args: A) => unknown) => (...args: A) => {
    onNewCheck?.();
    return action(...args);
  };

  const result = saved ?? (check.onDevice && !check.imageAnalysis ? (
    <OnDevicePhotoResult result={check.onDevice.result} reason={check.onDevice.reason} onCloudCheck={check.handleOnlineCheck} cloudBusy={check.isAnalyzingImage} />
  ) : (
    <AnalysisResultsHUD
      imageAnalysis={check.imageAnalysis}
      imagePreview={check.imagePreview}
      offlineQueued={check.offlineQueued}
      getSeverityColor={getSeverityColor}
      cropType={cropType}
    />
  ));

  return (
    // items-start: each column keeps its own height instead of stretching to the other.
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="space-y-5 min-w-0">
        <ImageUploadViewfinder
          cropType={cropType}
          setCropType={setCropType}
          imagePreview={check.imagePreview}
          selectedImage={check.selectedImage}
          onImageSelect={newCheck(check.handleImageSelect)}
          onRemoveImage={check.removeImage}
          onAnalyze={newCheck(check.handleAnalyzeImage)}
          isAnalyzing={check.isAnalyzingImage}
          onOpenScanner={onOpenScanner}
        />
        {aside}
      </div>

      <div
        role="region"
        aria-label={t('diagnosis_result_title', { defaultValue: 'Result' })}
        tabIndex={0}
        className="min-w-0 rounded-lg lg:sticky lg:top-4 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto overscroll-contain focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
      >
        {result}
      </div>
    </div>
  );
}
