import { db } from "../firebase";
import { collection, addDoc, getDocs, updateDoc, deleteDoc, doc, query, where } from "firebase/firestore";
import { AppState, captureSession, isSessionCurrent, saveActivityLog } from "./state";
import { showToast } from "../utils/toast";
import { todayKey } from "../utils/dateLocal";
import { Dashboard } from "./dashboard";
import { activateModalFocus, deactivateModalFocus } from "../utils/modalFocus";
import { askDeleteConfirmation } from "../utils/confirmDelete";

const NOTES_COLLECTION = collection(db, "notes");

// Antrean sinkron per catatan, pola yang sama dengan tugas: perubahan
// diterapkan optimistis saat itu juga, tulisan Firestore antre berurutan,
// dan rollback selalu ke keadaan terakhir yang terkonfirmasi server.
const pendingEdits = new Map();
const pendingDeletes = new Map();
const pendingAdds = new Map();
const idAliases = new Map();
const addedAtById = new Map();
let tempIdCounter = 0;
let activeSearchQuery = "";
let saveInFlight = false;

function makeTempId() {
  tempIdCounter += 1;
  return `catatan-sementara-${Date.now()}-${tempIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function resolveNoteId(id) {
  return idAliases.get(id) || id;
}

function findNote(id) {
  const resolved = resolveNoteId(id);
  return AppState.notes.find(n => n.id === resolved || n.id === id);
}

async function waitForRealId(id) {
  const resolved = resolveNoteId(id);
  if (resolved !== id) return resolved;
  const entry = pendingAdds.get(id);
  if (!entry) return id;
  const realId = await entry.promise;
  return realId || null;
}

function addFailedError() {
  const error = new Error("Tambah catatan gagal, operasi antre dibatalkan.");
  error.addFailed = true;
  return error;
}

function pickNoteFields(source) {
  return {
    title: source.title ?? "",
    tag: source.tag || "Umum",
    content: source.content ?? "",
    date: source.date ?? "",
    timestamp: source.timestamp ?? null
  };
}

function findPendingAddForFetched(fetched) {
  for (const entry of pendingAdds.values()) {
    if (entry.realId && entry.realId === fetched.id) return entry;
    const local = entry.note;
    if (
      fetched.timestamp != null &&
      fetched.timestamp === local.timestamp &&
      fetched.title === local.title &&
      fetched.userId === local.userId
    ) {
      return entry;
    }
  }
  return null;
}

function mergeFetchedNotes(fetchedNotes, fetchStartedAt = 0) {
  const result = [];
  const seen = new Set();

  for (const fetched of fetchedNotes) {
    if (seen.has(fetched.id)) continue;
    if (pendingDeletes.has(fetched.id)) continue;

    const pendingAdd = findPendingAddForFetched(fetched);
    if (pendingAdd) {
      if (pendingDeletes.has(pendingAdd.tempId) || pendingDeletes.has(fetched.id)) continue;
      const local = AppState.notes.find(n => n.id === pendingAdd.tempId || n.id === fetched.id);
      if (local && !seen.has(local.id)) {
        result.push(local);
        seen.add(local.id);
        seen.add(fetched.id);
      }
      continue;
    }

    const local = AppState.notes.find(n => n.id === fetched.id);
    const merged = { ...fetched };
    if (local && pendingEdits.has(fetched.id)) {
      Object.assign(merged, pickNoteFields(local));
    }
    result.push(merged);
    seen.add(fetched.id);
  }

  for (const local of AppState.notes) {
    if (seen.has(local.id)) continue;
    if (pendingDeletes.has(local.id)) continue;
    const stillSyncing = pendingAdds.has(local.id);
    const addedDuringFetch = (addedAtById.get(local.id) || 0) > fetchStartedAt;
    if (stillSyncing || addedDuringFetch) {
      result.push(local);
      seen.add(local.id);
    }
  }

  return result;
}

function movePendingKey(map, fromId, toId) {
  if (fromId === toId || !map.has(fromId)) return;
  map.set(toId, map.get(fromId));
  map.delete(fromId);
}

export function clearNoteSessionState() {
  for (const entry of pendingAdds.values()) entry.resolve?.(null);
  pendingEdits.clear();
  pendingDeletes.clear();
  pendingAdds.clear();
  idAliases.clear();
  addedAtById.clear();
  activeSearchQuery = "";
  saveInFlight = false;
}

export const NoteManager = {

  // Sinkron dari URL, termasuk saat Back dan Forward: tanpa parameter
  // pencarian berarti kata kunci kosong, bukan kata kunci lama.
  getSearchFromURL() {
    const params = new URLSearchParams(window.location.search);
    const search = params.get('search') || "";
    ["globalSearch", "notesSearchMobile"].forEach((id) => {
      const input = document.getElementById(id);
      if (input) input.value = search;
    });
    this.render(search);
  },

  updateSearchInURL(searchTerm) {
    const term = String(searchTerm || "").slice(0, 200);
    const query = term ? `?search=${encodeURIComponent(term)}` : "";
    // replaceState: mengetik tidak menumpuk entri riwayat per ketikan.
    // Alamat selalu bentuk bersih /notes, tanpa parameter menu lain.
    window.history.replaceState(null, "", `/notes${query}`);
  },

  async load() {
    const captured = captureSession();
    if (!captured.uid) return;
    const fetchStartedAt = Date.now();

    try {
      const q = query(NOTES_COLLECTION, where("userId", "==", captured.uid));
      const querySnapshot = await getDocs(q);
      if (!isSessionCurrent(captured)) return;
      AppState.notes = mergeFetchedNotes(
        querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })),
        fetchStartedAt
      );
      this.render();
      Dashboard.update();
    } catch (error) {
      if (!isSessionCurrent(captured)) return;
      console.error("Failed to load notes:", error);
      showToast("Gagal memuat catatan", "error");
    }
  },

  openModal(id = null) {
    const modal = document.getElementById("noteModal");
    const form = document.getElementById("noteForm");
    if (!modal) return;

    const modalTitle = document.getElementById("noteModalTitle");
    const note = id ? findNote(id) : null;

    if (note) {
      document.getElementById("noteId").value = note.id;
      document.getElementById("noteTitle").value = note.title ?? "";
      document.getElementById("noteTag").value = note.tag || "";
      document.getElementById("noteContent").value = note.content ?? "";
      if (modalTitle) modalTitle.textContent = "Edit catatan";
    } else {
      if (form) form.reset();
      document.getElementById("noteId").value = "";
      if (modalTitle) modalTitle.textContent = "Buat catatan";
    }

    modal.classList.remove("hidden");
    modal.classList.add("flex");
    activateModalFocus(modal, {
      initialFocus: "#noteTitle",
      fallbackFocus: "#addNoteBtn",
      onEscape: () => this.closeModal(),
    });
  },

  closeModal() {
    const modal = document.getElementById("noteModal");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
      deactivateModalFocus(modal);
    }
    const form = document.getElementById("noteForm");
    if (form) form.reset();
    const noteId = document.getElementById("noteId");
    if (noteId) noteId.value = "";
    const modalTitle = document.getElementById("noteModalTitle");
    if (modalTitle) modalTitle.textContent = "Buat catatan";
  },

  // Simpan optimistis lokal tanpa load(). Modal tetap hanya tutup saat
  // sukses seperti sebelumnya, jadi isian utuh bila gagal. Penjaga
  // double-submit menahan submit kedua selama sinkron berjalan.
  save(e) {
    e?.preventDefault?.();
    if (saveInFlight) return Promise.resolve(false);

    const user = AppState.currentUser;
    if (!user) {
      showToast("Login dulu!", "error");
      return Promise.resolve(false);
    }

    const id = document.getElementById("noteId")?.value || "";
    const noteData = {
      title: document.getElementById("noteTitle")?.value.trim() || "",
      tag: document.getElementById("noteTag")?.value.trim() || "Umum",
      content: document.getElementById("noteContent")?.value.trim() || "",
      userId: user.uid,
      date: new Date().toLocaleDateString("id-ID"),
      timestamp: Date.now()
    };

    if (!noteData.title) {
      showToast("Judul tidak boleh kosong!", "error");
      return Promise.resolve(false);
    }

    saveInFlight = true;
    const sync = (id && findNote(id))
      ? this.updateNote(id, noteData)
      : this.addNote(noteData);
    return sync.finally(() => {
      saveInFlight = false;
    });
  },

  // Jalur Tangkap cepat: judul dari baris pertama teks, isi utuh,
  // tag Tangkapan. Memakai jalur tambah optimistis yang sama persis.
  addFromCapture(text) {
    const user = AppState.currentUser;
    if (!user) {
      showToast("Login dulu!", "error");
      return Promise.resolve(false);
    }
    const content = String(text || "").trim();
    if (!content) return Promise.resolve(false);
    const firstLine = content.split("\n")[0].trim();
    const title = firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine;
    return this.addNote({
      title,
      tag: "Tangkapan",
      content,
      userId: user.uid,
      date: new Date().toLocaleDateString("id-ID"),
      timestamp: Date.now()
    }, { fromCapture: true });
  },

  addNote(noteData, options = {}) {
    const captured = captureSession();
    const tempId = makeTempId();
    const note = { id: tempId, ...noteData };

    let resolveEntry;
    const entry = {
      tempId,
      realId: null,
      note,
      failed: false,
      activityDate: todayKey(),
      resolve: null,
      promise: new Promise(resolve => { resolveEntry = resolve; })
    };
    entry.resolve = resolveEntry;
    pendingAdds.set(tempId, entry);
    addedAtById.set(tempId, Date.now());

    // Terapkan sekarang, jangan tunggu jaringan. Statistik Dashboard dan
    // catatan aktivitas ikut, dan ditarik lagi bila addDoc gagal.
    AppState.notes.push(note);
    AppState.activityLog[entry.activityDate] = (AppState.activityLog[entry.activityDate] || 0) + 1;
    saveActivityLog();
    this.render();
    Dashboard.update();
    if (options.fromCapture) {
      showToast("Catatan dibuat dari tangkapan.", "success");
    }

    const sync = (async () => {
      try {
        const ref = await addDoc(NOTES_COLLECTION, { ...noteData });
        const realId = ref?.id;
        if (!realId) throw new Error("addDoc tidak mengembalikan ID catatan.");
        entry.realId = realId;
        idAliases.set(tempId, realId);
        addedAtById.set(realId, addedAtById.get(tempId) || Date.now());
        addedAtById.delete(tempId);
        movePendingKey(pendingEdits, tempId, realId);
        movePendingKey(pendingDeletes, tempId, realId);

        const duplicateIndex = AppState.notes.findIndex(n => n.id === realId && n !== note);
        if (duplicateIndex !== -1) {
          const duplicate = AppState.notes[duplicateIndex];
          Object.assign(note, { ...duplicate, ...note, id: realId });
          AppState.notes.splice(duplicateIndex, 1);
        } else {
          note.id = realId;
        }
        pendingAdds.delete(tempId);
        resolveEntry(realId);
        if (!isSessionCurrent(captured)) return true;
        this.render();
        Dashboard.update();
        if (!options.fromCapture) {
          showToast("Catatan berhasil ditambahkan!");
          this.closeModal();
        }
        return true;
      } catch (error) {
        entry.failed = true;
        if (!isSessionCurrent(captured)) {
          pendingAdds.delete(tempId);
          resolveEntry(null);
          return false;
        }
        console.error("Failed to save note:", error);
        pendingAdds.delete(tempId);
        addedAtById.delete(tempId);

        const wasDeleted = pendingDeletes.has(tempId);
        const index = AppState.notes.findIndex(n => n.id === tempId);
        if (index !== -1) AppState.notes.splice(index, 1);
        if ((AppState.activityLog[entry.activityDate] || 0) > 0) {
          AppState.activityLog[entry.activityDate] -= 1;
          if (AppState.activityLog[entry.activityDate] === 0) {
            delete AppState.activityLog[entry.activityDate];
          }
          saveActivityLog();
        }

        resolveEntry(null);
        this.render();
        Dashboard.update();
        if (!wasDeleted) {
          showToast(options.fromCapture
            ? "Gagal membuat catatan dari tangkapan."
            : "Gagal menyimpan catatan, catatan ditarik dari daftar.", "error");
        }
        return false;
      }
    })();

    return sync;
  },

  updateNote(id, noteData) {
    const note = findNote(id);
    if (!note) return this.addNote(noteData);

    const currentId = note.id;
    let entry = pendingEdits.get(currentId) || pendingEdits.get(id);
    if (!entry) {
      entry = {
        latestSeq: 0,
        active: 0,
        serverFields: pickNoteFields(note),
        chain: Promise.resolve()
      };
      pendingEdits.set(currentId, entry);
    }
    const seq = ++entry.latestSeq;
    entry.active += 1;
    const captured = captureSession();

    Object.assign(note, pickNoteFields(noteData));
    this.render();
    Dashboard.update();

    const sync = entry.chain
      .then(async () => {
        const realId = await waitForRealId(currentId);
        if (!realId) throw addFailedError();
        await updateDoc(doc(db, "notes", realId), { ...noteData });
        entry.serverFields = pickNoteFields(noteData);
        return true;
      })
      .catch((error) => {
        if (error?.addFailed || pendingDeletes.has(resolveNoteId(currentId))) {
          return false;
        }
        if (!isSessionCurrent(captured)) return false;
        console.error("Failed to save note:", error);
        if (seq === entry.latestSeq) {
          const current = findNote(currentId);
          if (current) Object.assign(current, entry.serverFields);
          this.render();
          Dashboard.update();
          showToast("Gagal menyimpan catatan, perubahan dikembalikan seperti semula.", "error");
        }
        return false;
      })
      .then((ok) => {
        if (ok && isSessionCurrent(captured)) {
          showToast("Catatan diupdate!");
          this.closeModal();
        }
        return ok;
      })
      .finally(() => {
        entry.active -= 1;
        if (entry.active === 0) {
          for (const [key, value] of pendingEdits) {
            if (value === entry) pendingEdits.delete(key);
          }
        }
      });

    entry.chain = sync;
    return sync;
  },

  async confirmDelete(id) {
    const note = findNote(id);
    if (!note) return false;
    const ok = await askDeleteConfirmation({
      title: "Hapus catatan ini?",
      itemName: note.title,
    });
    if (!ok) return false;
    return this.delete(note.id);
  },

  delete(id) {
    const note = findNote(id);
    if (!note) return Promise.resolve(false);
    const currentId = note.id;
    if (pendingDeletes.has(currentId)) return Promise.resolve(false);
    const index = AppState.notes.findIndex(n => n.id === currentId);

    const captured = captureSession();
    const editEntry = pendingEdits.get(currentId) || null;
    const entry = { note, index, editEntry };
    pendingDeletes.set(currentId, entry);

    AppState.notes.splice(index, 1);
    this.render();
    Dashboard.update();
    showToast("Catatan dihapus!", "success");

    const sync = (async () => {
      if (editEntry) await editEntry.chain;
      const realId = await waitForRealId(currentId);
      if (!realId) return true;
      await deleteDoc(doc(db, "notes", realId));
      return true;
    })().catch((error) => {
      if (!isSessionCurrent(captured)) return false;
      console.error("Failed to delete note:", error);
      pendingDeletes.delete(resolveNoteId(currentId));
      pendingDeletes.delete(currentId);
      if (editEntry) Object.assign(note, editEntry.serverFields);
      if (!AppState.notes.some(n => n.id === note.id)) {
        AppState.notes.splice(Math.min(entry.index, AppState.notes.length), 0, note);
      }
      this.render();
      Dashboard.update();
      showToast("Gagal menghapus catatan, catatan dikembalikan ke daftar.", "error");
      return false;
    });

    return sync;
  },

  export(id) {
    const note = findNote(id);
    if (!note) return;

    const title = String(note.title ?? "");
    const content = `${title}
----------------------------------------
Tag: ${note.tag ?? ""}
Tanggal: ${note.date ?? ""}
----------------------------------------

${note.content ?? ""}

----------------------------------------
Diekspor dari Co-Dash
    `;

    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/\s+/g, "_")}_${todayKey()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`"${title}" berhasil diekspor.`, "success");
  },

  async share(id) {
    const note = findNote(id);
    if (!note) return;

    const title = String(note.title ?? "");
    const body = String(note.content ?? "");

    if (navigator.share) {
      try {
        await navigator.share({
          title,
          text: `${title}\nTag: ${note.tag ?? ""}\n\n${body.substring(0, 500)}...`
        });
        showToast("Berhasil dibagikan!", "success");
      } catch (error) {
        if (error.name !== "AbortError") showToast("Gagal membagikan!", "error");
      }
    } else {
      try {
        await navigator.clipboard.writeText(`${title}\n\n${body}`);
        showToast("Catatan disalin ke clipboard.", "success");
      } catch (error) {
        console.error("Failed to copy note:", error);
        showToast("Gagal menyalin catatan ke clipboard.", "error");
      }
    }
  },

  render(searchQuery) {
    const grid = document.getElementById("notesGrid");
    if (!grid) return;

    // Render selalu menghormati pencarian aktif: kata kunci yang masih
    // ada di kotak cari menang, supaya mutasi tidak menampilkan semua
    // catatan padahal kotak cari masih berisi kata kunci.
    if (typeof searchQuery === "string") activeSearchQuery = searchQuery;
    const searchInputs = ["globalSearch", "notesSearchMobile"]
      .map((id) => document.getElementById(id))
      .filter((el) => el && typeof el.value === "string");
    const queryText = typeof searchQuery === "string"
      ? searchQuery
      : (searchInputs.find((el) => el.value)?.value ?? activeSearchQuery);
    activeSearchQuery = queryText;

    const query = queryText.toLowerCase();
    const filteredNotes = AppState.notes.filter(n =>
      String(n.title ?? "").toLowerCase().includes(query) ||
      String(n.tag ?? "").toLowerCase().includes(query) ||
      String(n.content ?? "").toLowerCase().includes(query)
    );

    if (filteredNotes.length === 0) {
      grid.innerHTML = `<div class="empty-state md:col-span-2 lg:col-span-3">Belum ada catatan yang cocok. Buat catatan pertama lewat tombol Buat catatan, atau ubah kata pencarianmu.</div>`;
      return;
    }

    grid.innerHTML = filteredNotes.map(note => {
      const safeId = escapeHtml(note.id);
      const safeTitle = escapeHtml(note.title);
      const safeTag = escapeHtml(note.tag || "Umum");
      return `
      <article class="note-card flex min-w-0 flex-col p-5">
        <div class="mb-2 flex flex-wrap items-start justify-between gap-2">
          <span class="chip chip-accent min-w-0 max-w-full truncate sm:max-w-[240px]" title="${safeTag}">${safeTag}</span>
          <div class="flex shrink-0 gap-1 sm:gap-2">
            <button type="button" data-note-action="share" data-note-id="${safeId}" class="icon-btn" title="Bagikan" aria-label="Bagikan catatan ${safeTitle}"><i class="fa-solid fa-share-nodes" aria-hidden="true"></i></button>
            <button type="button" data-note-action="edit" data-note-id="${safeId}" class="icon-btn" title="Edit" aria-label="Edit catatan ${safeTitle}"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>
            <button type="button" data-note-action="export" data-note-id="${safeId}" class="icon-btn" title="Unduh" aria-label="Unduh catatan ${safeTitle}"><i class="fa-solid fa-download" aria-hidden="true"></i></button>
            <button type="button" data-note-action="delete" data-note-id="${safeId}" class="icon-btn danger" title="Hapus" aria-label="Hapus catatan ${safeTitle}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
          </div>
        </div>
        <h3 class="mb-1 min-w-0 truncate text-base font-bold sm:text-lg" title="${safeTitle}">${safeTitle}</h3>
        <p class="mb-2 text-xs text-muted"><i class="fa-regular fa-calendar mr-1" aria-hidden="true"></i>${escapeHtml(note.date)}</p>
        <p class="flex-1 overflow-hidden break-words text-sm text-ink line-clamp-4 [overflow-wrap:anywhere] dark:text-muted">${escapeHtml(note.content)}</p>
      </article>
    `;
    }).join("");

    if (typeof grid.querySelectorAll === "function") {
      grid.querySelectorAll("[data-note-action]").forEach((el) => {
        const action = el.dataset.noteAction;
        const noteId = el.dataset.noteId;
        el.addEventListener("click", () => {
          if (action === "share") this.share(noteId);
          else if (action === "edit") this.openModal(noteId);
          else if (action === "export") this.export(noteId);
          else if (action === "delete") this.confirmDelete(noteId);
        });
      });
    }
  }
};

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, function(m) {
    if (m === "&") return "&amp;";
    if (m === "<") return "&lt;";
    if (m === ">") return "&gt;";
    if (m === '"') return "&quot;";
    return "&#39;";
  });
}
