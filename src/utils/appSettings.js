// Sumber kebenaran tunggal untuk codash_settings di localStorage.
// Semua penulis wajib lewat patch di sini supaya kunci lain (tema, target
// fokus, notifikasi) tidak saling menimpa.

export const SETTINGS_KEY = "codash_settings";
export const DEFAULT_FOCUS_TARGET_MINUTES = 120;
export const MIN_FOCUS_TARGET_MINUTES = 10;
export const MAX_FOCUS_TARGET_MINUTES = 600;
export const FOCUS_TARGET_PRESETS = [30, 60, 90, 120, 180, 240];

function defaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch (e) {
    return null;
  }
}

export function readAppSettings(storage = defaultStorage()) {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(SETTINGS_KEY) || "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

// Mengembalikan pengaturan baru bila tersimpan, null bila localStorage
// gagal ditulis, supaya pemanggil tidak memberi toast sukses palsu.
export function writeAppSettingsPatch(patch, storage = defaultStorage()) {
  const next = { ...readAppSettings(storage), ...patch };
  if (!storage) return null;
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch (e) {
    return null;
  }
  return next;
}

export const DEFAULT_NOTIFICATION_SETTINGS = {
  deadline: true,
  taskComplete: true,
  dailySummary: true,
  sound: false
};

export function getNotificationSettings(storage = defaultStorage()) {
  const stored = readAppSettings(storage).notifications;
  const merged = { ...DEFAULT_NOTIFICATION_SETTINGS };
  if (stored && typeof stored === "object") {
    for (const key of Object.keys(merged)) {
      if (typeof stored[key] === "boolean") merged[key] = stored[key];
    }
  }
  return merged;
}

export function normalizeFocusTargetMinutes(value) {
  const minutes = Math.round(Number(value));
  if (!Number.isFinite(minutes) ||
      minutes < MIN_FOCUS_TARGET_MINUTES ||
      minutes > MAX_FOCUS_TARGET_MINUTES) {
    return DEFAULT_FOCUS_TARGET_MINUTES;
  }
  return minutes;
}

export function isValidFocusTargetMinutes(value) {
  const minutes = Number(value);
  return Number.isFinite(minutes) &&
    Math.round(minutes) === minutes &&
    minutes >= MIN_FOCUS_TARGET_MINUTES &&
    minutes <= MAX_FOCUS_TARGET_MINUTES;
}

export function getFocusTargetMinutes(storage = defaultStorage()) {
  return normalizeFocusTargetMinutes(readAppSettings(storage).focusTargetMinutes);
}

export function setFocusTargetMinutes(value, storage = defaultStorage()) {
  if (!isValidFocusTargetMinutes(value)) return null;
  const minutes = Math.round(Number(value));
  if (!writeAppSettingsPatch({ focusTargetMinutes: minutes }, storage)) return null;
  return minutes;
}
