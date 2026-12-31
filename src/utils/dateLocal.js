// Satu helper tanggal lokal untuk semua kunci tanggal dan selisih hari.
// Kunci selalu YYYY-MM-DD menurut jam dinding perangkat, bukan UTC,
// supaya aktivitas jam 06.00 WIB tidak tercatat sebagai hari kemarin.

const DAY_NAMES_ID = ["minggu", "senin", "selasa", "rabu", "kamis", "jumat", "sabtu"];
const KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value) {
  return String(value).padStart(2, "0");
}

export function localDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayKey(now = new Date()) {
  return localDateKey(now);
}

export function isValidDateKey(key) {
  if (typeof key !== "string") return false;
  const match = KEY_PATTERN.exec(key);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

// Tanggal lokal tengah malam dari kunci YYYY-MM-DD, atau null bila rusak.
export function parseDateKey(key) {
  if (!isValidDateKey(key)) return null;
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

// Kunci dari nilai apa pun: kunci tanggal polos dipakai apa adanya,
// stempel waktu ISO diubah ke tanggal lokalnya, sisanya null.
export function dateKeyFromValue(value) {
  if (value == null || value === "") return null;
  if (typeof value === "string" && isValidDateKey(value)) return value;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : localDateKey(d);
}

export function addDaysToKey(key, days) {
  const d = parseDateKey(key);
  if (!d) return null;
  d.setDate(d.getDate() + days);
  return localDateKey(d);
}

export function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

// Selisih hari kalender lokal: positif berarti kunci target sesudah kunci
// acuan. Deadline hari ini selalu 0 pada jam berapa pun.
export function diffDaysKeys(targetKey, fromKey = todayKey()) {
  const target = parseDateKey(targetKey);
  const from = parseDateKey(fromKey);
  if (!target || !from) return null;
  const msPerDay = 24 * 60 * 60 * 1000;
  const targetUtc = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate());
  const fromUtc = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  return Math.round((targetUtc - fromUtc) / msPerDay);
}

export function daysUntilDeadline(deadline, now = new Date()) {
  const key = dateKeyFromValue(deadline);
  if (!key) return null;
  return diffDaysKeys(key, todayKey(now));
}

export function dayNameId(date = new Date()) {
  const d = date instanceof Date ? date : parseDateKey(date) || new Date(date);
  return DAY_NAMES_ID[d.getDay()];
}

export function isScheduledOnDay(days, date = new Date()) {
  if (!Array.isArray(days) || days.length === 0) return true;
  return days.includes(dayNameId(date));
}

// Tujuh kunci Senin sampai Minggu untuk pekan yang memuat tanggal acuan.
export function weekKeysMonSun(now = new Date()) {
  const base = parseDateKey(todayKey(now)) || new Date(now);
  const offsetToMonday = (base.getDay() + 6) % 7;
  const monday = addDays(base, -offsetToMonday);
  return Array.from({ length: 7 }, (_, i) => localDateKey(addDays(monday, i)));
}

export function formatDateKeyId(key, options = { day: "numeric", month: "short", year: "numeric" }) {
  const d = parseDateKey(key);
  return d ? d.toLocaleDateString("id-ID", options) : String(key ?? "");
}

// Label deadline yang sama untuk Dashboard, daftar Tugas, dan notifikasi.
export function deadlineLabel(daysLeft) {
  if (daysLeft == null) return "";
  if (daysLeft < 0) return "Terlewat";
  if (daysLeft === 0) return "Hari ini";
  if (daysLeft === 1) return "Besok";
  return `${daysLeft} hari lagi`;
}

// Streak rutinitas menghormati jadwal hari: hari tanpa jadwal dilewati,
// hari terjadwal yang belum dicentang hari ini belum memutus streak,
// hari terjadwal kemarin yang kosong memutusnya.
export function routineStreak(history, days, now = new Date()) {
  const safe = history && typeof history === "object" ? history : {};
  let streak = 0;
  const today = todayKey(now);
  for (let i = 0; i < 365; i++) {
    const key = addDaysToKey(today, -i);
    const date = parseDateKey(key);
    if (!isScheduledOnDay(days, date)) continue;
    if (safe[key]) streak++;
    else if (i > 0) break;
  }
  return streak;
}

// Persen konsistensi 7 hari terakhir dengan penyebut hari terjadwal saja.
export function routineCompletionRate(history, days, now = new Date()) {
  const safe = history && typeof history === "object" ? history : {};
  const today = todayKey(now);
  let scheduled = 0;
  let completed = 0;
  for (let i = 0; i < 7; i++) {
    const key = addDaysToKey(today, -i);
    if (!isScheduledOnDay(days, parseDateKey(key))) continue;
    scheduled++;
    if (safe[key]) completed++;
  }
  return scheduled === 0 ? 100 : Math.round((completed / scheduled) * 100);
}
