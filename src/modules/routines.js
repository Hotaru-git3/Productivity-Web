import { db } from "../firebase";
import { collection, addDoc, getDocs, updateDoc, deleteDoc, doc, query, where } from "firebase/firestore";
import { AppState, captureSession, isSessionCurrent, saveActivityLog } from "./state";
import { showToast } from "../utils/toast";
import { todayKey, isScheduledOnDay, routineStreak, routineCompletionRate } from "../utils/dateLocal";
import { activateModalFocus, deactivateModalFocus } from "../utils/modalFocus";

const ROUTINES_COLLECTION = collection(db, "routines");

// Antrean sinkron per rutinitas, pola yang sama dengan tugas: perubahan
// diterapkan optimistis saat itu juga, tulisan Firestore antre berurutan,
// dan rollback selalu ke keadaan terakhir yang terkonfirmasi server.
const pendingToggles = new Map();
const pendingEdits = new Map();
const pendingDeletes = new Map();
const pendingAdds = new Map();
const idAliases = new Map();
const addedAtById = new Map();
let tempIdCounter = 0;

function makeTempId() {
  tempIdCounter += 1;
  return `rutinitas-sementara-${Date.now()}-${tempIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function resolveRoutineId(id) {
  return idAliases.get(id) || id;
}

function findRoutine(id) {
  const resolved = resolveRoutineId(id);
  return AppState.routines.find(r => r.id === resolved || r.id === id);
}

async function waitForRealId(id) {
  const resolved = resolveRoutineId(id);
  if (resolved !== id) return resolved;
  const entry = pendingAdds.get(id);
  if (!entry) return id;
  const realId = await entry.promise;
  return realId || null;
}

function addFailedError() {
  const error = new Error("Tambah rutinitas gagal, operasi antre dibatalkan.");
  error.addFailed = true;
  return error;
}

function ensureHistory(routine) {
  if (!routine.history || typeof routine.history !== "object" || Array.isArray(routine.history)) {
    routine.history = {};
  }
  return routine.history;
}

function cloneContribution(contribution) {
  return contribution ? { ...contribution } : null;
}

function applyContributionDiff(from, to) {
  let changed = false;
  if (from?.counted && from.date && (AppState.activityLog[from.date] || 0) > 0) {
    AppState.activityLog[from.date] -= 1;
    if (AppState.activityLog[from.date] === 0) delete AppState.activityLog[from.date];
    changed = true;
  }
  if (to?.counted && to.date) {
    AppState.activityLog[to.date] = (AppState.activityLog[to.date] || 0) + 1;
    changed = true;
  }
  if (changed) saveActivityLog();
}

function queryAll(selector) {
  return typeof document.querySelectorAll === "function"
    ? document.querySelectorAll(selector)
    : [];
}

// Jam selesai sebelum jam mulai sah sebagai rutinitas lintas tengah malam,
// misalnya tidur 22:00 sampai 06:00: tidak ada hitungan durasi di aplikasi
// ini, jam hanya ditampilkan dan jam mulai dipakai penanda "Sekarang" di
// Dashboard. Yang ditolak hanya jam yang sama persis atau format rusak.
function validateTimes(startTime, endTime) {
  const pattern = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!pattern.test(startTime || "") || !pattern.test(endTime || "")) {
    showToast("Jam mulai dan jam selesai harus diisi dengan format jam yang benar.", "error");
    return false;
  }
  if (startTime === endTime) {
    showToast("Jam selesai tidak boleh sama dengan jam mulai. Untuk rutinitas lintas tengah malam, isi jam selesai sesudah tengah malam, misalnya 22:00 sampai 06:00.", "error");
    return false;
  }
  return true;
}

function pickEditFields(source) {
  return {
    days: Array.isArray(source.days) ? [...source.days] : [],
    icon: source.icon || "📌",
    title: source.title,
    startTime: source.startTime || "07:00",
    endTime: source.endTime || "08:00"
  };
}

function findPendingAddForFetched(fetched) {
  for (const entry of pendingAdds.values()) {
    if (entry.realId && entry.realId === fetched.id) return entry;
    const local = entry.routine;
    if (
      fetched.createdAt != null &&
      fetched.createdAt === local.createdAt &&
      fetched.title === local.title &&
      fetched.userId === local.userId
    ) {
      return entry;
    }
  }
  return null;
}

function mergeFetchedRoutines(fetchedRoutines, fetchStartedAt = 0) {
  const result = [];
  const seen = new Set();

  for (const fetched of fetchedRoutines) {
    if (seen.has(fetched.id)) continue;
    if (pendingDeletes.has(fetched.id)) continue;

    const pendingAdd = findPendingAddForFetched(fetched);
    if (pendingAdd) {
      if (pendingDeletes.has(pendingAdd.tempId) || pendingDeletes.has(fetched.id)) continue;
      const local = AppState.routines.find(r => r.id === pendingAdd.tempId || r.id === fetched.id);
      if (local && !seen.has(local.id)) {
        result.push(local);
        seen.add(local.id);
        seen.add(fetched.id);
      }
      continue;
    }

    const local = AppState.routines.find(r => r.id === fetched.id);
    const merged = { ...fetched };
    ensureHistory(merged);
    if (local && pendingToggles.has(fetched.id)) {
      merged.history = ensureHistory(local);
      merged.streak = local.streak;
      merged.lastCompleted = local.lastCompleted;
    }
    if (local && pendingEdits.has(fetched.id)) {
      Object.assign(merged, pickEditFields(local));
    }
    result.push(merged);
    seen.add(fetched.id);
  }

  for (const local of AppState.routines) {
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

function syncRoutineIconSelection(value) {
  queryAll(".icon-option").forEach((btn) => {
    const selected = btn.getAttribute("data-icon") === value;
    btn.classList.toggle("selected", selected);
    btn.setAttribute("aria-pressed", String(selected));
  });
}

export function clearRoutineSessionState() {
  for (const entry of pendingAdds.values()) entry.resolve?.(null);
  pendingToggles.clear();
  pendingEdits.clear();
  pendingDeletes.clear();
  pendingAdds.clear();
  idAliases.clear();
  addedAtById.clear();
}

export const RoutineManager = {

  async forceRefresh() {
    console.log("🔄 Force refreshing routines...");
    await this.load();
    if (window.Dashboard && typeof window.Dashboard.updateRoutineWidget === 'function') {
      window.Dashboard.updateRoutineWidget();
    }
  },

  refreshUI() {
    this.render();
    if (window.Dashboard && typeof window.Dashboard.update === 'function') {
      window.Dashboard.update();
    }
  },

  async load() {
    const captured = captureSession();
    if (!captured.uid) return;
    const fetchStartedAt = Date.now();

    try {
      const q = query(ROUTINES_COLLECTION, where("userId", "==", captured.uid));
      const querySnapshot = await getDocs(q);
      if (!isSessionCurrent(captured)) return;
      AppState.routines = mergeFetchedRoutines(
        querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })),
        fetchStartedAt
      );
      AppState.routines.forEach(routine => ensureHistory(routine));
      console.log("✅ Routines loaded:", AppState.routines.length);

      this.render();
      if (typeof window.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
        window.dispatchEvent(new CustomEvent("routines-updated"));
      }

      if (window.Dashboard && typeof window.Dashboard.updateRoutineWidget === 'function') {
        window.Dashboard.updateRoutineWidget();
      }

      if (window.Dashboard && typeof window.Dashboard.update === 'function') {
        window.Dashboard.update();
      }

    } catch (error) {
      if (!isSessionCurrent(captured)) return;
      console.error("Failed to load routines:", error);
      showToast("Gagal memuat rutinitas", "error");
    }
  },

  // Tambah optimistis dengan ID sementara. Return true hanya sesudah
  // addDoc terkonfirmasi, supaya modal hanya tutup saat sukses dan tetap
  // terbuka dengan isian utuh bila gagal.
  add(data) {
    const user = AppState.currentUser;
    if (!user) {
      showToast("Login dulu!", "error");
      return Promise.resolve(false);
    }
    if (!data?.title?.trim()) {
      showToast("Nama rutinitas tidak boleh kosong!", "error");
      return Promise.resolve(false);
    }
    const fields = pickEditFields(data);
    if (!validateTimes(fields.startTime, fields.endTime)) return Promise.resolve(false);

    const captured = captureSession();
    const tempId = makeTempId();
    const routine = {
      id: tempId,
      ...fields,
      streak: 0,
      lastCompleted: null,
      history: {},
      userId: user.uid,
      createdAt: Date.now()
    };

    let resolveEntry;
    const entry = {
      tempId,
      realId: null,
      routine,
      failed: false,
      resolve: null,
      promise: new Promise(resolve => { resolveEntry = resolve; })
    };
    entry.resolve = resolveEntry;
    pendingAdds.set(tempId, entry);
    addedAtById.set(tempId, Date.now());

    AppState.routines.push(routine);
    this.refreshUI();

    const sync = (async () => {
      try {
        const ref = await addDoc(ROUTINES_COLLECTION, {
          days: fields.days,
          icon: fields.icon,
          title: fields.title,
          startTime: fields.startTime,
          endTime: fields.endTime,
          streak: 0,
          lastCompleted: null,
          history: {},
          userId: user.uid,
          createdAt: routine.createdAt
        });
        const realId = ref?.id;
        if (!realId) throw new Error("addDoc tidak mengembalikan ID rutinitas.");
        entry.realId = realId;
        idAliases.set(tempId, realId);
        addedAtById.set(realId, addedAtById.get(tempId) || Date.now());
        addedAtById.delete(tempId);
        movePendingKey(pendingToggles, tempId, realId);
        movePendingKey(pendingEdits, tempId, realId);
        movePendingKey(pendingDeletes, tempId, realId);

        const duplicateIndex = AppState.routines.findIndex(r => r.id === realId && r !== routine);
        if (duplicateIndex !== -1) {
          const duplicate = AppState.routines[duplicateIndex];
          Object.assign(routine, { ...duplicate, ...routine, id: realId });
          AppState.routines.splice(duplicateIndex, 1);
        } else {
          routine.id = realId;
        }
        pendingAdds.delete(tempId);
        resolveEntry(realId);
        if (!isSessionCurrent(captured)) return true;
        this.refreshUI();
        showToast("Rutinitas ditambahkan.", "success");
        return true;
      } catch (error) {
        entry.failed = true;
        if (!isSessionCurrent(captured)) {
          pendingAdds.delete(tempId);
          resolveEntry(null);
          return false;
        }
        console.error("Failed to add routine:", error);
        pendingAdds.delete(tempId);
        addedAtById.delete(tempId);

        const wasDeleted = pendingDeletes.has(tempId);
        const index = AppState.routines.findIndex(r => r.id === tempId);
        if (index !== -1) AppState.routines.splice(index, 1);

        const toggleEntry = pendingToggles.get(tempId);
        if (toggleEntry) {
          applyContributionDiff(toggleEntry.currentContribution, null);
          toggleEntry.currentContribution = null;
        }

        resolveEntry(null);
        this.refreshUI();
        if (!wasDeleted) {
          showToast("Gagal menambahkan rutinitas, rutinitasnya ditarik dari daftar.", "error");
        }
        return false;
      }
    })();

    return sync;
  },

  // Centang optimistis penuh: history, streak, Dashboard, dan catatan
  // aktivitas berubah pada klik yang sama. Gagal rollback penuh ke keadaan
  // terkonfirmasi server. Rutinitas lama tanpa history diberi default aman.
  toggle(id) {
    const routine = findRoutine(id);
    if (!routine) return Promise.resolve(false);

    const currentId = routine.id;
    const history = ensureHistory(routine);
    const today = todayKey();
    const isCompleted = history[today] || false;
    const newCompleted = !isCompleted;

    let entry = pendingToggles.get(currentId) || pendingToggles.get(id);
    if (!entry) {
      const inferred = isCompleted
        ? { date: today, counted: (AppState.activityLog[today] || 0) > 0 }
        : null;
      entry = {
        latestSeq: 0,
        active: 0,
        serverState: {
          history: { ...history },
          streak: routine.streak || 0,
          lastCompleted: routine.lastCompleted ?? null
        },
        serverContribution: cloneContribution(inferred),
        currentContribution: cloneContribution(inferred),
        chain: Promise.resolve()
      };
      pendingToggles.set(currentId, entry);
    }
    const seq = ++entry.latestSeq;
    entry.active += 1;
    const captured = captureSession();

    history[today] = newCompleted;
    if (newCompleted) routine.lastCompleted = today;
    routine.streak = this.calculateStreak(history, routine.days);

    const newContribution = newCompleted ? { date: today, counted: true } : null;
    applyContributionDiff(entry.currentContribution, newContribution);
    entry.currentContribution = cloneContribution(newContribution);

    this.refreshUI();
    if (newCompleted) showToast(`"${routine.title}" selesai.`, "success");
    else showToast(`"${routine.title}" dibatalkan.`, "info");

    const payload = {
      history: { ...history },
      lastCompleted: routine.lastCompleted ?? null,
      streak: routine.streak
    };

    const sync = entry.chain
      .then(async () => {
        const realId = await waitForRealId(currentId);
        if (!realId) throw addFailedError();
        await updateDoc(doc(db, "routines", realId), payload);
        entry.serverState = {
          history: { ...payload.history },
          streak: payload.streak,
          lastCompleted: payload.lastCompleted
        };
        entry.serverContribution = cloneContribution(newContribution);
        return true;
      })
      .catch((error) => {
        if (error?.addFailed || pendingDeletes.has(resolveRoutineId(currentId))) {
          return false;
        }
        if (!isSessionCurrent(captured)) return false;
        console.error("Failed to toggle routine:", error);
        if (seq === entry.latestSeq) {
          const current = findRoutine(currentId);
          if (current) {
            current.history = { ...entry.serverState.history };
            current.streak = entry.serverState.streak;
            current.lastCompleted = entry.serverState.lastCompleted;
          }
          applyContributionDiff(entry.currentContribution, entry.serverContribution);
          entry.currentContribution = cloneContribution(entry.serverContribution);
          this.refreshUI();
          showToast("Gagal menyimpan perubahan rutinitas, status dikembalikan seperti semula.", "error");
        }
        return false;
      })
      .finally(() => {
        entry.active -= 1;
        if (entry.active === 0) {
          for (const [key, value] of pendingToggles) {
            if (value === entry) pendingToggles.delete(key);
          }
        }
      });

    entry.chain = sync;
    return sync;
  },

  // Edit optimistis lokal tanpa load(). Return true hanya sesudah
  // updateDoc terkonfirmasi, supaya modal hanya tutup saat sukses.
  update(id, data) {
    const user = AppState.currentUser;
    if (!user) {
      showToast("Login dulu!", "error");
      return Promise.resolve(false);
    }
    if (!data?.title?.trim()) {
      showToast("Nama rutinitas tidak boleh kosong!", "error");
      return Promise.resolve(false);
    }
    const fields = pickEditFields(data);
    if (!validateTimes(fields.startTime, fields.endTime)) return Promise.resolve(false);

    const routine = findRoutine(id);
    if (!routine) {
      // Rutinitas sementara yang addDoc-nya gagal sudah ditarik dari
      // daftar, tetapi modal editnya masih terbuka dengan isian utuh.
      // Kirim ulang dari modal itu berarti buat baru dengan isian tersebut.
      if (pendingDeletes.has(resolveRoutineId(id))) return Promise.resolve(false);
      return this.add(data);
    }

    const currentId = routine.id;
    let entry = pendingEdits.get(currentId) || pendingEdits.get(id);
    if (!entry) {
      entry = {
        latestSeq: 0,
        active: 0,
        serverFields: pickEditFields(routine),
        chain: Promise.resolve()
      };
      pendingEdits.set(currentId, entry);
    }
    const seq = ++entry.latestSeq;
    entry.active += 1;
    const captured = captureSession();

    Object.assign(routine, fields, { days: [...fields.days] });
    this.refreshUI();

    const sync = entry.chain
      .then(async () => {
        const realId = await waitForRealId(currentId);
        if (!realId) throw addFailedError();
        await updateDoc(doc(db, "routines", realId), {
          ...fields,
          days: [...fields.days],
          updatedAt: Date.now()
        });
        entry.serverFields = { ...fields, days: [...fields.days] };
        return true;
      })
      .catch((error) => {
        if (error?.addFailed || pendingDeletes.has(resolveRoutineId(currentId))) {
          return false;
        }
        if (!isSessionCurrent(captured)) return false;
        console.error("Failed to update routine:", error);
        if (seq === entry.latestSeq) {
          const current = findRoutine(currentId);
          if (current) {
            Object.assign(current, entry.serverFields, { days: [...entry.serverFields.days] });
          }
          this.refreshUI();
          showToast("Gagal memperbarui rutinitas, perubahan dikembalikan seperti semula.", "error");
        }
        return false;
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

  delete(id) {
    const routine = findRoutine(id);
    if (!routine) return Promise.resolve(false);
    const currentId = routine.id;
    if (pendingDeletes.has(currentId)) return Promise.resolve(false);
    const index = AppState.routines.findIndex(r => r.id === currentId);

    const captured = captureSession();
    const toggleEntry = pendingToggles.get(currentId) || null;
    const editEntry = pendingEdits.get(currentId) || null;
    const entry = { routine, index, toggleEntry, editEntry };
    pendingDeletes.set(currentId, entry);

    AppState.routines.splice(index, 1);
    this.refreshUI();
    showToast("Rutinitas dihapus.", "success");

    const sync = (async () => {
      if (toggleEntry) await toggleEntry.chain;
      if (editEntry) await editEntry.chain;
      const realId = await waitForRealId(currentId);
      if (!realId) return true;
      await deleteDoc(doc(db, "routines", realId));
      return true;
    })().catch((error) => {
      if (!isSessionCurrent(captured)) return false;
      console.error("Failed to delete routine:", error);
      pendingDeletes.delete(resolveRoutineId(currentId));
      pendingDeletes.delete(currentId);
      if (toggleEntry) {
        routine.history = { ...toggleEntry.serverState.history };
        routine.streak = toggleEntry.serverState.streak;
        routine.lastCompleted = toggleEntry.serverState.lastCompleted;
        applyContributionDiff(toggleEntry.currentContribution, toggleEntry.serverContribution);
        toggleEntry.currentContribution = cloneContribution(toggleEntry.serverContribution);
      }
      if (editEntry) {
        Object.assign(routine, editEntry.serverFields, { days: [...editEntry.serverFields.days] });
      }
      if (!AppState.routines.some(r => r.id === routine.id)) {
        AppState.routines.splice(Math.min(entry.index, AppState.routines.length), 0, routine);
      }
      this.refreshUI();
      showToast("Gagal menghapus rutinitas, rutinitasnya dikembalikan ke daftar.", "error");
      return false;
    });

    return sync;
  },

  calculateStreak(history, days) {
    return routineStreak(history, days);
  },

  getCompletionRate(history, days) {
    return routineCompletionRate(history, days);
  },

  getDayName(day) {
    const days = {
      senin: "Sen", selasa: "Sel", rabu: "Rab", kamis: "Kam",
      jumat: "Jum", sabtu: "Sab", minggu: "Min"
    };
    return days[day] || day;
  },

  render() {
    const container = document.getElementById("routinesContainer");
    if (!container) {
      console.log("routinesContainer not found");
      return;
    }

    if (!AppState.routines || AppState.routines.length === 0) {
      container.innerHTML = `
        <div class="empty-state py-10">
          <p class="font-semibold text-ink">Belum ada rutinitas</p>
          <p class="mx-auto mt-1 max-w-sm">Tambahkan jadwal harian pertamamu, misalnya berangkat kuliah atau belajar bahasa Jepang.</p>
          <button type="button" data-routine-action="add" class="btn-primary mt-4">
            <i class="fa-solid fa-plus" aria-hidden="true"></i> Tambah rutinitas pertama
          </button>
        </div>
      `;
      this.bindRenderActions(container);
      return;
    }

    const routines = [...AppState.routines];
    const today = todayKey();

    const todayRoutines = routines
      .filter(r => isScheduledOnDay(r.days))
      .sort((a, b) => String(a.startTime || "99:99").localeCompare(String(b.startTime || "99:99")));

    const otherRoutines = routines.filter(r => !isScheduledOnDay(r.days));

    let html = `
      <div class="mb-6">
        <h3 class="mb-3 text-base font-bold">
          Hari ini
        </h3>
        <div class="space-y-3">
    `;

    for (const routine of todayRoutines) {
      const isDone = routine.history?.[today] || false;
      const completionRate = this.getCompletionRate(routine.history || {}, routine.days);
      const daysDisplay = routine.days?.length > 0
        ? routine.days.map(d => this.getDayName(d)).join(", ")
        : "Setiap hari";
      const safeId = escapeHtml(routine.id);
      const safeTitle = escapeHtml(routine.title);

      html += `
        <div class="routine-row p-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 flex-1 items-center gap-1 sm:gap-3">
              <label class="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
                <input type="checkbox"
                  ${isDone ? "checked" : ""}
                  data-routine-action="toggle" data-routine-id="${safeId}"
                  aria-label="Tandai rutinitas ${safeTitle} selesai hari ini"
                  class="h-5 w-5 shrink-0 cursor-pointer">
              </label>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="shrink-0 text-xl" aria-hidden="true">${escapeHtml(routine.icon || "📌")}</span>
                  <span class="min-w-0 flex-1 break-words line-clamp-2 font-medium ${isDone ? "line-through text-muted" : ""}" title="${safeTitle}">
                    ${safeTitle}
                  </span>
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted">
                  <span class="flex items-center gap-1">
                    <i class="fa-regular fa-clock" aria-hidden="true"></i> ${escapeHtml(routine.startTime || "07:00")} - ${escapeHtml(routine.endTime || "08:00")}
                  </span>
                  <span class="flex items-center gap-1">
                    <i class="fa-regular fa-calendar" aria-hidden="true"></i> ${escapeHtml(daysDisplay)}
                  </span>
                  ${this.calculateStreak(routine.history, routine.days) > 0 ? `
                    <span class="chip chip-warning">
                      <i class="fa-solid fa-fire" aria-hidden="true"></i> ${escapeHtml(this.calculateStreak(routine.history, routine.days))} hari beruntun
                    </span>
                  ` : ""}
                </div>
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <button type="button" data-routine-action="edit" data-routine-id="${safeId}"
                class="icon-btn shrink-0" title="Edit rutinitas" aria-label="Edit rutinitas ${safeTitle}">
                <i class="fa-solid fa-pen" aria-hidden="true"></i>
              </button>
              <button type="button" data-routine-action="delete" data-routine-id="${safeId}"
                class="icon-btn danger shrink-0" title="Hapus rutinitas" aria-label="Hapus rutinitas ${safeTitle}">
                <i class="fa-solid fa-trash" aria-hidden="true"></i>
              </button>
            </div>
          </div>
          <div class="mt-3 flex items-center gap-2">
            <div class="progress-track min-w-0 flex-1" role="progressbar" aria-valuenow="${completionRate}" aria-valuemin="0" aria-valuemax="100" aria-label="Konsistensi rutinitas ${safeTitle} 7 hari terakhir">
              <div class="progress-fill" style="width: ${completionRate}%"></div>
            </div>
            <span class="shrink-0 text-xs text-muted">${completionRate}% pekan ini</span>
          </div>
        </div>
      `;
    }

    if (todayRoutines.length === 0) {
      html += `<div class="empty-state">Belum ada rutinitas untuk hari ini. Rutinitas di hari lain ada di bawah.</div>`;
    }

    html += `</div></div>`;

    if (otherRoutines.length > 0) {
      html += `
        <div class="mt-6">
          <h3 class="mb-3 text-base font-bold">
            Rutinitas hari lain
          </h3>
          <div class="space-y-3">
      `;
      for (const routine of otherRoutines) {
        const daysDisplay = routine.days?.map(d => this.getDayName(d)).join(", ") || "";
        const safeId = escapeHtml(routine.id);
        const safeTitle = escapeHtml(routine.title);
        html += `
          <div class="routine-row p-4">
            <div class="flex items-center justify-between gap-2">
              <div class="flex min-w-0 flex-1 items-center gap-3">
                <span class="shrink-0 text-xl" aria-hidden="true">${escapeHtml(routine.icon || "📌")}</span>
                <div class="min-w-0 flex-1">
                  <p class="break-words line-clamp-2 font-medium" title="${safeTitle}">${safeTitle}</p>
                  <div class="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted">
                    <span><i class="fa-regular fa-clock" aria-hidden="true"></i> ${escapeHtml(routine.startTime || "07:00")} - ${escapeHtml(routine.endTime || "08:00")}</span>
                    <span><i class="fa-regular fa-calendar" aria-hidden="true"></i> ${escapeHtml(daysDisplay)}</span>
                  </div>
                </div>
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <button type="button" data-routine-action="edit" data-routine-id="${safeId}"
                  class="icon-btn" title="Edit rutinitas" aria-label="Edit rutinitas ${safeTitle}">
                  <i class="fa-solid fa-pen" aria-hidden="true"></i>
                </button>
                <button type="button" data-routine-action="delete" data-routine-id="${safeId}"
                  class="icon-btn danger" title="Hapus rutinitas" aria-label="Hapus rutinitas ${safeTitle}">
                  <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
              </div>
            </div>
          </div>
        `;
      }
      html += `</div></div>`;
    }

    container.innerHTML = html;
    this.bindRenderActions(container);
  },

  bindRenderActions(container) {
    if (typeof container.querySelectorAll !== "function") return;
    container.querySelectorAll("[data-routine-action]").forEach((el) => {
      const action = el.dataset.routineAction;
      const routineId = el.dataset.routineId;
      if (action === "toggle") {
        el.addEventListener("change", () => this.toggle(routineId));
      } else if (action === "edit") {
        el.addEventListener("click", () => this.openEditModal(routineId));
      } else if (action === "delete") {
        el.addEventListener("click", () => this.delete(routineId));
      } else if (action === "add") {
        el.addEventListener("click", () => this.openAddModal());
      }
    });
  },

  openAddModal() {
    const modal = document.getElementById("routineModal");
    if (!modal) return;

    const form = document.getElementById("routineForm");
    if (form) {
      form.reset();
      delete form.dataset.editId;
    }

    document.getElementById("routineTitle").value = "";
    document.getElementById("routineIcon").value = "";
    document.getElementById("routineStartTime").value = "07:00";
    document.getElementById("routineEndTime").value = "08:00";

    queryAll(".day-checkbox").forEach(cb => { cb.checked = false; });
    syncRoutineIconSelection(null);

    const modalTitle = modal.querySelector("h3");
    if (modalTitle) modalTitle.textContent = 'Tambah rutinitas';

    const submitBtn = modal.querySelector("button[type='submit']");
    if (submitBtn) submitBtn.textContent = 'Tambah';

    modal.classList.remove("hidden");
    modal.classList.add("flex");
    activateModalFocus(modal, {
      initialFocus: "#routineTitle",
      fallbackFocus: "#addRoutineBtn",
      onEscape: () => this.closeModal(),
    });
  },

  openEditModal(id) {
    const routine = findRoutine(id);
    if (!routine) return;

    const modal = document.getElementById("routineModal");
    if (!modal) return;

    const form = document.getElementById("routineForm");
    if (form) form.reset();

    queryAll(".day-checkbox").forEach(cb => { cb.checked = false; });
    syncRoutineIconSelection(null);

    document.getElementById("routineTitle").value = routine.title ?? "";
    document.getElementById("routineIcon").value = routine.icon || "📌";
    document.getElementById("routineStartTime").value = routine.startTime || "07:00";
    document.getElementById("routineEndTime").value = routine.endTime || "08:00";

    if (routine.days && routine.days.length > 0) {
      queryAll(".day-checkbox").forEach(checkbox => {
        if (routine.days.includes(checkbox.value)) checkbox.checked = true;
      });
    }

    const iconValue = routine.icon || "📌";
    document.getElementById("routineIcon").value = iconValue;
    syncRoutineIconSelection(iconValue);

    if (form) form.dataset.editId = routine.id;

    const modalTitle = modal.querySelector("h3");
    if (modalTitle) modalTitle.textContent = 'Edit rutinitas';

    const submitBtn = modal.querySelector("button[type='submit']");
    if (submitBtn) submitBtn.textContent = 'Simpan perubahan';

    modal.classList.remove("hidden");
    modal.classList.add("flex");
    activateModalFocus(modal, {
      initialFocus: "#routineTitle",
      fallbackFocus: "#addRoutineBtn",
      onEscape: () => this.closeModal(),
    });
  },

  closeModal() {
    const modal = document.getElementById("routineModal");
    if (modal) {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
      deactivateModalFocus(modal);

      const form = document.getElementById("routineForm");
      if (form) {
        form.reset();
        delete form.dataset.editId;
      }

      queryAll(".day-checkbox").forEach(cb => { cb.checked = false; });
      syncRoutineIconSelection(null);

      const modalTitle = modal.querySelector("h3");
      if (modalTitle) modalTitle.textContent = 'Tambah rutinitas';

      const submitBtn = modal.querySelector("button[type='submit']");
      if (submitBtn) submitBtn.textContent = 'Tambah';
    }
  },

  getSelectedDays() {
    const days = [];
    queryAll(".day-checkbox:checked").forEach(cb => {
      days.push(cb.value);
    });
    return days;
  },

  initModalListener() {
    const form = document.getElementById("routineForm");
    if (form) {
      if (form._submitHandler) {
        form.removeEventListener('submit', form._submitHandler);
      }

      form._submitHandler = async (e) => {
        e.preventDefault();
        if (form._submitting) return;
        const title = document.getElementById("routineTitle").value.trim();
        if (!title) {
          showToast("Nama rutinitas tidak boleh kosong!", "error");
          return;
        }

        const days = this.getSelectedDays();
        const icon = document.getElementById("routineIcon").value.trim() || "📌";
        const startTime = document.getElementById("routineStartTime").value;
        const endTime = document.getElementById("routineEndTime").value;
        const editId = form.dataset.editId;

        form._submitting = true;
        try {
          const ok = editId
            ? await this.update(editId, { days, icon, title, startTime, endTime })
            : await this.add({ days, icon, title, startTime, endTime });
          // Modal hanya tutup saat sukses. Bila gagal, modal tetap
          // terbuka dan isian form tidak disentuh.
          if (ok) this.closeModal();
        } finally {
          form._submitting = false;
        }
      };

      form.addEventListener('submit', form._submitHandler);
    }

    const modal = document.getElementById("routineModal");
    if (modal && !modal._routineIconDelegated) {
      modal._routineIconDelegated = true;
      modal.addEventListener('click', (e) => {
        const btn = e.target.closest?.(".icon-option");
        if (!btn || !modal.contains(btn)) return;
        const icon = btn.getAttribute("data-icon") || "";
        const input = document.getElementById("routineIcon");
        if (input) input.value = icon;
        syncRoutineIconSelection(icon);
      });
    }
  },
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
