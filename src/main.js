import "./style.css";
import { AuthManager } from "./modules/auth";
import { UI } from "./modules/ui";
import { TaskManager } from "./modules/tasks";
import { NoteManager } from "./modules/notes";
import { ChatManager } from "./modules/chat";
import { Dashboard } from "./modules/dashboard";
import { Pomodoro } from "./modules/pomodoro";
import { MusicPlayer } from "./modules/music";
import { NotificationManager } from "./modules/notifications";
import { AppState, captureSession, isSessionCurrent, saveActivityLog } from "./modules/state";
import { getNotificationSettings } from "./utils/appSettings";
import { initToast, showToast, showTaskCompleteToast, showDeadlineToast } from "./utils/toast";
import { RoutineManager } from "./modules/routines";
import { ProfileManager } from "./modules/profile";
import { SettingsManager } from "./modules/settings";
import { StudyTracker } from "./modules/studyTracker";
import { activateModalFocus, deactivateModalFocus } from "./utils/modalFocus";

// Expose globally for HTML onclick handlers
window.app = { switchTab: (tab) => UI.switchTab(tab) };
window.auth = AuthManager;
window.taskManager = TaskManager;
window.taskManager.updatePriority = TaskManager.updatePriority.bind(TaskManager);
window.noteManager = NoteManager;
window.chatManager = ChatManager;
window.music = MusicPlayer;
window.pomodoro = Pomodoro;
window.NotificationManager = NotificationManager;
window.showToast = showToast;
window.showTaskCompleteToast = showTaskCompleteToast;
window.routineManager = RoutineManager;
window.Dashboard = Dashboard;
window.profileManager = ProfileManager;
window.settingsManager = SettingsManager;
window.studyTracker = StudyTracker;

window.addEventListener("routines-updated", () => {
  console.log("🔄 Routines updated event received, refreshing dashboard...");
  if (window.Dashboard) {
    window.Dashboard.update();
    if (typeof window.Dashboard.updateRoutineWidget === 'function') {
      window.Dashboard.updateRoutineWidget();
    }
  }
});

window.addEventListener("session-logged", async () => {
  Dashboard.update();
  await StudyTracker.renderDashboardWidget({ force: true });
  await StudyTracker.renderToolsChart({ force: true });
});
window.addEventListener("session-logged-local", () => {
  Dashboard.update();
});

