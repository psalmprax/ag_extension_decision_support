/** The longest side of a captured still; the check shrinks it further before sending. */
const MAX_SIDE = 1600;

/**
 * The picture a video is showing right now, as a JPEG data URL; null before the video has a
 * frame. A call's video comes from a MediaStream, so the canvas is never tainted.
 */
export function captureFrame(video: HTMLVideoElement): string | null {
  const { videoWidth: width, videoHeight: height } = video;
  if (!width || !height) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.9);
}
