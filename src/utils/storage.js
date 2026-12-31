import { todayKey } from "./dateLocal";

export function saveToLocalStorage(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch (error) {
    console.error("Failed to save to localStorage:", error);
    return false;
  }
}

export function loadFromLocalStorage(key, defaultValue = null) {
  try {
    const data = localStorage.getItem(key);
    return data ? JSON.parse(data) : defaultValue;
  } catch (error) {
    console.error("Failed to load from localStorage:", error);
    return defaultValue;
  }
}

// Catat satu aktivitas pada tanggal lokal hari ini. Penyimpanan diserahkan
// ke pemanggil (saveActivityLog per uid), bukan kunci lama tanpa uid.
export function recordActivity(activityLog, saveFn) {
  const today = todayKey();
  activityLog[today] = (activityLog[today] || 0) + 1;
  if (typeof saveFn === "function") saveFn();
  return activityLog;
}
