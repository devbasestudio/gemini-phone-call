const FRAME_INTERVAL_MS = 1200;
const MAX_FRAME_WIDTH = 1280;

export async function createScreenStreamer({ onFrame, onStop, onError }) {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: 5,
      width: { ideal: MAX_FRAME_WIDTH },
    },
    audio: false,
  });

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  let timer = window.setInterval(captureFrame, FRAME_INTERVAL_MS);

  const stop = () => {
    if (timer) {
      window.clearInterval(timer);
      timer = undefined;
    }
    stream.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    onStop?.();
  };

  stream.getVideoTracks()[0]?.addEventListener('ended', stop, { once: true });
  window.setTimeout(captureFrame, 250);

  function captureFrame() {
    try {
      if (!video.videoWidth || !video.videoHeight) return;

      const scale = Math.min(1, MAX_FRAME_WIDTH / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      onFrame?.(dataUrl.split(',')[1], 'image/jpeg');
    } catch (error) {
      onError?.(error);
    }
  }

  return { stop };
}
