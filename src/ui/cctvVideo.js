/**
 * Paint a second surface from the projection decoder, bounded to 640px/15 fps
 * unless the caller asks otherwise: the camera theater asks for the width the
 * canvas is shown at (`drawWidth`, never wider than the source) and a faster
 * pace (`frameRate`). A new size is painted in the frame it is set, so a
 * resize never leaves the canvas blank.
 */
export function createCctvVideoSurface(
  canvas,
  getVideo,
  {
    requestFrame = requestAnimationFrame,
    cancelFrame = cancelAnimationFrame,
    drawWidth = () => 640,
    frameRate = () => 15,
  } = {},
) {
  const ctx = canvas.getContext('2d');
  let handle = 0;
  let stopped = false;
  let previous = null;
  let previousTime = -1;
  let paintedAt = -Infinity;
  const widthFor = (video) => {
    let asked = 640;
    try {
      asked = Number(drawWidth(video));
    } catch {
      asked = 640;
    }
    const width =
      Number.isFinite(asked) && asked >= 1 ? Math.floor(asked) : 640;
    return Math.min(width, video.videoWidth);
  };
  const stepMs = () => {
    let fps = 15;
    try {
      fps = Number(frameRate());
    } catch {
      fps = 15;
    }
    return 1000 / (Number.isFinite(fps) && fps > 0 ? Math.min(fps, 60) : 15);
  };
  const paint = (now) => {
    if (stopped) return;
    const video = getVideo();
    if (video !== previous) {
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      previous = video;
      previousTime = -1;
      // Paint the new element in this same frame: no blank frame between.
      paintedAt = -Infinity;
    }
    if (
      ctx &&
      video?.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
    ) {
      const width = widthFor(video);
      const height = Math.max(
        1,
        Math.round((width * video.videoHeight) / video.videoWidth),
      );
      const resized = canvas.width !== width || canvas.height !== height;
      if (
        resized ||
        (now - paintedAt >= stepMs() && video.currentTime !== previousTime)
      ) {
        if (resized) {
          canvas.width = width;
          canvas.height = height;
        }
        try {
          ctx.drawImage(video, 0, 0, width, height);
          previousTime = video.currentTime;
          paintedAt = now;
        } catch {
          /* A resolution/decode transition retries on the next frame. */
        }
      }
    }
    handle = requestFrame(paint);
  };
  handle = requestFrame(paint);
  return {
    stop() {
      stopped = true;
      cancelFrame(handle);
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}
