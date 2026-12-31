import { db } from "../firebase";
import { collection, addDoc, getDocs, deleteDoc, doc, query, where } from "firebase/firestore";
import { AppState, captureSession, isSessionCurrent } from "./state";
import { showToast } from "../utils/toast";
import { escapeHtml } from "../utils/escape";
import { activateModalFocus, deactivateModalFocus, isAnyModalOpen } from "../utils/modalFocus";
import { TaskManager } from "./tasks";
import { NoteManager } from "./notes";
import { askDeleteConfirmation } from "../utils/confirmDelete";

const CAPTURES_COLLECTION = collection(db, "captures");
export const CAPTURE_MAX_LENGTH = 1000;

// Pola optimistis yang sama dengan tugas dan catatan: perubahan tampil
// saat itu juga, tulisan Firestore jalan di belakang, gagal berarti
// keadaan dikembalikan dan toast error menjelaskan.
const pendingAdds = new Map();
const pendingDeletes = new Map();
const idAliases = new Map();
let tempIdCounter = 0;
let listenersBound = false;
let focusCaptureHeading = false;

function makeTempId() {
  tempIdCounter += 1;
  return `tangkapan-sementara-${Date.now()}-${tempIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function resolveCaptureId(id) {
  return idAliases.get(id) || id;
}

function findCapture(id) {
  const resolved = resolveCaptureId(id);
  return AppState.captures.find((item) => item.id === resolved || item.id === id);
}

async function waitForRealId(id) {
  const resolved = resolveCaptureId(id);
  if (resolved !== id) return resolved;
  const entry = pendingAdds.get(id);
  if (!entry) return id;
  const realId = await entry.promise;
  return realId || null;
}

function sortCaptures() {
  AppState.captures.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function mergeFetchedCaptures(fetched) {
  const result = [];
  const seen = new Set();
  for (const item of fetched) {
    if (seen.has(item.id) || pendingDeletes.has(item.id)) continue;
    const pendingAdd = [...pendingAdds.values()].find((entry) =>
      entry.realId === item.id ||
      (item.createdAt != null && item.createdAt === entry.capture.createdAt &&
        item.text === entry.capture.text && item.userId === entry.capture.userId));
    if (pendingAdd) {
      const local = findCapture(pendingAdd.tempId) || findCapture(item.id);
      if (local && !seen.has(local.id)) {
        result.push(local);
        seen.add(local.id);
        seen.add(item.id);
      }
      continue;
    }
    result.push(item);
    seen.add(item.id);
  }
  for (const local of AppState.captures) {
    if (seen.has(local.id) || pendingDeletes.has(local.id)) continue;
    if (pendingAdds.has(local.id)) {
      result.push(local);
      seen.add(local.id);
    }
  }
  AppState.captures = result;
  sortCaptures();
}

export function formatCaptureTime(createdAt, now = Date.now()) {
  const time = Number(createdAt);
  if (!Number.isFinite(time) || time <= 0) return "Waktu tidak tercatat";
  const diff = now - time;
  if (diff < 60_000) return "Baru saja";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} menit lalu`;
  const date = new Date(time);
  const today = new Date(now);
  const sameDay = date.toDateString() === today.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const clock = date.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }).replace(":", ".");
  if (sameDay) return `Hari ini ${clock}`;
  if (date.toDateString() === yesterday.toDateString()) return `Kemarin ${clock}`;
  return `${date.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })} ${clock}`;
}

export function clearCaptureSessionState() {
  for (const entry of pendingAdds.values()) entry.resolve?.(null);
  pendingAdds.clear();
  pendingDeletes.clear();
  idAliases.clear();
  CaptureManager.closePanel({ restoreFocus: false });
  const text = document.getElementById("captureText");
  if (text) text.value = "";
  CaptureManager.updateCharCount();
}

