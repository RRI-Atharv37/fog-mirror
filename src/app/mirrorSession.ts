import { createGl, detectCaps, type GpuCaps } from "../gl/context";
import { computeCrop } from "../media/mirrorSpace";
import { Renderer } from "../render/renderer";
import { hideHint, showHint } from "../ui/hints";
import { debugLog, isDebug } from "./debug";
import { FrameClock, type FrameStats } from "./frameClock";

const MAX_PIXEL_RATIO = 1.5;
const MAX_LONG_SIDE_PX = 2560;
const RESTORE_DELAY_MS = 1000;

export interface MirrorStats extends FrameStats {
  canvasW: number;
  canvasH: number;
  floatTargets: GpuCaps["floatTargets"];
  renderer: string;
}

export interface MirrorSession {
  getStats(): MirrorStats;
  dispose(): void;
}

export function createMirrorSession(opts: {
  canvas: HTMLCanvasElement;
  video: HTMLVideoElement;
}): MirrorSession | null {
  const { canvas, video } = opts;
  const created = createGl(canvas);
  if (created === null) return null;
  const { gl } = created;
  let caps = created.caps;
  let renderer: Renderer | null = new Renderer(gl);
  const clock = new FrameClock();

  let rafId = 0;
  let lost = false;
  let restoreTimer = 0;
  // Without requestVideoFrameCallback every frame is uploaded, which is
  // wasteful for a 30 fps camera on a 60 Hz display but always correct.
  const hasFrameCallback = "requestVideoFrameCallback" in video;
  let newVideoFrame = true;
  let frameCallbackId = 0;

  function watchVideoFrames(): void {
    frameCallbackId = video.requestVideoFrameCallback(() => {
      newVideoFrame = true;
      watchVideoFrames();
    });
  }
  if (hasFrameCallback) watchVideoFrames();

  // Called with the canvas laid out by CSS; the backing store follows it.
  function fitCanvas(): void {
    const ratio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    let w = Math.max(1, Math.round(canvas.clientWidth * ratio));
    let h = Math.max(1, Math.round(canvas.clientHeight * ratio));
    const shrink = Math.min(1, MAX_LONG_SIDE_PX / Math.max(w, h));
    w = Math.max(1, Math.round(w * shrink));
    h = Math.max(1, Math.round(h * shrink));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    renderer?.resize(w, h);
  }

  function frame(now: number): void {
    rafId = requestAnimationFrame(frame);
    clock.tick(now);
    if (renderer === null || video.videoWidth === 0) return;
    if (!hasFrameCallback || newVideoFrame) {
      renderer.uploadVideo(video);
      newVideoFrame = false;
    }
    renderer.render({
      crop: computeCrop(video.videoWidth, video.videoHeight, canvas.width, canvas.height),
    });
  }

  function onContextLost(event: Event): void {
    // Without preventDefault the browser never fires webglcontextrestored.
    event.preventDefault();
    lost = true;
    cancelAnimationFrame(rafId);
    renderer = null;
    showHint("gl-lost", "Graphics reset, restoring...");
    debugLog("webgl context lost");
  }

  function onContextRestored(): void {
    caps = detectCaps(gl);
    renderer = new Renderer(gl);
    fitCanvas();
    newVideoFrame = true;
    lost = false;
    hideHint("gl-lost");
    debugLog("webgl context restored");
    rafId = requestAnimationFrame(frame);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key.toLowerCase() !== "l" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!isDebug() || lost) return;
    const ext = gl.getExtension("WEBGL_lose_context");
    if (ext === null) return;
    ext.loseContext();
    restoreTimer = window.setTimeout(() => ext.restoreContext(), RESTORE_DELAY_MS);
  }

  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);
  window.addEventListener("keydown", onKeyDown);
  const resizeObserver = new ResizeObserver(fitCanvas);
  resizeObserver.observe(canvas);
  fitCanvas();
  rafId = requestAnimationFrame(frame);

  return {
    getStats: () => ({
      ...clock.stats(),
      canvasW: canvas.width,
      canvasH: canvas.height,
      floatTargets: caps.floatTargets,
      renderer: caps.renderer,
    }),
    dispose() {
      cancelAnimationFrame(rafId);
      window.clearTimeout(restoreTimer);
      if (hasFrameCallback) video.cancelVideoFrameCallback(frameCallbackId);
      resizeObserver.disconnect();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      window.removeEventListener("keydown", onKeyDown);
      hideHint("gl-lost");
      renderer?.dispose();
      renderer = null;
    },
  };
}
