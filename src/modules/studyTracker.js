import { db } from "../firebase";
import { collection, getDocs, query, where } from "firebase/firestore";
import { AppState, captureSession, isSessionCurrent } from "./state";
import { todayKey, weekKeysMonSun, parseDateKey } from "../utils/dateLocal";
import { showToast } from "../utils/toast";
import {
  FOCUS_TARGET_PRESETS,
  MIN_FOCUS_TARGET_MINUTES,
  MAX_FOCUS_TARGET_MINUTES,
  getFocusTargetMinutes,
  setFocusTargetMinutes
} from "../utils/appSettings";

export const StudyTracker = {
  async getTodayFocusMinutes() {
    const user = AppState.currentUser;
    if (!user) return 0;

    const today = todayKey();
    const q = query(
      collection(db, "dailyFocus"),
      where("userId", "==", user.uid),
      where("date", "==", today)
    );
    const snapshot = await getDocs(q);
    
    if (snapshot.empty) return 0;
    return snapshot.docs[0].data().totalMinutes || 0;
  },

  async getWeeklyFocusData() {
    const user = AppState.currentUser;
    if (!user) return [];

    const weekDays = weekKeysMonSun();
    const q = query(
      collection(db, "dailyFocus"),
      where("userId", "==", user.uid),
      where("date", ">=", weekDays[0]),
      where("date", "<=", weekDays[6])
    );
    const snapshot = await getDocs(q);

    const focusMap = {};
    snapshot.docs.forEach(doc => {
      const data = doc.data();
      // Dokumen lama berkunci UTC tetap terbaca sebagai kunci apa adanya.
      focusMap[data.date] = (focusMap[data.date] || 0) + (data.totalMinutes || 0);
    });

    return weekDays.map(date => ({
      date,
      minutes: focusMap[date] || 0,
      label: parseDateKey(date).toLocaleDateString('id-ID', { weekday: 'short' })
    }));
  },

  // Cache fokus per uid, dipakai bersama kartu Fokus Dashboard dan
  // grafik Alat. Segar selama 60 detik pada hari lokal yang sama,
  // dibersihkan saat logout, dan tidak pernah dipakai akun lain.
  _dashboardCache: null,
  _targetModalPrevOverflow: null,

  clearCache() {
    this._dashboardCache = null;
    const widget = document.getElementById("studyWidget");
    if (widget) widget.innerHTML = "";
    const chart = document.getElementById("weeklyFocusChart");
    if (chart) chart.innerHTML = "";
  },

  _freshCache() {
    const cache = this._dashboardCache;
    const uid = AppState.currentUser?.uid || null;
    if (!cache || !uid || cache.uid !== uid) return null;
    if (cache.dayKey !== todayKey()) return null;
    if (Date.now() - cache.fetchedAt >= 60000) return null;
    return cache;
  },

  async _loadWeekly({ force = false } = {}) {
    const captured = captureSession();
    if (!captured.uid) return null;
    if (!force) {
      const fresh = this._freshCache();
      if (fresh) return fresh;
    }
    let weekly = [];
    let loadFailed = false;
    try {
      weekly = await this.getWeeklyFocusData();
    } catch (error) {
      console.error("Failed to load focus data:", error);
      weekly = [];
      loadFailed = true;
    }
    if (!isSessionCurrent(captured)) return null;
    const today = todayKey();
    const todayMinutes = weekly.find(d => d.date === today)?.minutes || 0;
    this._dashboardCache = {
      uid: captured.uid, dayKey: today, todayMinutes, weekly, loadFailed, fetchedAt: Date.now()
    };
    return this._dashboardCache;
  },

  async renderDashboardWidget({ force = false } = {}) {
    const container = document.getElementById("studyWidget");
    if (!container) return;
    if (!AppState.currentUser) {
      this.paintDashboardWidget(0, []);
      return;
    }
    const cache = await this._loadWeekly({ force });
    if (!cache) return;
    this.paintDashboardWidget(cache.todayMinutes, cache.weekly);
  },

  paintDashboardWidget(todayMinutes, weekly) {
    const container = document.getElementById("studyWidget");
    if (!container) return;

    const target = getFocusTargetMinutes();
    const hours = Math.floor(todayMinutes / 60);
    const mins = todayMinutes % 60;
    const display = hours > 0 ? `${hours} jam ${mins} menit` : `${mins} menit`;
    const remaining = target - todayMinutes;
    const remainingText = remaining > 0
      ? `${remaining} menit lagi ke target`
      : remaining === 0
        ? "Target tercapai hari ini"
        : `Target tercapai, lebih ${Math.abs(remaining)} menit`;

    let weeklyHtml = "";
    if (weekly.length === 7) {
      const today = todayKey();
      const maxMinutes = Math.max(...weekly.map(d => d.minutes), 60);
      const weeklyTotal = weekly.reduce((sum, d) => sum + d.minutes, 0);
      weeklyHtml = `
        <div class="mt-4 border-t border-line pt-4">
          <div class="mb-3 flex items-center justify-between gap-3">
            <p class="text-sm font-bold">7 hari terakhir</p>
            <p class="text-xs text-muted">Total ${weeklyTotal} menit</p>
          </div>
          <div class="week-bars" role="img"
            aria-label="Fokus 7 hari terakhir: ${weekly.map(d => `${d.label} ${d.minutes} menit`).join(", ")}">
            ${weekly.map(day => {
              const isToday = day.date === today;
              const height = Math.max(4, Math.round((day.minutes / maxMinutes) * 72));
              return `
                <div class="week-bar-col">
                  <span class="text-[11px] font-semibold ${isToday ? "text-primary" : "text-muted"}">${day.minutes}</span>
                  <div class="week-bar-track">
                    <div class="week-bar${isToday ? " is-today" : ""}" style="height: ${height}px"></div>
                  </div>
                  <span class="text-[11px] ${isToday ? "font-bold text-ink" : "font-medium text-muted"}">${day.label}${isToday ? '<span class="sr-only"> (hari ini)</span>' : ""}</span>
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="card flex h-full flex-col p-5">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-bold">Fokus hari ini</h3>
          <button type="button" id="focusTargetBtn" class="target-chip"
            aria-haspopup="dialog" aria-controls="focusTargetModal"
            aria-label="Target fokus ${target} menit, ubah target">
            Target ${target} menit
            <i class="fa-solid fa-pen text-[10px]" aria-hidden="true"></i>
          </button>
        </div>
        <div class="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p class="stat-value text-primary">${todayMinutes} <span class="text-base font-bold">menit</span></p>
          <p class="text-sm font-semibold">${remainingText}</p>
        </div>
        <p class="mt-0.5 text-xs text-muted">${display} fokus tercatat hari ini.</p>
        <div class="progress-track mt-4" role="progressbar" aria-valuenow="${Math.min(100, Math.round((todayMinutes / target) * 100))}" aria-valuemin="0" aria-valuemax="100" aria-label="Progres fokus hari ini, ${todayMinutes} dari ${target} menit">
          <div class="progress-fill" style="width: ${Math.min(100, (todayMinutes / target) * 100)}%"></div>
        </div>
        ${weeklyHtml}
        <button type="button" onclick="window.app.switchTab('tools')" class="btn-primary mt-4 w-full">Mulai Pomodoro</button>
      </div>
    `;

    this.attachTargetPickerListeners(todayMinutes, weekly);
  },

  attachTargetPickerListeners(todayMinutes, weekly) {
    const container = document.getElementById("studyWidget");
    if (!container) return;
    container.querySelector("#focusTargetBtn")?.addEventListener("click", () => {
      this.openTargetModal(todayMinutes, weekly);
    });
  },

  // Pemilih target berupa pop up di body, bukan panel di dalam kartu,
  // supaya tinggi kartu Fokus dan kartu sebelahnya tidak berubah.
  // Preset langsung menerapkan lalu menutup; custom hanya lewat Simpan;
  // Batal, Escape, dan klik overlay menutup tanpa menyimpan apa pun.
  openTargetModal(todayMinutes, weekly) {
    if (document.getElementById("focusTargetModal")) return;
    const target = getFocusTargetMinutes();

    const modal = document.createElement("div");
    modal.id = "focusTargetModal";
    modal.className = "modal-backdrop fixed inset-0 z-[100] flex items-end justify-center sm:items-center sm:p-4";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "focusTargetModalTitle");
    modal.innerHTML = `
      <div class="modal-panel target-modal-panel animate-fade-in w-full max-w-md p-5">
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 id="focusTargetModalTitle" class="text-base font-bold">Target fokus harian</h3>
          <button type="button" class="icon-btn" data-target-close aria-label="Tutup pemilih target">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        </div>
        <p class="mb-3 text-sm text-muted">Pilih target menit fokus per hari. Preset langsung tersimpan.</p>
        <div class="grid grid-cols-3 gap-2" role="group" aria-label="Pilihan target fokus">
          ${FOCUS_TARGET_PRESETS.map(preset => `
            <button type="button" class="target-preset" data-target-preset="${preset}"
              aria-pressed="${preset === target}">${preset} mnt</button>
          `).join("")}
        </div>
        <form data-target-custom class="mt-4" novalidate>
          <label class="label" for="focusTargetCustom">Target lain (menit)</label>
          <div class="flex gap-2">
            <input type="number" id="focusTargetCustom" class="field min-w-0 flex-1"
              min="${MIN_FOCUS_TARGET_MINUTES}" max="${MAX_FOCUS_TARGET_MINUTES}" step="5"
              inputmode="numeric" value="${target}" aria-describedby="focusTargetHint">
            <button type="submit" class="btn-primary flex-none px-4">Simpan</button>
          </div>
          <p id="focusTargetHint" class="mt-1.5 text-xs text-muted">Antara ${MIN_FOCUS_TARGET_MINUTES} sampai ${MAX_FOCUS_TARGET_MINUTES} menit per hari.</p>
          <p id="focusTargetError" role="alert" class="mt-1.5 hidden text-xs font-semibold text-danger"></p>
        </form>
        <button type="button" class="btn-secondary mt-4 w-full" data-target-close>Batal</button>
      </div>
    `;

    modal.addEventListener("click", (event) => {
      if (event.target === modal) this.closeTargetModal();
    });
    modal.querySelectorAll("[data-target-close]").forEach((button) => {
      button.addEventListener("click", () => this.closeTargetModal());
    });
    modal.querySelectorAll("[data-target-preset]").forEach((button) => {
      button.addEventListener("click", () => {
        this.applyFocusTarget(Number(button.dataset.targetPreset), todayMinutes, weekly);
      });
    });
    modal.querySelector("[data-target-custom]")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const input = modal.querySelector("#focusTargetCustom");
      const value = Number(input?.value);
      if (!Number.isFinite(value) || value < MIN_FOCUS_TARGET_MINUTES || value > MAX_FOCUS_TARGET_MINUTES) {
        this.showTargetModalError(modal);
        return;
      }
      this.applyFocusTarget(Math.round(value), todayMinutes, weekly);
    });
    modal.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.closeTargetModal();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [...modal.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      )].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    });

    this._targetModalPrevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.body.appendChild(modal);
    modal.querySelector("[data-target-preset][aria-pressed='true']")?.focus({ preventScroll: true });
  },

  showTargetModalError(modal) {
    const error = modal.querySelector("#focusTargetError");
    const input = modal.querySelector("#focusTargetCustom");
    if (error) {
      error.textContent = `Isi angka ${MIN_FOCUS_TARGET_MINUTES} sampai ${MAX_FOCUS_TARGET_MINUTES} menit.`;
      error.classList.remove("hidden");
    }
    if (input) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", "focusTargetHint focusTargetError");
      input.focus({ preventScroll: true });
      input.select();
    }
  },

  closeTargetModal({ restoreFocus = true } = {}) {
    const modal = document.getElementById("focusTargetModal");
    if (!modal) return;
    modal.remove();
    document.body.style.overflow = this._targetModalPrevOverflow || "";
    this._targetModalPrevOverflow = null;
    if (restoreFocus) {
      document.getElementById("focusTargetBtn")?.focus({ preventScroll: true });
    }
  },

  applyFocusTarget(minutes, todayMinutes, weekly) {
    const saved = setFocusTargetMinutes(minutes);
    if (saved === null) {
      showToast("Target fokus gagal disimpan di perangkat ini.", "error");
      return;
    }
    // Samakan isian di halaman Pengaturan bila sedang ada di DOM.
    const settingsInput = document.getElementById("focusTargetInput");
    if (settingsInput) settingsInput.value = String(saved);
    if (window.settingsManager?.settings) {
      window.settingsManager.settings.focusTargetMinutes = saved;
      window.settingsManager._renderedFocusTarget = saved;
    }
    this.closeTargetModal({ restoreFocus: false });
    this.paintDashboardWidget(todayMinutes, weekly);
    document.getElementById("focusTargetBtn")?.focus({ preventScroll: true });
    showToast(`Target fokus diubah jadi ${saved} menit per hari.`, "success");
  },

  _emptyWeek() {
    return weekKeysMonSun().map(date => ({
      date, minutes: 0,
      label: parseDateKey(date).toLocaleDateString('id-ID', { weekday: 'short' })
    }));
  },

  // Kartu Fokus minggu ini selalu ter-render di menu Alat, dengan
  // data, keadaan kosong, atau catatan gagal muat yang jujur.
  // Tidak ada jalur yang membiarkan container-nya kosong diam diam.
  paintToolsChart(data, note = "") {
    const container = document.getElementById("weeklyFocusChart");
    if (!container) return;
    const days = Array.isArray(data) && data.length === 7 ? data : this._emptyWeek();
    const maxMinutes = Math.max(...days.map(d => d.minutes), 60);
    const today = todayKey();
    const total = days.reduce((sum, d) => sum + d.minutes, 0);
    const emptyNote = note || (total === 0
      ? "Belum ada fokus tercatat minggu ini. Selesaikan satu sesi Pomodoro, menitnya muncul di sini."
      : "");
    container.innerHTML = `
      <div class="card mt-4 p-5 lg:mt-5">
        <h3 class="font-bold">Fokus minggu ini</h3>
        <p class="mb-4 mt-0.5 text-xs text-muted">Menit fokus per hari, Senin sampai Minggu.</p>
        <div class="flex items-end gap-2 h-48">
          ${days.map(day => `
            <div class="flex-1 flex flex-col items-center gap-1 group">
              <div class="relative w-full flex justify-center">
                <div class="w-full max-w-[40px] overflow-hidden rounded-t-[6px] bg-accent-soft"
                  style="height: ${Math.max((day.minutes / maxMinutes) * 140, 6)}px">
                  <div class="w-full rounded-t-[6px] bg-primary"
                    style="height: ${Math.max((day.minutes / maxMinutes) * 140, 6)}px">
                  </div>
                </div>
                <span class="absolute -top-6 text-xs font-bold text-primary">
                  ${day.minutes}
                </span>
              </div>
              <span class="mt-2 text-xs font-medium ${day.date === today ? "font-bold text-ink" : "text-muted"}">${day.label}</span>
            </div>
          `).join('')}
        </div>
        <p class="mt-4 text-center text-sm text-muted">Total <strong class="text-ink">${total} menit</strong> fokus minggu ini.</p>
        ${emptyNote ? `<p class="mt-1 text-center text-xs text-muted">${emptyNote}</p>` : ""}
      </div>
    `;
  },

  async renderToolsChart({ force = false } = {}) {
    const container = document.getElementById("weeklyFocusChart");
    if (!container) return;
    // Catat kartu kosong lebih dulu supaya menu Alat tidak pernah
    // tampil tanpa kartu ini selama data dimuat atau bila sesi
    // berganti di tengah jalan.
    if (!container.innerHTML.trim()) this.paintToolsChart(this._emptyWeek());
    if (!AppState.currentUser) {
      this.paintToolsChart(this._emptyWeek());
      return;
    }
    const cache = await this._loadWeekly({ force });
    if (!cache) {
      this.paintToolsChart(this._emptyWeek(),
        "Data fokus belum bisa dimuat sekarang. Buka lagi menu ini sebentar lagi.");
      return;
    }
    if (cache.loadFailed) {
      this.paintToolsChart(this._emptyWeek(),
        "Data fokus gagal dimuat. Periksa koneksi, lalu buka lagi menu ini.");
      return;
    }
    this.paintToolsChart(cache.weekly);
  }
};