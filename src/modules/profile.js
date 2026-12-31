import { auth } from "../firebase";
import { showToast } from "../utils/toast";
import { AppState } from "./state";
import { escapeHtml } from "../utils/escape";
import { activateModalFocus, deactivateModalFocus } from "../utils/modalFocus";

export const ProfileManager = {
  // Ganti bagian init() di profile.js lo dengan ini:
// Ganti bagian init() di profile.js lo dengan ini:
init() {
  const menuBtn = document.getElementById("profileMenuBtn");
  const dropdown = document.getElementById("profileDropdown");
  const arrow = document.getElementById("dropdownArrow");
  if (!menuBtn || !dropdown) return;

  // Klik adalah satu-satunya pemicu buka dan tutup. Hover tidak membuka
  // menu, jadi tap pertama di layar sentuh tidak menutup menu yang baru
  // saja dibuka oleh hover semu dari browser.
  const setOpen = (open) => {
    dropdown.classList.toggle("hidden", !open);
    menuBtn.setAttribute("aria-expanded", String(open));
    if (arrow) arrow.style.transform = open ? "rotate(180deg)" : "rotate(0deg)";
  };
  this._setProfileDropdownOpen = setOpen;
  setOpen(false);

  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(dropdown.classList.contains("hidden"));
  });

  document.addEventListener("click", (e) => {
    if (!menuBtn.contains(e.target) && !dropdown.contains(e.target)) {
      setOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (document.getElementById("profileModal")) return;
    if (!dropdown.classList.contains("hidden")) {
      setOpen(false);
      menuBtn.focus({ preventScroll: true });
    }
  });

  this.updateUserInfo();
},

closeDropdown() {
  if (typeof this._setProfileDropdownOpen === "function") {
    this._setProfileDropdownOpen(false);
    return;
  }
  document.getElementById("profileDropdown")?.classList.add("hidden");
  document.getElementById("profileMenuBtn")?.setAttribute("aria-expanded", "false");
  const arrow = document.getElementById("dropdownArrow");
  if (arrow) arrow.style.transform = "rotate(0deg)";
},

closeProfile() {
  const modal = document.getElementById("profileModal");
  if (!modal) return;
  deactivateModalFocus(modal);
  modal.remove();
},
  
  getInitials(name) {
    if (!name) return "U";
    const parts = name.trim().split(" ");
    if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
    return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
  },
  
  updateUserInfo() {
  const user = auth.currentUser;
  const nameEl = document.getElementById("dropdownUserName");
  const emailEl = document.getElementById("dropdownUserEmail");
  const avatarEl = document.getElementById("userAvatar");
  const dropdownAvatarEl = document.getElementById("dropdownAvatar");
  
  if (user) {
    const displayName = user.displayName || user.email?.split('@')[0] || "User";
    const initials = this.getInitials(displayName);
    
    if (nameEl) nameEl.innerText = displayName;
    if (emailEl) emailEl.innerText = user.email || "";
    if (avatarEl) avatarEl.innerText = initials;
    if (dropdownAvatarEl) dropdownAvatarEl.innerText = initials;
    const sidebarAvatarEl = document.getElementById("sidebarAvatar");
    const sidebarNameEl = document.getElementById("sidebarUserName");
    const sidebarEmailEl = document.getElementById("sidebarUserEmail");
    if (sidebarAvatarEl) sidebarAvatarEl.innerText = initials;
    if (sidebarNameEl) sidebarNameEl.innerText = displayName;
    if (sidebarEmailEl) sidebarEmailEl.innerText = user.email || "";
  } else {
    this.clearUserInfo();
  }
},

