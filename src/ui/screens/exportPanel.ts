import { extensionFor } from "../../capture/mediaTypes";
import { saveBlob, timestampName } from "../../capture/saveBlob";
import type { Timelapse } from "../../capture/timelapse";
import { h } from "../dom";

// A single frame is a picture, not a time-lapse.
const MIN_FRAMES = 2;

type Format = "video" | "gif";

export interface ExportPanelOptions {
  kind: "clip" | "timelapse";
  clip?: Blob;
  timelapse?: Timelapse;
  mime: string | null;
  onClose(): void;
}

export function openExportPanel(root: HTMLElement, opts: ExportPanelOptions): () => void {
  const title = h("h2", { tabIndex: -1 }, opts.kind === "clip" ? "Clip" : "Time-lapse");
  const body = h("div", { class: "export-body" });
  const close = h(
    "button",
    { type: "button", class: "close", on: { click: () => opts.onClose() } },
    "Close",
  );
  const panel = h(
    "div",
    {
      class: "overlay export-panel",
      role: "dialog",
      ariaModal: "true",
      ariaLabel: title.textContent,
    },
    close,
    h("article", {}, title, body),
  );

  let previewUrl: string | null = null;
  // Bumped on every new export and on close so a slow encode cannot overwrite newer state.
  let token = 0;
  let exportAbort: AbortController | null = null;

  function cancelExport(): void {
    exportAbort?.abort();
    exportAbort = null;
  }

  function revokePreview(): void {
    if (previewUrl !== null) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
  }

  function showResult(blob: Blob, ext: string, format: Format | "clip"): void {
    revokePreview();
    previewUrl = URL.createObjectURL(blob);
    const preview =
      format === "gif"
        ? h("img", { class: "export-preview", src: previewUrl, alt: "Time-lapse preview" })
        : h("video", {
            class: "export-preview",
            src: previewUrl,
            controls: true,
            loop: true,
            muted: true,
            playsInline: true,
            autoplay: true,
          });
    const suffix = opts.kind === "timelapse" ? "timelapse" : undefined;
    const download = h(
      "button",
      {
        type: "button",
        class: "primary",
        on: { click: () => saveBlob(blob, timestampName(ext, suffix)) },
      },
      "Download",
    );
    body.append(preview, h("div", { class: "export-actions" }, download));
  }

  function showClip(): void {
    const { clip } = opts;
    if (clip === undefined) return;
    showResult(clip, extensionFor(opts.mime ?? clip.type), "clip");
  }

  function showTimelapse(format: Format): void {
    const { timelapse } = opts;
    if (timelapse === undefined) return;
    token += 1;
    const mine = token;
    cancelExport();
    revokePreview();
    body.replaceChildren();
    if (!timelapse.isActive && timelapse.frameCount === 0) {
      const start = h(
        "button",
        {
          type: "button",
          class: "primary",
          on: {
            click: () => {
              timelapse.start();
              showTimelapse(format);
            },
          },
        },
        "Start recording a time-lapse",
      );
      body.append(h("div", { class: "export-actions" }, start));
      return;
    }
    if (timelapse.frameCount < MIN_FRAMES) {
      body.append(h("p", {}, "Nothing recorded yet. Keep using the mirror and come back."));
      return;
    }
    const videoOk = opts.mime !== null;
    const pick = (f: Format): HTMLButtonElement =>
      h(
        "button",
        {
          type: "button",
          ariaPressed: String(f === format),
          disabled: f === "video" && !videoOk,
          on: { click: () => showTimelapse(f) },
        },
        f === "video" ? "Video" : "GIF",
      );
    const progress = h("progress", { max: 1, value: 0 });
    body.append(
      h("div", { class: "export-actions" }, pick("video"), pick("gif")),
      h("p", {}, `${timelapse.frameCount} frames`),
      progress,
    );
    const onProgress = (fraction: number): void => {
      if (mine === token) progress.value = fraction;
    };
    const controller = new AbortController();
    exportAbort = controller;
    const { signal } = controller;
    // The video is paced with timers that background tabs stretch to a second or more.
    if (format === "video") {
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.hidden) controller.abort();
        },
        { signal },
      );
    }
    const encode =
      format === "video"
        ? timelapse.exportVideo(onProgress, signal)
        : timelapse.exportGif(onProgress, signal);
    encode.then(
      (blob) => {
        if (mine !== token) return;
        progress.remove();
        const ext = format === "gif" || opts.mime === null ? "gif" : extensionFor(opts.mime);
        showResult(blob, ext, format);
        body.append(
          h(
            "div",
            { class: "export-actions" },
            h(
              "button",
              {
                type: "button",
                on: {
                  click: () => {
                    timelapse.reset();
                    timelapse.start();
                    showTimelapse(format);
                  },
                },
              },
              "Start a new time-lapse",
            ),
          ),
        );
      },
      (err: unknown) => {
        // Format switches and close bump the token first, so an abort seen here is the hidden tab.
        if (mine !== token) return;
        progress.remove();
        if (err instanceof DOMException && err.name === "AbortError") {
          body.append(
            h("p", {}, "Keep this tab open while the video is made."),
            h(
              "div",
              { class: "export-actions" },
              h(
                "button",
                { type: "button", class: "primary", on: { click: () => showTimelapse(format) } },
                "Try again",
              ),
            ),
          );
          return;
        }
        body.append(h("p", {}, "This time-lapse could not be encoded in this browser."));
      },
    );
  }

  if (opts.kind === "clip") showClip();
  else showTimelapse(opts.mime === null ? "gif" : "video");

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") opts.onClose();
  };
  document.addEventListener("keydown", onKeydown);
  root.append(panel);
  title.focus();

  return () => {
    token += 1;
    cancelExport();
    revokePreview();
    document.removeEventListener("keydown", onKeydown);
    panel.remove();
  };
}
