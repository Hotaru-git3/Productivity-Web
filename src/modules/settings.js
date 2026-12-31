import { auth, db } from "../firebase";
import { updateProfile, sendEmailVerification, updatePassword } from "firebase/auth";
import { collection, addDoc, getDocs, deleteDoc, query, where } from "firebase/firestore";
import { showToast } from "../utils/toast";
import { AppState, captureSession, isSessionCurrent, saveActivityLog } from "./state";
import { todayKey, isValidDateKey } from "../utils/dateLocal";
import { TaskManager } from "./tasks";
import { NoteManager } from "./notes";
import { RoutineManager } from "./routines";
import { CaptureManager, CAPTURE_MAX_LENGTH } from "./capture";
import { Dashboard } from "./dashboard";
import { StudyTracker } from "./studyTracker";
import { askDeleteConfirmation } from "../utils/confirmDelete";
import {
  MIN_FOCUS_TARGET_MINUTES,
  MAX_FOCUS_TARGET_MINUTES,
  readAppSettings,
  writeAppSettingsPatch,
  getFocusTargetMinutes,
  isValidFocusTargetMinutes
} from "../utils/appSettings";

export const SettingsManager = {
  _formUid: null,
  _lastKnownName: "",
  _activeCategory: "profil",

  init() {
    this.loadSettings();
  },

  loadSettings() {
    // Load dari localStorage, gabungkan dengan default supaya kunci baru
    // seperti focusTargetMinutes tidak hilang dan kunci lama tetap terbaca.
    const stored = readAppSettings();
    const settings = {
      darkMode: "system", // light, dark, system
      fontSize: "medium", // small, medium, large
      notifications: {
        deadline: true,
        taskComplete: true,
        dailySummary: true,
        sound: false
      },
      ...stored,
      notifications: {
        deadline: true,
        taskComplete: true,
        dailySummary: true,
        sound: false,
        ...(stored.notifications || {})
      },
      focusTargetMinutes: getFocusTargetMinutes()
    };

    this.settings = settings;
    this._renderedFocusTarget = settings.focusTargetMinutes;
    this.applySettings();
    this.renderForm();
  },

  // Tulis tambalan pengaturan. Salinan memori disegarkan dari
  // localStorage terbaru dulu, jadi perubahan dari kartu Fokus atau
  // toggle instan tidak tertimpa. Gagal tulis berarti toast error,
  // bukan sukses.
  persistSettings(patch) {
    const stored = readAppSettings();
    const merged = {
      ...stored,
      ...this.settings,
      ...patch,
      notifications: {
        ...(stored.notifications || {}),
        ...(this.settings.notifications || {}),
        ...(patch.notifications || {})
      }
    };
    // Target fokus selalu dari penyimpanan terbaru kecuali tambalan
    // ini memang mengubahnya.
    if (!("focusTargetMinutes" in patch)) {
      merged.focusTargetMinutes = getFocusTargetMinutes();
    }
    const written = writeAppSettingsPatch(merged);
    if (!written) {
      showToast("Pengaturan gagal disimpan di perangkat ini.", "error");
      return false;
    }
    this.settings = { ...this.settings, ...written };
    this._renderedFocusTarget = this.settings.focusTargetMinutes;
    this.applySettings();
    return true;
  },

  saveSettings() {
    if (this.persistSettings({})) {
      showToast("Pengaturan disimpan.", "success");
      return true;
    }
    return false;
  },

  applySettings() {
    // Dark mode
    const isDark = this.settings.darkMode === "dark" || 
      (this.settings.darkMode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    
    document.documentElement.classList.toggle("dark", isDark);
    // Samakan kunci lama dengan hasil akhir, sumber kebenaran tetap codash_settings.
    try { localStorage.setItem("theme", isDark ? "dark" : "light"); } catch (e) { /* abaikan */ }
    
    if (document.getElementById("taskChart")) Dashboard.update();

    // Font size
    const fontSizeMap = { small: "14px", medium: "16px", large: "18px" };
    document.documentElement.style.fontSize =
      fontSizeMap[this.settings.fontSize] || fontSizeMap.medium;
  },

  renderForm() {
  const container = document.getElementById("settingsContainer");
  if (!container) return;

  const user = auth.currentUser || AppState.currentUser;
  const settings = this.settings;
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const namePlaceholder = user ? "Nama yang tampil di sapaan" : "Memuat nama...";
  const emailPlaceholder = user ? "nama@email.com" : "Memuat email...";

  const categories = [
    ["profil", "Profil dan akun", "fa-regular fa-user"],
    ["tampilan", "Tampilan", "fa-solid fa-palette"],
    ["notifikasi", "Notifikasi", "fa-solid fa-bell"],
    ["data", "Data dan cadangan", "fa-solid fa-database"],
    ["tentang", "Tentang", "fa-solid fa-info-circle"]
  ];
  if (!categories.some(([id]) => id === this._activeCategory)) {
    this._activeCategory = "profil";
  }
  const categoryButtons = categories.map(([id, label, icon]) => `
          <button type="button" id="settings-tab-${id}" class="settings-category-btn"
            role="tab" data-settings-category="${id}"
            aria-controls="settings-panel-${id}"
            aria-selected="${this._activeCategory === id ? "true" : "false"}"
            tabindex="${this._activeCategory === id ? "0" : "-1"}">
            <i class="${icon}" aria-hidden="true"></i><span>${label}</span>
          </button>`).join("");
  const panelAttrs = (id) => `id="settings-panel-${id}" role="tabpanel" tabindex="0" aria-labelledby="settings-tab-${id}"${this._activeCategory === id ? "" : " hidden"}`;

  container.innerHTML = `
    <div class="settings-layout">
      <div class="card settings-nav" role="tablist" aria-label="Kategori pengaturan">
        ${categoryButtons}
      </div>
      <div class="min-w-0">
      <!-- Profil dan akun -->
      <div class="card settings-panel min-w-0 p-5 sm:p-6" ${panelAttrs("profil")}>
        <h3 class="flex items-center gap-2 text-base font-semibold md:text-lg">
          <i class="fa-regular fa-user text-primary" aria-hidden="true"></i> Profil dan akun
        </h3>
        <p class="mt-1 text-sm text-muted">Nama tampilan dipakai di sapaan Dashboard dan sidebar.</p>
        <div class="mt-4 grid gap-4 sm:grid-cols-2">
          <div class="sm:col-span-2">
            <label class="label" for="displayName">Nama tampilan</label>
            <input type="text" id="displayName" value="${esc(user?.displayName)}"
              placeholder="${namePlaceholder}" class="field" autocomplete="name">
          </div>
          <div>
            <label class="label" for="email">Email</label>
            <input type="email" id="email" value="${esc(user?.email)}" readonly disabled
              placeholder="${emailPlaceholder}" class="field">
            <button type="button" id="verifyEmailBtn" class="btn-secondary mt-2 w-full text-sm" ${user?.emailVerified ? "disabled" : ""}>
              ${user?.emailVerified ? 'Sudah terverifikasi' : 'Verifikasi email'}
            </button>
          </div>
          <div>
            <label class="label" for="password">Password baru</label>
            <input type="password" id="password" placeholder="Kosongkan bila tidak diganti"
              class="field" autocomplete="new-password" aria-describedby="passwordHint">
            <button type="button" id="updatePasswordBtn" class="btn-secondary mt-2 w-full text-sm">Perbarui password</button>
            <p id="passwordHint" class="mt-1.5 text-xs text-muted">Minimal 6 karakter.</p>
          </div>
        </div>
        <div class="mt-5 flex flex-col gap-3 rounded-[11px] bg-danger-soft p-4 sm:flex-row sm:items-center sm:justify-between">
          <div class="min-w-0">
            <p class="text-sm font-bold text-danger">Hapus akun</p>
            <p class="mt-0.5 text-xs text-muted">Akun dan semua data hilang permanen, tidak bisa dikembalikan.</p>
          </div>
          <button type="button" id="deleteAccountBtn" class="btn-danger flex-none text-sm">
            <i class="fa-solid fa-trash-can" aria-hidden="true"></i> Hapus akun
          </button>
        </div>
      </div>

      <!-- Tampilan -->
      <div class="card settings-panel min-w-0 p-5 sm:p-6" ${panelAttrs("tampilan")}>
        <h3 class="flex items-center gap-2 text-base font-semibold md:text-lg">
          <i class="fa-solid fa-palette text-primary" aria-hidden="true"></i> Tampilan
        </h3>
        <div class="mt-4 space-y-4">
          <div>
            <span class="label">Tema</span>
            <div class="flex flex-wrap gap-x-4 gap-y-1">
              <label class="flex min-h-[44px] items-center gap-2 text-sm"><input type="radio" name="darkMode" value="light" ${settings.darkMode === 'light' ? 'checked' : ''}> Terang</label>
              <label class="flex min-h-[44px] items-center gap-2 text-sm"><input type="radio" name="darkMode" value="dark" ${settings.darkMode === 'dark' ? 'checked' : ''}> Gelap</label>
              <label class="flex min-h-[44px] items-center gap-2 text-sm"><input type="radio" name="darkMode" value="system" ${settings.darkMode === 'system' ? 'checked' : ''}> Ikuti Sistem</label>
            </div>
          </div>
          <div>
            <span class="label">Ukuran font</span>
            <div class="flex flex-wrap gap-x-4 gap-y-1">
              <label class="flex min-h-[44px] items-center gap-2 text-sm"><input type="radio" name="fontSize" value="small" ${settings.fontSize === 'small' ? 'checked' : ''}> Kecil</label>
              <label class="flex min-h-[44px] items-center gap-2 text-sm"><input type="radio" name="fontSize" value="medium" ${settings.fontSize === 'medium' ? 'checked' : ''}> Sedang</label>
              <label class="flex min-h-[44px] items-center gap-2 text-sm"><input type="radio" name="fontSize" value="large" ${settings.fontSize === 'large' ? 'checked' : ''}> Besar</label>
            </div>
          </div>
          <div>
            <label class="label" for="focusTargetInput">Target fokus harian (menit)</label>
            <input type="number" id="focusTargetInput" class="field max-w-[220px]"
              min="${MIN_FOCUS_TARGET_MINUTES}" max="${MAX_FOCUS_TARGET_MINUTES}" step="5"
              inputmode="numeric" value="${settings.focusTargetMinutes}"
              aria-describedby="focusTargetSettingsHint">
            <p id="focusTargetSettingsHint" class="mt-1.5 text-xs text-muted">Antara ${MIN_FOCUS_TARGET_MINUTES} sampai ${MAX_FOCUS_TARGET_MINUTES} menit. Sama dengan target di kartu Fokus hari ini di Dashboard.</p>
          </div>
        </div>
      </div>

      <!-- Notifikasi -->
      <div class="card settings-panel min-w-0 p-5 sm:p-6" ${panelAttrs("notifikasi")}>
        <h3 class="flex items-center gap-2 text-base font-semibold md:text-lg">
          <i class="fa-solid fa-bell text-primary" aria-hidden="true"></i> Notifikasi
        </h3>
        <div class="mt-3 divide-y divide-line">
          <label class="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 py-2">
            <span class="text-sm md:text-base">Deadline mendekat</span>
            <input type="checkbox" id="notifDeadline" ${settings.notifications.deadline ? 'checked' : ''} class="toggle-switch">
          </label>
          <label class="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 py-2">
            <span class="text-sm md:text-base">Tugas selesai</span>
            <input type="checkbox" id="notifTaskComplete" ${settings.notifications.taskComplete ? 'checked' : ''} class="toggle-switch">
          </label>
          <label class="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 py-2">
            <span class="text-sm md:text-base">Ringkasan harian</span>
            <input type="checkbox" id="notifDailySummary" ${settings.notifications.dailySummary ? 'checked' : ''} class="toggle-switch">
          </label>
          <label class="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 py-2">
            <span class="text-sm md:text-base">Suara notifikasi</span>
            <input type="checkbox" id="notifSound" ${settings.notifications.sound ? 'checked' : ''} class="toggle-switch">
          </label>
        </div>
        <div id="notifPermissionRow" class="mt-3 rounded-[11px] bg-surface-2 p-3">
          <p id="notifPermissionText" class="text-xs text-muted">Memeriksa izin notifikasi browser...</p>
          <button type="button" id="notifPermissionBtn" class="btn-secondary mt-2 hidden w-full text-sm">Aktifkan notifikasi</button>
        </div>
        <p class="mt-2 text-xs text-muted">Tema, font, dan toggle notifikasi berlaku dan tersimpan seketika saat diubah.</p>
      </div>

      <!-- Data dan cadangan -->
      <div class="card settings-panel relative min-w-0 p-5 sm:p-6" ${panelAttrs("data")}>
        <h3 class="flex items-center gap-2 text-base font-semibold md:text-lg">
          <i class="fa-solid fa-database text-primary" aria-hidden="true"></i> Data dan cadangan
        </h3>
        <p class="mt-1 text-sm text-muted">Ekspor berisi tugas, catatan, rutinitas, dan tangkapan yang sudah termuat. Impor menambah data dari file ekspor Co-Dash sebagai data baru, tanpa menimpa yang ada.</p>
        <div class="mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:gap-3">
          <button type="button" id="exportDataBtn" class="btn-primary min-w-0 text-sm"><i class="fa-solid fa-download" aria-hidden="true"></i> Ekspor data</button>
          <button type="button" id="importDataBtn" class="btn-secondary min-w-0 text-sm"><i class="fa-solid fa-upload" aria-hidden="true"></i> Impor data</button>
          <button type="button" id="resetDataBtn" class="btn-danger col-span-2 min-w-0 text-sm sm:col-span-1"><i class="fa-solid fa-trash-can" aria-hidden="true"></i> Hapus data</button>
        </div>
        <p class="mt-3 text-xs text-muted">Simpan file cadangan di tempat aman. Hapus data menghapus tugas, catatan, rutinitas, tangkapan, catatan fokus, pengingat, dan data lama fitur yang sudah dicabut milik akun ini.</p>
        <label class="sr-only" for="importFile">File cadangan JSON</label>
        <input type="file" id="importFile" accept=".json" class="sr-only">
      </div>

      <!-- Tentang -->
      <div class="card settings-panel min-w-0 p-5 sm:p-6" ${panelAttrs("tentang")}>
        <h3 class="flex items-center gap-2 text-base font-semibold md:text-lg">
          <i class="fa-solid fa-info-circle text-primary" aria-hidden="true"></i> Tentang
        </h3>
        <div class="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <p class="text-sm"><strong>Co-Dash</strong> v1.0.0</p>
          <p class="text-xs text-muted">© 2025 Zidane Solahudin</p>
        </div>
        <p class="mt-3 text-sm text-muted">Dashboard produktivitas mahasiswa untuk rutinitas, tugas, catatan, tangkap cepat, dan alat fokus.</p>
      </div>
      </div>

      <!-- Baris penutup: diam di bawah sesudah panel, tidak melayang -->
      <div class="card settings-save-bar flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p class="text-sm text-muted">Tombol ini menyimpan nama tampilan dan target fokus. Tema, font, dan notifikasi sudah tersimpan seketika.</p>
        <button type="button" id="saveSettingsBtn" class="btn-primary w-full flex-none px-6 sm:w-auto">Simpan pengaturan</button>
      </div>
    </div>
  `;

  this.attachEventListeners();
},

  // Field akun disegarkan tanpa membuang editan nama yang belum
  // disimpan. Akun berganti berarti form wajib diisi dari akun baru,
  // bukan menyisakan nama akun lama.
  refreshUserFields(force = false) {
    const user = auth.currentUser || AppState.currentUser;
    const nameInput = document.getElementById("displayName");
    const emailInput = document.getElementById("email");
    const verifyBtn = document.getElementById("verifyEmailBtn");
    this.renderNotificationPermission();
    if (!nameInput && !emailInput) return;
    if (!user) {
      this.clearUserForm();
      return;
    }
    const accountChanged = this._formUid !== user.uid;
    if (nameInput) {
      const hasUnsavedEdit = !accountChanged &&
        nameInput.value !== this._lastKnownName;
      if (force || accountChanged || !hasUnsavedEdit) {
        nameInput.value = user.displayName || "";
      }
      nameInput.placeholder = "Nama yang tampil di sapaan";
    }
    this._lastKnownName = user.displayName || "";
    this._formUid = user.uid;
    if (emailInput) {
      emailInput.value = user.email || "";
      emailInput.placeholder = "nama@email.com";
    }
    if (verifyBtn) {
      verifyBtn.textContent = user.emailVerified ? "Sudah terverifikasi" : "Verifikasi email";
      verifyBtn.disabled = Boolean(user.emailVerified);
    }
  },

  clearUserForm() {
    this._formUid = null;
    this._lastKnownName = "";
    const nameInput = document.getElementById("displayName");
    const emailInput = document.getElementById("email");
    const passwordInput = document.getElementById("password");
    const verifyBtn = document.getElementById("verifyEmailBtn");
    const importFile = document.getElementById("importFile");
    if (nameInput) { nameInput.value = ""; nameInput.placeholder = "Memuat nama..."; }
    if (emailInput) { emailInput.value = ""; emailInput.placeholder = "Memuat email..."; }
    if (passwordInput) passwordInput.value = "";
    if (importFile) importFile.value = "";
    if (verifyBtn) {
      verifyBtn.textContent = "Verifikasi email";
      verifyBtn.disabled = false;
    }
  },

  renderNotificationPermission() {
    const text = document.getElementById("notifPermissionText");
    const btn = document.getElementById("notifPermissionBtn");
    if (!text || !btn) return;
    const state = window.NotificationManager?.permissionState?.() ||
      (typeof Notification === "undefined" ? "unsupported" : Notification.permission);
    if (state === "granted") {
      text.textContent = "Izin notifikasi browser sudah aktif.";
      btn.classList.add("hidden");
    } else if (state === "denied") {
      text.textContent = "Izin notifikasi ditolak di browser. Aktifkan lagi lewat pengaturan situs di browser, aplikasi tidak bisa memintanya ulang.";
      btn.classList.add("hidden");
    } else if (state === "unsupported") {
      text.textContent = "Browser ini tidak mendukung notifikasi. Pengingat tetap tampil sebagai toast di dalam aplikasi.";
      btn.classList.add("hidden");
    } else {
      text.textContent = "Izin notifikasi browser belum aktif, pengingat hanya tampil di dalam aplikasi.";
      btn.classList.remove("hidden");
    }
  },

  // Ganti panel kategori tanpa render ulang: semua panel tetap di DOM,
  // jadi isian yang belum disimpan di kategori lain tidak hilang dan
  // Simpan pengaturan tetap membaca semuanya dari kategori mana pun.
  setActiveCategory(category, { focus = false } = {}) {
    const buttons = [...document.querySelectorAll("[data-settings-category]")];
    if (!buttons.some((btn) => btn.dataset.settingsCategory === category)) return;
    this._activeCategory = category;
    buttons.forEach((btn) => {
      const active = btn.dataset.settingsCategory === category;
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(`settings-panel-${btn.dataset.settingsCategory}`);
      if (panel) panel.hidden = !active;
      if (active) {
        // Chip aktif di HP digeser masuk pandangan di dalam deretannya
        // saja, tanpa menggeser area konten atau halaman.
        const nav = btn.parentElement;
        if (nav && nav.scrollWidth > nav.clientWidth) {
          const target = btn.offsetLeft - (nav.clientWidth - btn.offsetWidth) / 2;
          nav.scrollTo({
            left: Math.max(0, target),
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
          });
        }
        if (focus) btn.focus({ preventScroll: true });
      }
    });
  },

  attachEventListeners() {
    const categoryButtons = [...document.querySelectorAll("[data-settings-category]")];
    categoryButtons.forEach((btn, index) => {
      btn.addEventListener("click", () => this.setActiveCategory(btn.dataset.settingsCategory));
      btn.addEventListener("keydown", (e) => {
        const last = categoryButtons.length - 1;
        let next = null;
        if (e.key === "ArrowDown" || e.key === "ArrowRight") next = index === last ? 0 : index + 1;
        else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = index === 0 ? last : index - 1;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = last;
        if (next === null) return;
        e.preventDefault();
        this.setActiveCategory(categoryButtons[next].dataset.settingsCategory, { focus: true });
      });
    });
    document.getElementById("saveSettingsBtn")?.addEventListener("click", () => this.saveAllSettings());
    document.getElementById("updatePasswordBtn")?.addEventListener("click", () => this.updatePassword());
    document.getElementById("verifyEmailBtn")?.addEventListener("click", () => this.verifyEmail());
    document.getElementById("deleteAccountBtn")?.addEventListener("click", () => this.deleteAccount());
    document.getElementById("exportDataBtn")?.addEventListener("click", () => this.exportData());
    document.getElementById("importDataBtn")?.addEventListener("click", () => document.getElementById("importFile")?.click());
    document.getElementById("importFile")?.addEventListener("change", (e) => this.importData(e));
    document.getElementById("resetDataBtn")?.addEventListener("click", () => this.resetData());
    document.getElementById("notifPermissionBtn")?.addEventListener("click", async () => {
      const granted = await window.NotificationManager?.requestPermissionWithInteraction?.();
      this.renderNotificationPermission();
      showToast(
        granted ? "Notifikasi browser diaktifkan." : "Izin notifikasi belum diberikan.",
        granted ? "success" : "warning"
      );
    });

    // Tema, font, dan toggle notifikasi berlaku seketika dan langsung
    // tersimpan. Gagal simpan mengembalikan kontrol ke nilai tersimpan.
    document.querySelectorAll('input[name="darkMode"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const previous = this.settings.darkMode;
        this.settings.darkMode = radio.value;
        if (!this.persistSettings({ darkMode: radio.value })) {
          this.settings.darkMode = previous;
          this.applySettings();
          document.querySelectorAll('input[name="darkMode"]').forEach((r) => {
            r.checked = r.value === previous;
          });
        }
      });
    });
    document.querySelectorAll('input[name="fontSize"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const previous = this.settings.fontSize;
        this.settings.fontSize = radio.value;
        if (!this.persistSettings({ fontSize: radio.value })) {
          this.settings.fontSize = previous;
          this.applySettings();
          document.querySelectorAll('input[name="fontSize"]').forEach((r) => {
            r.checked = r.value === previous;
          });
        }
      });
    });
    const notifMap = {
      notifDeadline: "deadline",
      notifTaskComplete: "taskComplete",
      notifDailySummary: "dailySummary",
      notifSound: "sound"
    };
    Object.entries(notifMap).forEach(([id, key]) => {
      document.getElementById(id)?.addEventListener("change", (e) => {
        const previous = this.settings.notifications[key];
        this.settings.notifications = { ...this.settings.notifications, [key]: e.target.checked };
        if (!this.persistSettings({ notifications: { [key]: e.target.checked } })) {
          this.settings.notifications = { ...this.settings.notifications, [key]: previous };
          e.target.checked = previous;
        }
      });
    });
    this.renderNotificationPermission();
  },

  saveAllSettings() {
    const captured = captureSession();
    // Tema, font, dan notifikasi sudah tersimpan seketika saat diubah.
    // Di sini hanya target fokus dan nama tampilan.
    const focusInput = document.getElementById("focusTargetInput");
    const focusValue = Number(focusInput?.value);
    let focusPatch = {};
    if (focusInput && focusValue !== this._renderedFocusTarget) {
      if (!isValidFocusTargetMinutes(focusValue)) {
        showToast(`Target fokus harus ${MIN_FOCUS_TARGET_MINUTES} sampai ${MAX_FOCUS_TARGET_MINUTES} menit.`, "error");
        this.setActiveCategory("tampilan");
        focusInput.focus();
        return;
      }
      focusPatch = { focusTargetMinutes: Math.round(focusValue) };
      this.settings.focusTargetMinutes = focusPatch.focusTargetMinutes;
    }
    if (!this.persistSettings(focusPatch)) return;
    if (focusInput) focusInput.value = String(this.settings.focusTargetMinutes);
    showToast("Pengaturan disimpan.", "success");
    StudyTracker.renderDashboardWidget();

    const newName = document.getElementById("displayName")?.value.trim();
    const user = auth.currentUser;
    if (newName && user && newName !== user.displayName) {
      updateProfile(user, { displayName: newName })
        .then(() => {
          if (!isSessionCurrent(captured)) return;
          this._lastKnownName = newName;
          showToast("Nama berhasil diupdate!", "success");
          const hour = new Date().getHours();
          const greeting = hour < 11 ? "Pagi" : hour < 15 ? "Siang" : hour < 19 ? "Sore" : "Malam";
          const welcome = document.getElementById("welcomeText");
          if (welcome) welcome.innerText = `${greeting}, ${newName}`;
          // Inisial avatar ikut berubah di sidebar, header, dan dropdown.
          window.profileManager?.updateUserInfo?.();
        })
        .catch((err) => {
          if (isSessionCurrent(captured)) showToast(err.message, "error");
        });
    }
  },

  async updatePassword() {
    const user = auth.currentUser;
    if (!user) {
      showToast("Login dulu untuk mengganti password.", "error");
      return;
    }
    const password = document.getElementById("password")?.value;
    if (!password || password.length < 6) {
      showToast("Password minimal 6 karakter!", "error");
      return;
    }
    try {
      await updatePassword(user, password);
      showToast("Password berhasil diupdate!", "success");
      document.getElementById("password").value = "";
    } catch (err) {
      showToast(
        err.code === "auth/requires-recent-login"
          ? "Demi keamanan, login ulang dulu lalu ganti password lagi."
          : err.message,
        "error"
      );
    }
  },

  async verifyEmail() {
    const user = auth.currentUser;
    if (!user) {
      showToast("Login dulu untuk verifikasi email.", "error");
      return;
    }
    try {
      await sendEmailVerification(user);
      showToast("Email verifikasi telah dikirim! Cek inbox atau Spam.", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  },

  // Koleksi Firestore milik aplikasi ini untuk satu pengguna. Koleksi
  // chats adalah data lama fitur yang sudah dicabut: tidak dibaca lagi,
  // tetapi hapus data dan hapus akun tetap membersihkannya.
  _userCollections: ["tasks", "notes", "routines", "captures", "chats", "dailyFocus", "reminders", "custom_reminders"],

  async deleteAllUserData(uid) {
    let deleted = 0;
    let failed = 0;
    for (const name of this._userCollections) {
      const snapshot = await getDocs(
        query(collection(db, name), where("userId", "==", uid))
      );
      const results = await Promise.allSettled(
        snapshot.docs.map((docSnap) => deleteDoc(docSnap.ref))
      );
      deleted += results.filter((r) => r.status === "fulfilled").length;
      failed += results.filter((r) => r.status === "rejected").length;
    }
    return { deleted, failed };
  },

  async deleteAccount() {
    const user = auth.currentUser;
    if (!user) {
      showToast("Tidak ada akun yang sedang login.", "error");
      return;
    }
    const okAccount = await askDeleteConfirmation({
      title: "Hapus akun ini?",
      itemName: user.email || user.displayName || "",
      message: "Akun dan semua data akan hilang permanen. Tindakan ini tidak bisa dibatalkan.",
      confirmLabel: "Hapus akun",
    });
    if (!okAccount) return;
    const captured = captureSession();
    try {
      // Data dihapus dulu, akun terakhir. Bila data gagal terhapus,
      // akun tidak ikut dihapus supaya datanya tidak yatim.
      const { failed } = await this.deleteAllUserData(user.uid);
      if (failed > 0) {
        showToast(`Akun belum dihapus: ${failed} data gagal terhapus. Coba lagi.`, "error");
        return;
      }
      await user.delete();
      showToast("Akun dan semua data berhasil dihapus.", "success");
      // Logout senyap: tidak ada toast logout kedua.
      await window.auth?.logout?.({ silent: true });
    } catch (err) {
      if (!isSessionCurrent(captured) && err.code !== "auth/requires-recent-login") return;
      showToast(
        err.code === "auth/requires-recent-login"
          ? "Demi keamanan, login ulang dulu lalu hapus akun lagi. Data yang sudah terhapus tidak kembali."
          : `Gagal menghapus akun: ${err.message}`,
        "error"
      );
    }
  },

  exportData() {
    if (!AppState.currentUser) {
      showToast("Login dulu untuk mengekspor data.", "error");
      return;
    }
    if (!AppState.dataLoaded) {
      showToast("Data belum selesai dimuat, tunggu sebentar lalu ekspor lagi.", "warning");
      return;
    }
    const strip = (items) => items.map(({ id, userId, streak, ...rest }) => rest);
    const data = {
      app: "Co-Dash",
      version: 1,
      exportedAt: new Date().toISOString(),
      counts: {
        tasks: AppState.tasks.length,
        notes: AppState.notes.length,
        routines: AppState.routines.length,
        captures: AppState.captures.length
      },
      tasks: strip(AppState.tasks),
      notes: strip(AppState.notes),
      routines: strip(AppState.routines),
      captures: strip(AppState.captures)
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `codash-tugas-catatan-rutinitas-${todayKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(
      `Diekspor: ${data.counts.tasks} tugas, ${data.counts.notes} catatan, ${data.counts.routines} rutinitas, ${data.counts.captures} tangkapan.`,
      "success"
    );
  },

  // Validasi seluruh file sebelum satu pun tulisan: file rusak ditolak
  // utuh, tidak ada impor sebagian yang membingungkan.
  validateImport(data) {
    // Bagian lama seperti chatHistory dari file ekspor versi sebelumnya
    // ditoleransi dan diabaikan. File lama tanpa tangkapan juga aman:
    // bagian captures boleh tidak ada.
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { error: "File bukan cadangan Co-Dash yang valid." };
    }
    const sections = ["tasks", "notes", "routines", "captures"];
    if (!sections.some((name) => Array.isArray(data[name]))) {
      return { error: "File tidak berisi tugas, catatan, rutinitas, atau tangkapan." };
    }
    for (const name of sections) {
      if (data[name] != null && !Array.isArray(data[name])) {
        return { error: `Bagian ${name} di file rusak.` };
      }
      if ((data[name] || []).length > 1000) {
        return { error: `Bagian ${name} terlalu banyak, maksimal 1000 item.` };
      }
    }
    const text = (value, max) =>
      typeof value === "string" && value.trim().length > 0 && value.length <= max;
    const tasks = [];
    for (const item of data.tasks || []) {
      if (!item || typeof item !== "object" || !text(item.title, 500)) {
        return { error: "Ada tugas tanpa judul yang valid di file." };
      }
      if (item.deadline && !isValidDateKey(item.deadline)) {
        return { error: "Ada deadline tugas yang rusak di file." };
      }
      tasks.push({
        title: item.title.trim(),
        deadline: item.deadline || "",
        priority: ["high", "medium", "low"].includes(item.priority) ? item.priority : "medium",
        done: Boolean(item.done),
        completedAt: typeof item.completedAt === "string" ? item.completedAt : null,
        overdueNotified: Boolean(item.overdueNotified),
        timestamp: Number.isFinite(item.timestamp) ? item.timestamp : Date.now()
      });
    }
    const notes = [];
    for (const item of data.notes || []) {
      if (!item || typeof item !== "object" || !text(item.title, 500) ||
          typeof item.content !== "string" || item.content.length > 50000) {
        return { error: "Ada catatan yang rusak di file." };
      }
      notes.push({
        title: item.title.trim(),
        tag: typeof item.tag === "string" && item.tag ? item.tag.slice(0, 100) : "Umum",
        content: item.content,
        date: typeof item.date === "string" ? item.date : "",
        timestamp: Number.isFinite(item.timestamp) ? item.timestamp : Date.now()
      });
    }
    const validDays = ["senin", "selasa", "rabu", "kamis", "jumat", "sabtu", "minggu"];
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    const routines = [];
    for (const item of data.routines || []) {
      if (!item || typeof item !== "object" || !text(item.title, 500) ||
          !timePattern.test(item.startTime || "") || !timePattern.test(item.endTime || "")) {
        return { error: "Ada rutinitas yang rusak di file." };
      }
      const history = {};
      if (item.history && typeof item.history === "object" && !Array.isArray(item.history)) {
        for (const [key, value] of Object.entries(item.history)) {
          if (isValidDateKey(key)) history[key] = Boolean(value);
        }
      }
      routines.push({
        title: item.title.trim(),
        icon: typeof item.icon === "string" && item.icon ? item.icon.slice(0, 8) : "📌",
        startTime: item.startTime,
        endTime: item.endTime,
        days: Array.isArray(item.days) ? item.days.filter((d) => validDays.includes(d)) : [],
        history,
        lastCompleted: isValidDateKey(item.lastCompleted) ? item.lastCompleted : null,
        createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now()
      });
    }
    const captures = [];
    for (const item of data.captures || []) {
      if (!item || typeof item !== "object" || !text(item.text, CAPTURE_MAX_LENGTH)) {
        return { error: "Ada tangkapan yang rusak di file." };
      }
      captures.push({
        text: item.text.trim(),
        createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now()
      });
    }
    return { tasks, notes, routines, captures };
  },

  async importData(event) {
    const file = event.target.files?.[0];
    // Input di-reset supaya file yang sama bisa dipilih lagi.
    event.target.value = "";
    if (!file) return;
    const captured = captureSession();
    if (!captured.uid) {
      showToast("Login dulu untuk mengimpor data.", "error");
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch (err) {
      showToast("File tidak valid: isinya bukan JSON cadangan Co-Dash.", "error");
      return;
    }
    const validated = this.validateImport(parsed);
    if (validated.error) {
      showToast(`Impor ditolak: ${validated.error}`, "error");
      return;
    }
    const writes = [
      ...validated.tasks.map((item) => ["tasks", item]),
      ...validated.notes.map((item) => ["notes", item]),
      ...validated.routines.map((item) => ["routines", item]),
      ...validated.captures.map((item) => ["captures", item])
    ];
    if (!writes.length) {
      showToast("File tidak berisi data untuk diimpor.", "warning");
      return;
    }
    // ID baru dari Firestore, userId akun aktif, data lama tidak ditimpa.
    const results = await Promise.allSettled(
      writes.map(([name, item]) =>
        addDoc(collection(db, name), { ...item, userId: captured.uid }))
    );
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.length - ok;
    if (!isSessionCurrent(captured)) return;
    await Promise.allSettled([TaskManager.load(), NoteManager.load(), RoutineManager.load(), CaptureManager.load()]);
    if (!isSessionCurrent(captured)) return;
    Dashboard.update();
    if (failed === 0) {
      showToast(
        `Impor selesai: ${validated.tasks.length} tugas, ${validated.notes.length} catatan, ${validated.routines.length} rutinitas, ${validated.captures.length} tangkapan ditambahkan.`,
        "success"
      );
    } else {
      showToast(`Impor sebagian: ${ok} item masuk, ${failed} item gagal ditulis.`, "error");
    }
  },

  async resetData() {
    const captured = captureSession();
    if (!captured.uid) {
      showToast("Login dulu untuk menghapus data.", "error");
      return;
    }
    const okData = await askDeleteConfirmation({
      title: "Hapus semua data?",
      message: "Semua tugas, catatan, rutinitas, tangkapan, catatan fokus, pengingat, dan data lama fitur yang sudah dicabut akan hilang. Tindakan ini tidak bisa dibatalkan.",
      confirmLabel: "Hapus data",
    });
    if (!okData) return;
    try {
      const { deleted, failed } = await this.deleteAllUserData(captured.uid);
      if (!isSessionCurrent(captured)) return;
      AppState.tasks = [];
      AppState.notes = [];
      AppState.routines = [];
      AppState.captures = [];
      AppState.activityLog = {};
      saveActivityLog();
      StudyTracker.clearCache();
      TaskManager.render();
      NoteManager.render("");
      RoutineManager.render();
      CaptureManager.render();
      Dashboard.flushUpdate();
      StudyTracker.renderDashboardWidget({ force: true });
      StudyTracker.renderToolsChart({ force: true });
      if (failed === 0) {
        showToast(`Semua data terhapus (${deleted} dokumen).`, "success");
      } else {
        showToast(`${deleted} dokumen terhapus, ${failed} gagal. Muat ulang untuk memeriksa sisanya.`, "error");
        await Promise.allSettled([TaskManager.load(), NoteManager.load(), RoutineManager.load(), CaptureManager.load()]);
      }
    } catch (err) {
      if (isSessionCurrent(captured)) {
        showToast(`Gagal menghapus data: ${err.message}`, "error");
      }
    }
  }
};
