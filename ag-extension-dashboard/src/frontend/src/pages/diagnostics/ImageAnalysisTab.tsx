import { OnDevicePhotoResult } from '@/components/edgeVision/OnDevicePhotoResult';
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
}

export function ImageAnalysisTab({
  cropType,
  setCropType,
  radiusClass: _radiusClass,
  btnClass: _btnClass,
  t: _t,
  addNotification,
  getSeverityColor,
  onOpenScanner,
}: Props) {
  const check = usePhotoCheck(cropType, addNotification);

  return (
    // items-start: the photo panel keeps its own height instead of stretching to a long result.
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <ImageUploadViewfinder
        cropType={cropType}
        setCropType={setCropType}
        imagePreview={check.imagePreview}
        selectedImage={check.selectedImage}
        onImageSelect={check.handleImageSelect}
        onRemoveImage={check.removeImage}
        onAnalyze={check.handleAnalyzeImage}
        isAnalyzing={check.isAnalyzingImage}
        onOpenScanner={onOpenScanner}
      />

      {check.onDevice && !check.imageAnalysis ? (
        <OnDevicePhotoResult result={check.onDevice.result} reason={check.onDevice.reason} onCloudCheck={check.handleOnlineCheck} cloudBusy={check.isAnalyzingImage} />
      ) : (
        <AnalysisResultsHUD
          imageAnalysis={check.imageAnalysis}
          imagePreview={check.imagePreview}
          offlineQueued={check.offlineQueued}
          getSeverityColor={getSeverityColor}
          cropType={cropType}
        />
      )}
    </div>
  );
}
