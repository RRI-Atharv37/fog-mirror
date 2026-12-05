const IDLE_RESET_MS = 60_000;
const KIOSK = new URLSearchParams(location.search).get("kiosk") === "1";

export function isKiosk(): boolean {
  return KIOSK;
}

/** Tells the installation when nobody has been at the glass long enough to wipe it for the next visitor. */
export class IdleReset {
  private lastPresentAt = 0;
  private fired = false;

  /** True once per absence, when it reaches IDLE_RESET_MS. */
  update(anyPresence: boolean, now: number): boolean {
    if (anyPresence || this.lastPresentAt === 0) {
      this.lastPresentAt = now;
      this.fired = false;
      return false;
    }
    if (this.fired || now - this.lastPresentAt < IDLE_RESET_MS) return false;
    this.fired = true;
    return true;
  }
}
