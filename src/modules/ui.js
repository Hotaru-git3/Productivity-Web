import { AppState, beginSession, endSession, isSessionCurrent } from "./state";
import { Dashboard } from "./dashboard";
import { getWordOfDay } from "../utils/constants";
import { TaskManager, clearTaskSessionState } from "./tasks";
import { NoteManager, clearNoteSessionState } from "./notes";
import { ChatManager, clearChatSessionState } from "./chat";
import { RoutineManager, clearRoutineSessionState } from "./routines";
import { StudyTracker } from "./studyTracker";
import { todayKey } from "../utils/dateLocal";

import { fetchWeatherAuto } from './weather.js';
import { escapeHtml } from "../utils/escape";
import { isAnyModalOpen } from "../utils/modalFocus";
import { buildRoute, parseRoute, VALID_TABS } from "../utils/router";

export const renderCurrentDate = () => {
  const dateElement = document.getElementById("dateDisplay");
  if (!dateElement) return;

  const today = new Date();
  
  // Pake Intl.DateTimeFormat biar dapet format lokal yang enak dibaca
  const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
  dateElement.innerText = today.toLocaleDateString('id-ID', options);
};

// src/modules/ui.js

export const updateDashboardInfo = async () => {
  const weatherEl = document.getElementById("weatherDisplay");
  const dateEl = document.getElementById("dateDisplay");
  if (!weatherEl) return;

  // Render Tanggal tetep jalan
  const now = new Date();
  if (dateEl) {
    dateEl.innerText = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  // Minta lokasi tanpa fallback
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        // KONDISI SUKSES: Render cuaca asli
        const data = await fetchWeatherAuto(pos.coords.latitude, pos.coords.longitude);
        if (data) {
          weatherEl.innerHTML = `
  <div class="flex items-center gap-3 card p-2 px-4 rounded-xl border border-line animate-fade-in">
    <i class="fa-solid ${escapeHtml(data.iconClass)} text-2xl" aria-hidden="true"></i>
    <div class="min-w-0 text-left">
      <p class="text-xl font-bold leading-none">${escapeHtml(data.temp)}°C</p>
      <p class="mt-1 break-words text-xs font-bold uppercase tracking-wide text-primary">${escapeHtml(data.area)} - ${escapeHtml(data.desc)}</p>
    </div>
  </div>
`;
        } else {
          weatherEl.innerHTML = `
            <div class="inline-flex items-center gap-2 rounded-[11px] bg-surface-2 px-3 py-2 text-xs font-semibold text-muted">
              <i class="fa-solid fa-cloud" aria-hidden="true"></i> Cuaca tidak tersedia saat ini
            </div>
          `;
        }
      },
      (err) => {
        // KONDISI ERROR/DITOLAK: Tampilkan pesan error, jangan fallback ke Jakarta
        console.warn("Geolocation Error:", err.message);
        weatherEl.innerHTML = `
          <div class="inline-flex items-center gap-2 rounded-[11px] bg-danger-soft px-3 py-2 text-xs font-semibold text-danger">
            <i class="fa-solid fa-location-dot" aria-hidden="true"></i> Izin lokasi diperlukan untuk cuaca
          </div>
        `;
      },
      { timeout: 10000, maximumAge: 10 * 60 * 1000 }
    );
  } else {
    weatherEl.innerHTML = `<span class="text-xs text-muted">Browser tidak mendukung lokasi</span>`;
  }
};

let lastWordDayKey = null;
export function updateWordOfDay() {
  const dayKey = todayKey();
  const word = getWordOfDay();
  const jpKanji = document.getElementById("jpKanji");
  const jpRomaji = document.getElementById("jpRomaji");
  if (jpKanji) jpKanji.innerText = word.kanji;
  if (jpRomaji) jpRomaji.innerText = `(${word.romaji}) - ${word.meaning}`;
  lastWordDayKey = dayKey;
  return dayKey;
}