// Reminder modal functions
window.showReminderModal = async (taskId, taskTitle) => {
  const title = prompt("Judul reminder:", taskTitle ? `Selesaikan: ${taskTitle}` : "");
  if (!title) return;

  const soon = new Date(Date.now() + 3600000);
  const pad = (v) => String(v).padStart(2, "0");
  const localDefault = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())} ${pad(soon.getHours())}:${pad(soon.getMinutes())}`;
  const dateStr = prompt("Tanggal & waktu (YYYY-MM-DD HH:MM):", localDefault);
  if (!dateStr) return;

  const datetime = new Date(dateStr.replace(" ", "T"));
  if (isNaN(datetime.getTime())) {
    showToast("Format tanggal salah!", "error");
    return;
  }

  await NotificationManager.setCustomReminder(title, title, datetime, taskId);
};

window.shareNote = (id) => NoteManager.share(id);

// Confirm modal
window.confirmModal = {
  open(pending, fallbackFocus = "#content-area") {
    AppState.pendingDelete = pending;
    const modal = document.getElementById("confirmModal");
    if (!modal) return;
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    activateModalFocus(modal, {
      initialFocus: ".btn-secondary",
      fallbackFocus,
      onEscape: () => this.close(),
    });
  },
  close() {
    const modal = document.getElementById("confirmModal");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
      deactivateModalFocus(modal);
    }
    AppState.pendingDelete = null;
  },
  async confirm() {
    const pending = AppState.pendingDelete;
    if (pending) {
      console.log("🗑️ Confirming delete:", pending);
      if (pending.type === "task") {
        await TaskManager.delete(pending.id);
      } else if (pending.type === "note") {
        await NoteManager.delete(pending.id);
      } else if (pending.type === "chat") {
        await ChatManager.clearHistory();
      }
    }
    this.close();
  },
};

// Event listeners
window.addEventListener("user-data-loaded", () => Dashboard.update());
window.addEventListener("pomodoro-complete", (e) => {
  if (NotificationManager) {
    NotificationManager.send("Pomodoro selesai", e.detail.message || "Waktunya istirahat.", {
      tabId: "tools", tag: "pomodoro_complete", silent: false
    });
  }
});

// Fungsi global untuk email auth. Semua handler menangkap error sendiri
// supaya submit form tidak meninggalkan unhandled rejection; pesan
// kegagalan sudah ditampilkan AuthManager lewat toast.
window.handleEmailLogin = async () => {
  const email = document.getElementById("loginEmail").value;
  const password = document.getElementById("loginPassword").value;
  if (!email || !password) {
    showToast("Isi email dan password!", "error");
    return false;
  }
  try {
    await AuthManager.loginWithEmail(email, password);
    return true;
  } catch (error) {
    return false;
  }
};

window.handleEmailRegister = async () => {
  const email = document.getElementById("registerEmail").value;
  const password = document.getElementById("registerPassword").value;
  if (!email || !password) {
    showToast("Isi email dan password!", "error");
    return false;
  }
  if (password.length < 6) {
    showToast("Password minimal 6 karakter!", "error");
    return false;
  }
  try {
    await AuthManager.registerWithEmail(email, password);
    return true;
  } catch (error) {
    return false;
  }
};

window.handleGoogleLogin = async () => {
  try {
    await AuthManager.loginWithGoogle();
    return true;
  } catch (error) {
    return false;
  }
};

window.showResetPassword = () => {
  const modal = document.getElementById("resetModal");
  if (!modal) return;
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  activateModalFocus(modal, {
    initialFocus: "#resetEmail",
    fallbackFocus: "#forgotPasswordBtn",
    onEscape: () => window.closeResetModal(),
  });
};

window.closeResetModal = () => {
  const modal = document.getElementById("resetModal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  deactivateModalFocus(modal);
};

window.handleResetPassword = async () => {
  const emailInput = document.getElementById("resetEmail");
  const email = emailInput.value.trim();
  if (!email) {
    showToast("Isi email dulu!", "error");
    emailInput.focus();
    return false;
  }
  const sent = await AuthManager.resetPassword(email);
  if (sent) {
    window.closeResetModal();
  } else {
    // Modal tetap terbuka supaya email bisa diperbaiki. Pesan jelasnya
    // sudah tampil lewat toast, misalnya email tidak ditemukan.
    emailInput.focus();
    emailInput.select();
  }
  return sent;
};

// ========== LOGIN TAB SWITCHING (SEDERHANA) ==========
function initLoginTabs() {
  const tabLogin = document.getElementById("tabLogin");
  const tabRegister = document.getElementById("tabRegister");
  const loginForm = document.getElementById("loginForm");
  const registerForm = document.getElementById("registerForm");

  if (!tabLogin || !tabRegister || !loginForm || !registerForm) return;

  const activateLogin = () => {
    loginForm.classList.remove("hidden");
    registerForm.classList.add("hidden");
    tabLogin.setAttribute("aria-selected", "true");
    tabRegister.setAttribute("aria-selected", "false");
  };

  const activateRegister = () => {
    registerForm.classList.remove("hidden");
    loginForm.classList.add("hidden");
    tabRegister.setAttribute("aria-selected", "true");
    tabLogin.setAttribute("aria-selected", "false");
  };

  tabLogin.addEventListener("click", activateLogin);
  tabRegister.addEventListener("click", activateRegister);
}

// ========== DOM CONTENT LOADED (GABUNG SEMUA) ==========
document.addEventListener("DOMContentLoaded", async () => {
  initToast();
  UI.init();
  Pomodoro.init();
  MusicPlayer.init();
  NotificationManager.init();
  RoutineManager.initModalListener();
  ProfileManager.init();
  SettingsManager.init();

  // Load study tracker widgets
  await StudyTracker.renderDashboardWidget();
  await StudyTracker.renderToolsChart();

  // Form handlers
  document.getElementById("taskForm")?.addEventListener("submit", (e) => TaskManager.add(e));
  document.getElementById("noteForm")?.addEventListener("submit", (e) => NoteManager.save(e));
  document.getElementById("confirmDeleteBtn")?.addEventListener("click", () => window.confirmModal.confirm());
  // Pencarian catatan: kolom header dan kolom mobile berbagi kata kunci
  // yang sama, render dan URL diperbarui sesudah jeda ketik singkat.
  let searchTimer = null;
  const handleSearchInput = (e) => {
    const searchTerm = e.target.value;
    ["globalSearch", "notesSearchMobile"].forEach((id) => {
      const input = document.getElementById(id);
      if (input && input !== e.target) input.value = searchTerm;
    });
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const notesSection = document.getElementById("notes");
      if (notesSection?.classList.contains("hidden")) UI.switchTab("notes");
      NoteManager.render(searchTerm);
      NoteManager.updateSearchInURL(searchTerm);
    }, 180);
  };
  document.getElementById("globalSearch")?.addEventListener("input", handleSearchInput);
  document.getElementById("notesSearchMobile")?.addEventListener("input", handleSearchInput);

  // Form login, daftar, dan reset adalah form sungguhan: Enter submit.
  document.getElementById("loginForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    window.handleEmailLogin();
  });
  document.getElementById("registerForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    window.handleEmailRegister();
  });
  document.getElementById("resetForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    window.handleResetPassword();
  });
  document.getElementById("fileInput")?.addEventListener("change", (e) => ChatManager.handleFileSelect(e));
  document.getElementById("removeImageBtn")?.addEventListener("click", () => ChatManager.clearAttachment());
  document.getElementById("chatForm")?.addEventListener("submit", (e) => ChatManager.sendMessage(e));

  // Login tabs
  initLoginTabs();

  // Start auth monitoring
  AuthManager.monitorState();

  // Auto-save activity log hanya saat ada sesi aktif, ke kunci per uid.
  setInterval(() => {
    if (AppState.currentUser) saveActivityLog();
  }, 60000);
});

// ========== NOTIFICATION & REMINDER SCHEDULER ==========
let reminderInterval = null;
let dailySummaryTimeout = null;
let initialCheckGeneration = null;

const stopReminderScheduler = () => {
  if (reminderInterval) clearInterval(reminderInterval);
  if (dailySummaryTimeout) clearTimeout(dailySummaryTimeout);
  reminderInterval = null;
  dailySummaryTimeout = null;
};

const startReminderScheduler = (captured) => {
  stopReminderScheduler();
  reminderInterval = setInterval(async () => {
    if (!isSessionCurrent(captured)) {
      stopReminderScheduler();
      return;
    }
    await NotificationManager.checkDeadlines();
    if (isSessionCurrent(captured)) {
      await NotificationManager.checkCustomReminders();
    }
  }, 15 * 60 * 1000);

  const scheduleDailySummary = () => {
    const now = new Date();
    const next7AM = new Date(now);
    next7AM.setHours(7, 0, 0, 0);
    if (now >= next7AM) next7AM.setDate(next7AM.getDate() + 1);
    dailySummaryTimeout = setTimeout(async () => {
      if (!isSessionCurrent(captured)) return;
      // Toggle ringkasan harian dibaca saat jam 7 tiba.
      if (getNotificationSettings().dailySummary) {
        await NotificationManager.sendDailySummary();
      }
      if (isSessionCurrent(captured)) scheduleDailySummary();
    }, next7AM - now);
  };
  scheduleDailySummary();
};

// Sesudah login: widget fokus disegarkan, scheduler jalan, dan cek
// pengingat awal hanya satu jalur sesudah data termuat. Logout di
// tengah await login membatalkan semuanya lewat penjaga generasi.
const originalRenderAuthState = UI.renderAuthState;
UI.renderAuthState = async function(user) {
  if (!user) {
    stopReminderScheduler();
    initialCheckGeneration = null;
    await originalRenderAuthState.call(this, null);
    return;
  }
  await originalRenderAuthState.call(this, user);
  const captured = captureSession();
  if (!isSessionCurrent(captured) || captured.uid !== user.uid) return;
  await StudyTracker.renderDashboardWidget({ force: true });
  if (!isSessionCurrent(captured)) return;
  await StudyTracker.renderToolsChart({ force: true });
  if (!isSessionCurrent(captured)) return;
  ProfileManager.updateUserInfo();
  startReminderScheduler(captured);
  if (initialCheckGeneration !== captured.generation) {
    initialCheckGeneration = captured.generation;
    await NotificationManager.checkDeadlines();
    if (isSessionCurrent(captured)) {
      await NotificationManager.checkCustomReminders();
    }
  }
};
