import { loadFromLocalStorage, saveToLocalStorage } from "../utils/storage";
import { isValidDateKey } from "../utils/dateLocal";
import { showToast } from "../utils/toast";

// Penjaga generasi sesi: setiap login dan logout menaikkan generasi.
// Pekerjaan asinkron menangkap generasi dan uid saat mulai, lalu wajib
// memeriksa ulang sebelum menulis AppState atau DOM, supaya hasil akun
// lama tidak menimpa sesi akun berikutnya.
let sessionGeneration = 0;
let sessionUid = null;
let activityLogUid = null;
let lastActivitySaveErrorAt = 0;

export const AppState = {
  tasks: [],
  routines: [],
  notes: [],
  // Kosong sampai login: activityLog sekarang per uid, kunci lama tanpa
  // uid tidak lagi dimuat membabi buta sebelum tahu pemiliknya.
  activityLog: {},
  taskFilter: "all",
  pendingDelete: null,
  currentUser: null,
  dataLoaded: false,
  pomodoro: { time: 25 * 60, interval: null }
};

export function updateState(key, value) {
  if (key in AppState) {
    AppState[key] = value;
  }
}

export function captureSession() {
  return { generation: sessionGeneration, uid: sessionUid };
}

export function isSessionCurrent(captured) {
  if (!captured) return false;
  return captured.generation === sessionGeneration &&
    captured.uid === sessionUid &&
    (captured.uid == null || AppState.currentUser?.uid === captured.uid);
}

export function currentSessionUid() {
  return sessionUid;
}

function sanitizeActivityLog(raw) {
  const clean = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
  for (const [key, value] of Object.entries(raw)) {
    // Kunci lama berkunci UTC tetap diterima apa adanya sebagai kunci
    // tanggal, tidak digeser dan tidak digandakan. Nilai rusak dibuang
    // supaya angka tidak melonjak aneh.
    if (!isValidDateKey(key)) continue;
    const count = Number(value);
    if (!Number.isFinite(count) || count <= 0) continue;
    clean[key] = Math.min(Math.floor(count), 999);
  }
  return clean;
}

function activityLogKey(uid) {
  return `activityLog:${uid}`;
}

// Muat activityLog milik uid. Migrasi kunci lama "activityLog" tanpa uid:
// akun pertama yang login sesudah pembaruan mengklaimnya, isinya disalin
// ke kunci per uid dan penanda klaim ditulis, jadi akun lain sesudahnya
// tidak ikut mewarisi. Kunci lama sengaja tidak dihapus sebagai cadangan.
export function loadActivityLogForUser(uid) {
  activityLogUid = uid || null;
  if (!uid) {
    AppState.activityLog = {};
    return AppState.activityLog;
  }
  const own = loadFromLocalStorage(activityLogKey(uid), null);
  if (own && typeof own === "object") {
    AppState.activityLog = sanitizeActivityLog(own);
    return AppState.activityLog;
  }
  let claimedBy = null;
  try {
    claimedBy = localStorage.getItem("activityLog:legacyClaimedBy");
  } catch (e) { /* abaikan */ }
  if (!claimedBy) {
    const legacy = loadFromLocalStorage("activityLog", null);
    if (legacy && typeof legacy === "object" && Object.keys(legacy).length > 0) {
      AppState.activityLog = sanitizeActivityLog(legacy);
      saveToLocalStorage(activityLogKey(uid), AppState.activityLog);
      try {
        localStorage.setItem("activityLog:legacyClaimedBy", uid);
      } catch (e) { /* abaikan */ }
      return AppState.activityLog;
    }
  }
  AppState.activityLog = {};
  return AppState.activityLog;
}

export function saveActivityLog() {
  if (!activityLogUid || activityLogUid !== sessionUid) return false;
  const ok = saveToLocalStorage(activityLogKey(activityLogUid), AppState.activityLog);
  if (!ok && Date.now() - lastActivitySaveErrorAt > 60000) {
    lastActivitySaveErrorAt = Date.now();
showToast("Catatan aktivitas gagal disimpan di perangkat ini.", "error");
  }
  return ok;
}

export function beginSession(user) {
  sessionGeneration += 1;
  sessionUid = user?.uid || null;
  AppState.currentUser = user || null;
  AppState.dataLoaded = false;
  loadActivityLogForUser(sessionUid);
  return captureSession();
}

export function endSession() {
  sessionGeneration += 1;
  sessionUid = null;
  activityLogUid = null;
  AppState.currentUser = null;
  AppState.activityLog = {};
  AppState.dataLoaded = false;
  resetState();
  return captureSession();
}

export function resetState() {
  AppState.tasks = [];
  AppState.routines = [];
  AppState.notes = [];
  AppState.taskFilter = "all";
  AppState.pendingDelete = null;
}