export const UI = {
  _authUid: null,
  _loadPromise: null,
  sidebar: null,
  overlay: null,

  isMobile() {
    return window.innerWidth < 1024;
  },

  init() {
    // Posisi scroll area konten diatur aplikasi sendiri. Tanpa ini
    // browser memulihkan scroll dan melompat ke anchor hash saat
    // Back, Forward, atau refresh, sehingga judul menu terpotong.
    if ("scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual";
    }
    this.sidebar = document.getElementById("sidebar");
    this.overlay = document.getElementById("overlay");
    this.initTheme();
    this.initEventListeners();
    this.syncSidebarAccessibility();
    window.addEventListener("resize", () => this.syncSidebarAccessibility());
    // Back, Forward, dan hash lama yang diketik manual semuanya
    // masuk jalur yang sama: alamat dibaca, dirapikan bila perlu,
    // lalu menu yang cocok ditampilkan.
    window.addEventListener("popstate", () => this.handleRouteChange());
    window.addEventListener("hashchange", () => this.handleRouteChange());
    this.handleRouteChange();
    this.scheduleMidnightRefresh();
  },

  // Lewat tengah malam kata hari ini, streak, dan label hari disegarkan
  // tanpa menunggu pengguna berpindah menu.
  scheduleMidnightRefresh() {
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 5, 0);
    setTimeout(() => {
      updateWordOfDay();
      Dashboard.update();
      StudyTracker.renderDashboardWidget({ force: true });
      StudyTracker.renderToolsChart({ force: true });
      this.scheduleMidnightRefresh();
    }, Math.max(1000, next - now));
  },

  handleRouteChange() {
    const route = parseRoute(window.location.href);
    if (!route.isCanonical) {
      // Akar, alamat tidak dikenal, dan hash lama dirapikan sekali
      // dengan replaceState: tidak ada entri riwayat dobel dan
      // tidak ada lompatan anchor ke section menu.
      window.history.replaceState(null, "", route.canonical);
    }
    this.switchTab(route.tab, false);
  },

  switchTab(tabId, updateHistory = true) {
    if (!VALID_TABS.includes(tabId)) tabId = "dashboard";
    document.querySelectorAll(".tab-content").forEach(el => el.classList.add("hidden"));
    const targetTab = document.getElementById(tabId);
    if (targetTab) targetTab.classList.remove("hidden");

    document.querySelectorAll(".nav-btn, .bottom-nav-btn").forEach(btn => {
      const isActive = btn.dataset.tab === tabId;
      btn.classList.toggle("active-tab", isActive);
      if (isActive) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    this.updateNavIndicator();

    if (tabId === "dashboard") {
      Dashboard.update();
      StudyTracker.renderDashboardWidget();
    }
    if (tabId === "tools") {
      updateWordOfDay();
      Dashboard.updateMiniStats();
      StudyTracker.renderToolsChart();
    }
    if (tabId === "settings") {
      window.settingsManager?.refreshUserFields?.();
    }
    if (tabId === "tasks") TaskManager.getFilterFromURL();
    if (tabId === "notes") NoteManager.getSearchFromURL();

    const contentArea = document.getElementById("content-area");
    if (contentArea) contentArea.scrollTop = 0;
    if (this.isMobile()) this.closeSidebar();

    if (updateHistory) {
      const current = parseRoute(window.location.href);
      if (current.tab === tabId) {
        // Klik menu yang sedang aktif tidak menumpuk riwayat dan
        // tidak membuang pencarian atau filter yang sedang dipakai.
        if (!current.isCanonical) {
          window.history.replaceState(null, "", current.canonical);
        }
      } else {
        // Alamat bersih ditulis dengan pushState. Parameter menu
        // sebelumnya tidak ikut, misalnya filter tugas tidak lagi
        // menempel saat pindah ke Pengaturan.
        window.history.pushState(null, "", buildRoute(tabId));
      }
    }
  },

  // Indikator kiri sidebar bergeser mengikuti menu aktif.
  updateNavIndicator() {
    const indicator = document.getElementById("navIndicator");
    const sidebar = document.getElementById("sidebar");
    const active = sidebar?.querySelector(".nav-btn.active-tab");
    if (!indicator || !sidebar || !active) return;
    const sidebarRect = sidebar.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.height === 0) { indicator.style.opacity = "0"; return; }
    const top = activeRect.top - sidebarRect.top + 8;
    indicator.style.height = `${Math.max(activeRect.height - 16, 16)}px`;
    indicator.style.transform = `translateY(${top}px)`;
    indicator.style.opacity = "1";
  },

  // Sidebar tertutup di bawah 1024px tidak boleh terjangkau Tab atau
  // pembaca layar. Di desktop sidebar selalu tampil dan tidak inert.
  syncSidebarAccessibility() {
    if (!this.sidebar) return;
    // Layar melebar ke desktop saat drawer terbuka: keadaan mobile
    // dibersihkan supaya overlay dan kunci scroll tidak tertinggal.
    if (!this.isMobile() && this.sidebar.classList.contains("is-open")) {
      this.sidebar.classList.remove("is-open");
      this.overlay?.classList.remove("is-open");
      document.body.classList.remove("drawer-open");
      document.getElementById("openSidebarBtn")?.setAttribute("aria-expanded", "false");
    }
    const closedOnMobile = this.isMobile() &&
      this.sidebar.classList.contains("-translate-x-full");
    if (closedOnMobile) {
      if (this.sidebar.contains(document.activeElement)) {
        document.getElementById("openSidebarBtn")?.focus({ preventScroll: true });
      }
      this.sidebar.inert = true;
      this.sidebar.setAttribute("aria-hidden", "true");
    } else {
      this.sidebar.inert = false;
      this.sidebar.removeAttribute("aria-hidden");
    }
  },

  // Drawer HP: sidebar bergeser masuk, overlay memudar, item menu
  // muncul berurutan sangat halus. Semua geraknya di CSS, di sini
  // hanya keadaan, fokus, dan kunci scroll latar.
  openSidebar() {
    if (!this.sidebar) return;
    this.sidebar.inert = false;
    this.sidebar.removeAttribute("aria-hidden");
    // Kelas is-open dipasang sebelum translate dilepas supaya animasi
    // item ikut jalan pada buka pertama juga.
    this.sidebar.classList.add("is-open");
    this.sidebar.classList.remove("-translate-x-full");
    document.getElementById("openSidebarBtn")?.setAttribute("aria-expanded", "true");
    this.overlay?.classList.add("is-open");
    if (this.isMobile()) {
      document.body.classList.add("drawer-open");
      document.getElementById("closeSidebarBtn")?.focus({ preventScroll: true });
    }
  },

  closeSidebar() {
    if (!this.sidebar) return;
    const focusInside = this.sidebar.contains(document.activeElement);
    this.sidebar.classList.add("-translate-x-full");
    this.sidebar.classList.remove("is-open");
    document.getElementById("openSidebarBtn")?.setAttribute("aria-expanded", "false");
    this.overlay?.classList.remove("is-open");
    document.body.classList.remove("drawer-open");
    if (focusInside && this.isMobile()) {
      document.getElementById("openSidebarBtn")?.focus({ preventScroll: true });
    }
    this.syncSidebarAccessibility();
  },

  toggleSidebar() {
    if (this.sidebar.classList.contains("-translate-x-full")) {
      this.openSidebar();
    } else {
      this.closeSidebar();
    }
  },

  readThemeMode() {
    try {
      const settings = JSON.parse(localStorage.getItem("codash_settings") || "null");
      if (settings && ["light", "dark", "system"].includes(settings.darkMode)) return settings.darkMode;
      const legacy = localStorage.getItem("theme");
      if (legacy === "dark" || legacy === "light") return legacy;
    } catch (e) { /* abaikan, pakai sistem */ }
    return "system";
  },

  applyThemeMode(mode) {
    const isDark = mode === "dark" ||
      (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", isDark);
    // Kunci lama disamakan dengan hasil akhir supaya script di head konsisten.
    try { localStorage.setItem("theme", isDark ? "dark" : "light"); } catch (e) { /* abaikan */ }
    return isDark;
  },

  initTheme() {
    this.applyThemeMode(this.readThemeMode());
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      if (this.readThemeMode() === "system") {
        this.applyThemeMode("system");
        Dashboard.update();
      }
    };
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onSystemChange);
    } else if (typeof media.addListener === "function") {
      media.addListener(onSystemChange);
    }
  },

  initEventListeners() {
    const openBtn = document.getElementById("openSidebarBtn");
    const closeBtn = document.getElementById("closeSidebarBtn");

    openBtn?.addEventListener("click", () => this.openSidebar());
    closeBtn?.addEventListener("click", () => this.closeSidebar());
    this.overlay?.addEventListener("click", () => this.closeSidebar());
    window.addEventListener("resize", () => this.updateNavIndicator());
    window.addEventListener("load", () => this.updateNavIndicator());

    document.addEventListener("keydown", (e) => {
      // Drawer terbuka di HP berperilaku seperti dialog: Tab berputar
      // di dalam drawer, tidak lari ke konten di belakang overlay.
      if (e.key === "Tab" && this.isMobile() && this.sidebar &&
          this.sidebar.classList.contains("is-open")) {
        const focusables = [...this.sidebar.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )].filter((el) => el.getClientRects().length > 0);
        if (focusables.length) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus({ preventScroll: true });
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus({ preventScroll: true });
          }
        }
        return;
      }
      if (e.key === "Escape") {
        const focusTargetModal = document.getElementById("focusTargetModal");
        if (focusTargetModal) { StudyTracker.closeTargetModal(); return; }
        const profileModal = document.getElementById("profileModal");
        if (profileModal) { window.profileManager?.closeProfile(); return; }
        const resetModal = document.getElementById("resetModal");
        if (resetModal && !resetModal.classList.contains("hidden")) { window.closeResetModal?.(); return; }
        const noteModal = document.getElementById("noteModal");
        if (noteModal && !noteModal.classList.contains("hidden")) { window.noteManager?.closeModal(); return; }
        const routineModal = document.getElementById("routineModal");
        if (routineModal && !routineModal.classList.contains("hidden")) { window.routineManager?.closeModal(); return; }
        const confirmModal = document.getElementById("confirmModal");
        if (confirmModal && !confirmModal.classList.contains("hidden")) { window.confirmModal?.close(); return; }
        const dropdown = document.getElementById("profileDropdown");
        if (dropdown && !dropdown.classList.contains("hidden")) {
          dropdown.classList.add("hidden");
          document.getElementById("profileMenuBtn")?.setAttribute("aria-expanded", "false");
          document.getElementById("profileMenuBtn")?.focus({ preventScroll: true });
          return;
        }
        if (this.isMobile() && this.sidebar && !this.sidebar.classList.contains("-translate-x-full")) {
          this.closeSidebar();
          document.getElementById("openSidebarBtn")?.focus({ preventScroll: true });
        }
        return;
      }
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const active = document.activeElement;
        const editing = active && (
          ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) ||
          active.isContentEditable
        );
        if (editing || isAnyModalOpen()) return;
        e.preventDefault();
        const candidates = [
          document.getElementById("globalSearch"),
          document.getElementById("notesSearchMobile"),
        ];
        const visible = candidates.find((el) => el && el.getClientRects().length > 0);
        if (visible) {
          visible.focus({ preventScroll: true });
        } else {
          // Di mobile kolom header tersembunyi: buka Catatan lalu
          // fokuskan kolom cari di dalam menu itu.
          this.switchTab("notes");
          document.getElementById("notesSearchMobile")?.focus({ preventScroll: true });
        }
      }
    });
  },

  clearLoggedOutSurfaces() {
    clearTaskSessionState();
    clearNoteSessionState();
    clearRoutineSessionState();
    clearChatSessionState();
    StudyTracker.clearCache();
    StudyTracker.closeTargetModal({ restoreFocus: false });
    window.pomodoro?.stopAll?.();
    window.music?.stop?.({ silent: true });
    window.settingsManager?.clearUserForm?.();
    window.profileManager?.clearUserInfo?.();
    window.profileManager?.closeProfile?.();
    window.profileManager?.closeDropdown?.();

    TaskManager.render();
    NoteManager.render("");
    RoutineManager.render();
    Dashboard.flushUpdate();

    ["globalSearch", "notesSearchMobile", "chatInput", "taskInput", "taskDeadline"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    const route = parseRoute(window.location.href);
    // Parameter menu yang relevan dipertahankan: keadaan logout
    // sesaat sebelum login selesai tidak boleh membuang filter
    // atau pencarian dari bookmark yang sedang dibuka.
    window.history.replaceState(null, "", buildRoute(route.tab, route.params));

    const welcomeText = document.getElementById("welcomeText");
    if (welcomeText) welcomeText.innerText = "Halo";
    const weatherEl = document.getElementById("weatherDisplay");
    if (weatherEl) weatherEl.innerHTML = '<span class="text-xs text-muted">Memeriksa cuaca...</span>';
  },

  async renderAuthState(user) {
    const loginScreen = document.getElementById("loginScreen");
    const mainDashboard = document.getElementById("mainDashboard");

    if (!user) {
      this._authUid = null;
      this._loadPromise = null;
      endSession();
      loginScreen?.classList.remove("hidden");
      mainDashboard?.classList.add("hidden");
      mainDashboard?.classList.remove("flex");
      this.clearLoggedOutSurfaces();
      return;
    }

    // Panggilan ulang untuk uid yang sama (misalnya refresh token)
    // tidak memuat ulang data dan tidak membatalkan pekerjaan berjalan.
    if (this._authUid === user.uid && AppState.currentUser?.uid === user.uid) {
      return this._loadPromise;
    }
    this._authUid = user.uid;
    const captured = beginSession(user);
    updateWordOfDay();

    const displayName = user.displayName || (user.email ? user.email.split('@')[0] : "User");
    const hour = new Date().getHours();
    const greeting = hour < 11 ? "Pagi" : hour < 15 ? "Siang" : hour < 19 ? "Sore" : "Malam";
    const welcomeText = document.getElementById("welcomeText");
    if (welcomeText) welcomeText.innerText = `${greeting}, ${displayName}`;
    const sidebarName = document.getElementById("sidebarUserName");
    const sidebarEmail = document.getElementById("sidebarUserEmail");
    const sidebarAvatar = document.getElementById("sidebarAvatar");
    if (sidebarName) sidebarName.innerText = displayName;
    if (sidebarEmail) sidebarEmail.innerText = user.email || "";
    if (sidebarAvatar) {
      const parts = displayName.trim().split(/\s+/).filter(Boolean);
      sidebarAvatar.innerText = parts.length
        ? (parts[0].charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : "")).toUpperCase()
        : "U";
    }
    window.profileManager?.updateUserInfo?.();
    window.settingsManager?.refreshUserFields?.(true);

    loginScreen?.classList.add("hidden");
    mainDashboard?.classList.remove("hidden");
    mainDashboard?.classList.add("flex");
    requestAnimationFrame(() => this.updateNavIndicator());
    renderCurrentDate();

    // Empat koleksi dimuat paralel, kegagalan satu tidak menahan lainnya.
    this._loadPromise = (async () => {
      await Promise.allSettled([
        TaskManager.load(),
        NoteManager.load(),
        ChatManager.load(),
        RoutineManager.load()
      ]);
      if (!isSessionCurrent(captured)) return;
      AppState.dataLoaded = true;
      Dashboard.update();
      updateDashboardInfo();
      window.settingsManager?.refreshUserFields?.();
      window.profileManager?.updateUserInfo?.();
    })();
    return this._loadPromise;
  }
};
