export type SceneId = "breath" | "shower";
export type TierId = "high" | "medium" | "low";

export interface Settings {
  scene: SceneId;
  micEnabled: boolean;
  brushAuto: boolean;
  brushSize: number;
  tierOverride: TierId | null;
  mlBreath: boolean;
  parallax: boolean;
  steam: boolean;
  gestureReactions: boolean;
  debug: boolean;
}

const STORAGE_KEY = "fogmirror.settings.v1";

const DEFAULTS: Settings = {
  scene: "breath",
  micEnabled: true,
  brushAuto: true,
  brushSize: 0.025,
  tierOverride: null,
  mlBreath: false,
  parallax: true,
  steam: true,
  gestureReactions: true,
  debug: false,
};

// Authoritative copy once loaded, so settings still work for the session when
// localStorage throws (private windows, storage disabled).
let current: Settings | null = null;

function readStorage(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStorage(value: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Quota or disabled storage: the in-memory copy keeps the session working.
  }
}

function parseStored(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function validate(stored: Record<string, unknown>): Settings {
  const { scene, brushSize, tierOverride } = stored;
  return {
    scene: scene === "breath" || scene === "shower" ? scene : DEFAULTS.scene,
    micEnabled: boolOr(stored["micEnabled"], DEFAULTS.micEnabled),
    brushAuto: boolOr(stored["brushAuto"], DEFAULTS.brushAuto),
    brushSize:
      typeof brushSize === "number" && Number.isFinite(brushSize) && brushSize > 0 && brushSize <= 1
        ? brushSize
        : DEFAULTS.brushSize,
    tierOverride:
      tierOverride === "high" || tierOverride === "medium" || tierOverride === "low"
        ? tierOverride
        : DEFAULTS.tierOverride,
    mlBreath: boolOr(stored["mlBreath"], DEFAULTS.mlBreath),
    parallax: boolOr(stored["parallax"], DEFAULTS.parallax),
    steam: boolOr(stored["steam"], DEFAULTS.steam),
    gestureReactions: boolOr(stored["gestureReactions"], DEFAULTS.gestureReactions),
    debug: boolOr(stored["debug"], DEFAULTS.debug),
  };
}

export function loadSettings(): Settings {
  current ??= validate(parseStored(readStorage()));
  return current;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  current = { ...loadSettings(), ...patch };
  writeStorage(JSON.stringify(current));
  return current;
}