export const CaptureManager = {
  init() {
    if (listenersBound || typeof document === "undefined") return;
    listenersBound = true;

    document.querySelectorAll("[data-open-capture]").forEach((button) => {
      button.addEventListener("click", () => this.openPanel());
    });
    document.getElementById("captureCloseBtn")?.addEventListener("click", () => this.closePanel());
    document.getElementById("captureCancelBtn")?.addEventListener("click", () => this.closePanel());
    document.getElementById("captureForm")?.addEventListener("submit", (event) => {
      event.preventDefault();
      this.submit();
    });
    const modal = document.getElementById("captureModal");
    modal?.addEventListener("click", (event) => {
      if (event.target === modal) this.closePanel();
    });
    const textarea = document.getElementById("captureText");
    textarea?.addEventListener("input", () => this.updateCharCount());
    textarea?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        this.submit();
      }
    });
    document.querySelectorAll('input[name="captureDestination"]').forEach((radio) => {
      radio.addEventListener("change", () => this.updateDestinationHint());
    });
    document.getElementById("captureList")?.addEventListener("click", (event) => {
      const button = event.target.closest?.("[data-capture-action]");
      if (!button) return;
      const { captureAction, captureId } = button.dataset;
      if (captureAction === "task") this.convert(captureId, "task");
      else if (captureAction === "note") this.convert(captureId, "note");
      else if (captureAction === "delete") this.confirmRemove(captureId);
    });

    // Ctrl atau Cmd plus K membuka panel dari mana pun. Tombol garis
    // miring tetap milik pencarian catatan.
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey &&
          String(event.key).toLowerCase() === "k") {
        if (isAnyModalOpen()) return;
        const dashboard = document.getElementById("mainDashboard");
        if (!dashboard || dashboard.classList.contains("hidden")) return;
        event.preventDefault();
        this.openPanel();
      }
    });
    this.updateCharCount();
    this.updateDestinationHint();
    this.render();
  },

  async load() {
    const captured = captureSession();
    if (!captured.uid) return;
    try {
      const q = query(CAPTURES_COLLECTION, where("userId", "==", captured.uid));
      const snapshot = await getDocs(q);
      if (!isSessionCurrent(captured)) return;
      mergeFetchedCaptures(snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })));
      this.render();
    } catch (error) {
      if (!isSessionCurrent(captured)) return;
      console.error("Failed to load captures:", error);
      showToast("Gagal memuat kotak masuk tangkapan. Periksa aturan Firestore untuk koleksi captures.", "error");
    }
  },

  openPanel() {
    if (!AppState.currentUser) {
      showToast("Login dulu!", "error");
      return;
    }
    const modal = document.getElementById("captureModal");
    if (!modal) return;
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    document.body.classList.add("capture-open");
    this.render();
    this.updateCharCount();
    this.updateDestinationHint();
    activateModalFocus(modal, {
      initialFocus: "#captureText",
      fallbackFocus: "#captureDashboardBtn",
      onEscape: () => this.closePanel(),
    });
  },

  closePanel({ restoreFocus = true } = {}) {
    const modal = document.getElementById("captureModal");
    if (!modal || modal.classList.contains("hidden")) return;
    modal.classList.add("hidden");
    modal.classList.remove("flex");
    document.body.classList.remove("capture-open");
    deactivateModalFocus(modal, { restoreFocus });
  },

  updateCharCount() {
    const textarea = document.getElementById("captureText");
    const counter = document.getElementById("captureCharCount");
    if (counter) counter.textContent = `${textarea?.value.length || 0} dari ${CAPTURE_MAX_LENGTH} karakter`;
  },

  selectedDestination() {
    return document.querySelector('input[name="captureDestination"]:checked')?.value || "inbox";
  },

  updateDestinationHint() {
    const hint = document.getElementById("captureDestinationHint");
    if (!hint) return;
    const destination = this.selectedDestination();
    hint.textContent = destination === "task"
      ? "Langsung jadi tugas dengan deadline hari ini."
      : destination === "note"
        ? "Langsung jadi catatan dengan tag Tangkapan."
        : "Masuk kotak masuk, dirapikan nanti dari menu Tangkap cepat.";
  },

  validateText(raw) {
    const text = String(raw || "").trim();
    if (!text) return { error: "Tulis dulu tangkapannya." };
    if (text.length > CAPTURE_MAX_LENGTH) {
      return { error: `Tangkapan terlalu panjang, maksimal ${CAPTURE_MAX_LENGTH} karakter.` };
    }
    return { text };
  },

  submit() {
    const textarea = document.getElementById("captureText");
    const { text, error } = this.validateText(textarea?.value);
    if (error) {
      showToast(error, "error");
      textarea?.focus({ preventScroll: true });
      return Promise.resolve(false);
    }
    if (!AppState.currentUser) {
      showToast("Login dulu!", "error");
      return Promise.resolve(false);
    }
    const destination = this.selectedDestination();
    if (textarea) textarea.value = "";
    this.updateCharCount();

    if (destination === "task") {
      this.closePanel();
      return TaskManager.addFromCapture(text);
    }
    if (destination === "note") {
      this.closePanel();
      return NoteManager.addFromCapture(text);
    }
    // Tujuan kotak masuk: panel ditutup, tangkapan menunggu di
    // halaman Tangkap cepat untuk dirapikan nanti.
    this.closePanel();
    return this.addToInbox(text);
  },

  addToInbox(text) {
    const user = AppState.currentUser;
    if (!user) return Promise.resolve(false);
    const captured = captureSession();
    const tempId = makeTempId();
    const capture = { id: tempId, text, userId: user.uid, createdAt: Date.now() };
    let resolveEntry;
    const entry = {
      tempId,
      realId: null,
      capture,
      resolve: null,
      promise: new Promise((resolve) => { resolveEntry = resolve; }),
    };
    entry.resolve = resolveEntry;
    pendingAdds.set(tempId, entry);
    AppState.captures.unshift(capture);
    sortCaptures();
    this.render();
    showToast("Masuk kotak masuk. Rapikan dari menu Tangkap cepat kapan saja.", "success");

    return (async () => {
      try {
        const ref = await addDoc(CAPTURES_COLLECTION, {
          text: capture.text,
          userId: user.uid,
          createdAt: capture.createdAt,
        });
        if (!ref?.id) throw new Error("addDoc tidak mengembalikan ID tangkapan.");
        entry.realId = ref.id;
        idAliases.set(tempId, ref.id);
        if (pendingDeletes.has(tempId)) {
          pendingDeletes.set(ref.id, pendingDeletes.get(tempId));
          pendingDeletes.delete(tempId);
        }
        const duplicateIndex = AppState.captures.findIndex((item) => item.id === ref.id && item !== capture);
        if (duplicateIndex !== -1) AppState.captures.splice(duplicateIndex, 1);
        capture.id = ref.id;
        pendingAdds.delete(tempId);
        resolveEntry(ref.id);
        if (isSessionCurrent(captured)) this.render();
        return true;
      } catch (error) {
        pendingAdds.delete(tempId);
        resolveEntry(null);
        if (!isSessionCurrent(captured)) return false;
        console.error("Failed to save capture:", error);
        const wasRemoved = pendingDeletes.has(tempId);
        AppState.captures = AppState.captures.filter((item) => item !== capture);
        pendingDeletes.delete(tempId);
        this.render();
        if (!wasRemoved) {
          showToast("Gagal menyimpan tangkapan. Teksnya dikembalikan ke panel.", "error");
          const textarea = document.getElementById("captureText");
          if (textarea && !textarea.value) textarea.value = text;
          this.openPanel();
        }
        return false;
      }
    })();
  },

  async deleteCaptureDoc(id, captured) {
    const realId = await waitForRealId(id);
    if (!realId) return true;
    await deleteDoc(doc(db, "captures", realId));
    return isSessionCurrent(captured);
  },

  async confirmRemove(id) {
    const capture = findCapture(id);
    if (!capture) return false;
    const ok = await askDeleteConfirmation({
      title: "Hapus tangkapan ini?",
      itemName: capture.text,
    });
    if (!ok) return false;
    return this.remove(capture.id);
  },

  remove(id) {
    const capture = findCapture(id);
    if (!capture || pendingDeletes.has(capture.id)) return Promise.resolve(false);
    const captured = captureSession();
    const index = AppState.captures.indexOf(capture);
    pendingDeletes.set(capture.id, { capture, index });
    AppState.captures.splice(index, 1);
    focusCaptureHeading = true;
    this.render();
    showToast("Tangkapan dihapus.", "success");

    return this.deleteCaptureDoc(capture.id, captured).then(() => {
      pendingDeletes.delete(resolveCaptureId(capture.id));
      return true;
    }).catch((error) => {
      if (!isSessionCurrent(captured)) return false;
      console.error("Failed to delete capture:", error);
      pendingDeletes.delete(capture.id);
      pendingDeletes.delete(resolveCaptureId(capture.id));
      if (!AppState.captures.some((item) => item === capture)) {
        AppState.captures.splice(Math.min(index, AppState.captures.length), 0, capture);
        sortCaptures();
      }
      this.render();
      showToast("Gagal menghapus tangkapan, item dikembalikan ke kotak masuk.", "error");
      return false;
    });
  },

  convert(id, kind) {
    const capture = findCapture(id);
    if (!capture || pendingDeletes.has(capture.id)) return Promise.resolve(false);
    const captured = captureSession();
    const index = AppState.captures.indexOf(capture);
    pendingDeletes.set(capture.id, { capture, index });
    AppState.captures.splice(index, 1);
    focusCaptureHeading = true;
    this.render();

    const restore = (message) => {
      if (!isSessionCurrent(captured)) return false;
      pendingDeletes.delete(capture.id);
      pendingDeletes.delete(resolveCaptureId(capture.id));
      if (!AppState.captures.some((item) => item === capture)) {
        AppState.captures.splice(Math.min(index, AppState.captures.length), 0, capture);
        sortCaptures();
      }
      this.render();
      if (message) showToast(message, "error");
      return false;
    };

    return (async () => {
      const created = kind === "task"
        ? await TaskManager.addFromCapture(capture.text)
        : await NoteManager.addFromCapture(capture.text);
      if (!created) {
        return restore("Gagal merapikan tangkapan, item dikembalikan ke kotak masuk.");
      }
      try {
        await this.deleteCaptureDoc(capture.id, captured);
        pendingDeletes.delete(resolveCaptureId(capture.id));
        if (isSessionCurrent(captured)) this.render();
        return true;
      } catch (error) {
        console.error("Failed to delete converted capture:", error);
        return restore(kind === "task"
          ? "Tugas sudah dibuat, tetapi tangkapan gagal dihapus dari kotak masuk."
          : "Catatan sudah dibuat, tetapi tangkapan gagal dihapus dari kotak masuk.");
      }
    })();
  },

  render() {
    sortCaptures();
    const count = AppState.captures.length;
    for (const badgeId of ["captureDashboardCount", "captureNavCount"]) {
      const badge = document.getElementById(badgeId);
      if (!badge) continue;
      badge.textContent = count > 99 ? "99+" : String(count);
      badge.classList.toggle("hidden", count === 0);
    }
    const dashboardButton = document.getElementById("captureDashboardBtn");
    if (dashboardButton) {
      dashboardButton.setAttribute("aria-label", count
        ? `Tangkap cepat, ${count} belum dirapikan, pintasan Ctrl K`
        : "Tangkap cepat, pintasan Ctrl K");
    }
    const summary = document.getElementById("captureSummary");
    if (summary) {
      summary.textContent = count
        ? `${count} tangkapan belum dirapikan.`
        : "Tidak ada tangkapan yang menunggu.";
    }
    const list = document.getElementById("captureList");
    if (!list) return;
    const focusHeading = () => {
      if (!focusCaptureHeading) return;
      focusCaptureHeading = false;
      if (typeof document === "undefined" || document.activeElement !== document.body ||
          document.getElementById("capture")?.classList.contains("hidden")) return;
      const heading = document.querySelector("#capture h2");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus({ preventScroll: true });
    };
    if (!count) {
      list.innerHTML = `
        <div class="rounded-[11px] border border-dashed border-line-strong p-5 text-center">
          <p class="font-bold">Kotak masuk kosong</p>
          <p class="mx-auto mt-1 max-w-md text-sm text-muted">Tangkapan yang belum sempat dirapikan akan menunggu di sini.</p>
        </div>`;
      focusHeading();
      return;
    }
    list.innerHTML = AppState.captures.map((capture) => `
      <article class="capture-inbox-item">
        <p class="whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed">${escapeHtml(capture.text)}</p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <p class="mr-auto text-xs font-medium text-muted">${escapeHtml(formatCaptureTime(capture.createdAt))}</p>
          <button type="button" class="btn-secondary !min-h-[44px] px-3 text-sm" data-capture-action="task" data-capture-id="${escapeHtml(capture.id)}">
            <i class="fa-solid fa-list-check" aria-hidden="true"></i> Jadikan tugas
          </button>
          <button type="button" class="btn-secondary !min-h-[44px] px-3 text-sm" data-capture-action="note" data-capture-id="${escapeHtml(capture.id)}">
            <i class="fa-solid fa-book" aria-hidden="true"></i> Jadikan catatan
          </button>
          <button type="button" class="icon-btn danger" data-capture-action="delete" data-capture-id="${escapeHtml(capture.id)}" aria-label="Hapus tangkapan">
            <i class="fa-solid fa-trash-can" aria-hidden="true"></i>
          </button>
        </div>
      </article>`).join("");
    // Sesudah item dirapikan atau dihapus, tombol aksinya ikut
    // hilang dari DOM. Fokus dikembalikan ke judul halaman supaya
    // keyboard tidak melompat keluar tanpa konteks.
    focusHeading();
  },
};
