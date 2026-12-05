// Safari and Firefox may start the download after the click returns.
const REVOKE_DELAY_MS = 10_000;

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

/** Local time, e.g. fog-mirror-20261205-143012-timelapse.gif. */
export function timestampName(ext: string, suffix?: string): string {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  const time = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `fog-mirror-${date}-${time}${suffix ? `-${suffix}` : ""}.${ext}`;
}