clearUserInfo() {
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.innerText = text;
  };
  set("dropdownUserName", "Memuat...");
  set("dropdownUserEmail", "");
  set("userAvatar", "");
  set("dropdownAvatar", "");
  set("sidebarAvatar", "");
  set("sidebarUserName", "Memuat...");
  set("sidebarUserEmail", "");
},
  
 showProfile() {
  const user = auth.currentUser;
  if (!user) return;
  this.closeDropdown();
  // Buka berulang tidak menumpuk modal dan tidak membuat id ganda.
  if (document.getElementById("profileModal")) return;
  
  const displayName = user.displayName || user.email?.split('@')[0] || "User";
  const initials = this.getInitials(displayName);
  
  // Hitung statistik
  const totalTasksDone = AppState.tasks.filter(t => t.done).length;
  const totalNotes = AppState.notes.length;
  const streak = window.Dashboard?.getStreak() || 0;
  
  const modal = document.createElement("div");
  modal.id = "profileModal";
  modal.className = "modal-backdrop fixed inset-0 z-[100] flex items-center justify-center p-4 animate-fade-in";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "profileModalTitle");
  modal.addEventListener("click", (e) => { if (e.target === modal) this.closeProfile(); });
  modal.innerHTML = `
    <div class="modal-panel w-full max-w-md p-6">
      <!-- Header -->
      <div class="flex justify-between items-center mb-4">
        <h3 id="profileModalTitle" class="text-lg font-bold">Profil</h3>
        <button type="button" data-profile-close class="icon-btn" aria-label="Tutup profil"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      </div>
      
      <!-- Avatar & Nama -->
      <div class="flex flex-col items-center mb-4">
        <div class="avatar h-20 w-20 text-2xl" aria-hidden="true">
          ${escapeHtml(initials)}
        </div>
        <p class="font-semibold text-lg mt-3 max-w-full break-words text-center">${escapeHtml(displayName)}</p>
        <p class="max-w-full break-all text-center text-sm text-muted" title="${escapeHtml(user.email || "")}">${escapeHtml(user.email || "")}</p>
        <div class="mt-2 px-3 py-1 rounded-full text-xs ${user.emailVerified ? 'bg-accent-soft text-primary ' : 'bg-warning-soft text-warning dark:text-warning'}">
          ${user.emailVerified ? "Email terverifikasi" : "Email belum terverifikasi"}
        </div>
      </div>
      
      <!-- Stats Cards -->
      <div class="mb-4 grid grid-cols-3 divide-x divide-line rounded-xl border border-line p-3">
        <div class="text-center">
          <p class="text-2xl font-bold text-primary">${totalTasksDone}</p>
          <p class="text-xs text-muted">Tugas selesai</p>
        </div>
        <div class="text-center">
          <p class="text-2xl font-bold text-primary">${totalNotes}</p>
          <p class="text-xs text-muted">Catatan</p>
        </div>
        <div class="text-center">
          <p class="text-2xl font-bold text-primary">${streak}</p>
          <p class="text-xs text-muted">Hari beruntun</p>
        </div>
      </div>
      
      <!-- Info Akun -->
      <div class="space-y-2 border-t border-line pt-4 text-sm">
        <div class="flex justify-between">
          <span class="text-muted">Akun sejak:</span>
          <span class="font-medium">${new Date(user.metadata.creationTime).toLocaleDateString('id-ID')}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted">Terakhir login:</span>
          <span class="font-medium">${new Date(user.metadata.lastLoginTime).toLocaleDateString('id-ID')}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted">Login dengan:</span>
          <span class="font-medium">${user.providerData[0]?.providerId === 'google.com' ? 'Google' : 'Email'}</span>
        </div>
      </div>
      
      <!-- Tombol Tutup -->
      <button type="button" data-profile-close class="btn-primary mt-5 w-full">Tutup</button>
    </div>
  `;
  
  document.body.appendChild(modal);
  modal.querySelectorAll("[data-profile-close]").forEach((button) => {
    button.addEventListener("click", () => this.closeProfile());
  });
  activateModalFocus(modal, {
    initialFocus: "[data-profile-close]",
    fallbackFocus: "#profileMenuBtn",
    onEscape: () => this.closeProfile(),
  });
},
  
  showSettings() {
    this.closeDropdown();
    // switchTab menyegarkan field akun tanpa me-render ulang form,
    // jadi editan Pengaturan yang belum disimpan tidak hilang.
    window.app?.switchTab("settings");
  },
};
