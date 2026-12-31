// Modal konfirmasi hapus bersama untuk semua aksi yang menghilangkan
// data pengguna: tugas, catatan, rutinitas, tangkapan, hapus data,
// dan hapus akun. Memakai markup #confirmModal yang sudah ada di
// index.html. Di HP modal pendek ini di tengah layar, berbeda dari
// formulir dan panel yang kartu bawah, supaya terasa sebagai
// konfirmasi dan bukan formulir. Fokus awal ke tombol Batal supaya
// Enter yang tidak sengaja tidak menghapus apa pun.

import { activateModalFocus, deactivateModalFocus } from "./modalFocus";

const MAX_ITEM_NAME_LENGTH = 80;

let pendingResolve = null;
let cleanupListeners = null;
let previousBodyOverflow = null;

function truncateItemName(name) {
  const text = String(name ?? "").trim().replace(/\s+/g, " ");
  if (text.length <= MAX_ITEM_NAME_LENGTH) return text;
  return `${text.slice(0, MAX_ITEM_NAME_LENGTH - 3).trimEnd()}...`;
}

function settle(result) {
  const modal = document.getElementById("confirmModal");
  if (cleanupListeners) {
    cleanupListeners();
    cleanupListeners = null;
  }
  if (modal) {
    modal.classList.add("hidden");
    modal.classList.remove("flex");
    deactivateModalFocus(modal);
  }
  if (previousBodyOverflow !== null) {
    document.body.style.overflow = previousBodyOverflow;
    previousBodyOverflow = null;
  }
  const resolve = pendingResolve;
  pendingResolve = null;
  if (resolve) resolve(result);
}

// Menutup konfirmasi sebagai batal. Dipakai jalur Escape global di
// ui.js yang menutup modal teratas lebih dulu.
export function closeDeleteConfirmation() {
  if (pendingResolve) settle(false);
}

export function isDeleteConfirmationOpen() {
  return pendingResolve !== null;
}

// Meminta konfirmasi hapus. Mengembalikan Promise<boolean>: true
// hanya bila pengguna menekan tombol hapus. Nama item ditulis lewat
// textContent, jadi markup berbahaya tampil sebagai teks biasa.
export function askDeleteConfirmation({
  title = "Hapus ini?",
  itemName = "",
  message = "Tindakan ini tidak bisa dibatalkan.",
  confirmLabel = "Hapus",
} = {}) {
  const modal = document.getElementById("confirmModal");
  const titleEl = document.getElementById("confirmModalTitle");
  const itemEl = document.getElementById("confirmModalItem");
  const messageEl = document.getElementById("confirmModalMessage");
  const cancelBtn = document.getElementById("confirmCancelBtn");
  const confirmBtn = document.getElementById("confirmDeleteBtn");
  // Tanpa modal tidak ada konfirmasi, jadi jangan hapus apa pun.
  if (!modal || !titleEl || !messageEl || !cancelBtn || !confirmBtn) {
    return Promise.resolve(false);
  }
  // Konfirmasi sebelumnya yang masih terbuka dianggap batal.
  if (pendingResolve) settle(false);

  titleEl.textContent = title;
  messageEl.textContent = message;
  confirmBtn.textContent = confirmLabel;
  const shownName = truncateItemName(itemName);
  if (itemEl) {
    itemEl.textContent = shownName;
    itemEl.classList.toggle("hidden", !shownName);
    if (shownName) itemEl.title = String(itemName ?? "").trim();
    else itemEl.removeAttribute("title");
  }

  return new Promise((resolve) => {
    pendingResolve = resolve;

    const onCancel = () => settle(false);
    const onConfirm = () => settle(true);
    const onBackdropClick = (event) => {
      if (event.target === modal) settle(false);
    };
    cancelBtn.addEventListener("click", onCancel);
    confirmBtn.addEventListener("click", onConfirm);
    modal.addEventListener("click", onBackdropClick);
    cleanupListeners = () => {
      cancelBtn.removeEventListener("click", onCancel);
      confirmBtn.removeEventListener("click", onConfirm);
      modal.removeEventListener("click", onBackdropClick);
    };

    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    activateModalFocus(modal, {
      initialFocus: "#confirmCancelBtn",
      fallbackFocus: "#content-area",
      onEscape: () => settle(false),
    });
  });
}
