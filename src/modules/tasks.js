import { db } from "../firebase";
import { collection, addDoc, getDocs, updateDoc, deleteDoc, doc, query, where } from "firebase/firestore";
import { AppState, captureSession, isSessionCurrent, saveActivityLog } from "./state";
import { showToast, showTaskCompleteToast } from "../utils/toast";
import { getNotificationSettings } from "../utils/appSettings";
import { todayKey, dateKeyFromValue, daysUntilDeadline } from "../utils/dateLocal";
import { Dashboard } from "./dashboard";
import { askDeleteConfirmation } from "../utils/confirmDelete";

const TASKS_COLLECTION = collection(db, "tasks");

// Antrean sinkron per tugas. Klik diterapkan optimistis ke AppState saat itu
// juga, lalu tulisan Firestore dikirim berurutan per tugas supaya klik
// beruntun tidak race. Nilai server pada tiap entri adalah keadaan terakhir
// yang terkonfirmasi Firestore, jadi rollback selalu ke sana.
const pendingToggles = new Map();
const pendingPriorities = new Map();

// Penanda tugas yang dihapus optimistis. Entri dipertahankan selama sesi
// sesudah deleteDoc berhasil, supaya fetch basi yang dimulai sebelum hapus
// tidak menghidupkan tugasnya lagi. Entri hanya dibuang bila hapus gagal
// dan tugasnya dikembalikan ke daftar.
const pendingDeletes = new Map();

// Tugas yang addDoc-nya masih jalan, dikunci ID sementara. Operasi lain pada
// tugas itu (centang, prioritas, hapus, pengingat) antre menunggu ID asli
// lewat promise entri ini. idAliases memetakan ID sementara ke ID asli
// selama sesi, supaya pemegang ID lama tetap sampai ke tugas yang sama.
const pendingAdds = new Map();
const idAliases = new Map();
const addedAtById = new Map();
let tempIdCounter = 0;
let lastAddSignature = "";
let lastAddAt = 0;

function makeTempId() {
  tempIdCounter += 1;
  return `tugas-sementara-${Date.now()}-${tempIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function resolveTaskId(id) {
  return idAliases.get(id) || id;
}

function findTask(id) {
  const resolved = resolveTaskId(id);
  return AppState.tasks.find(t => t.id === resolved || t.id === id);
}

async function waitForRealId(id) {
  const resolved = resolveTaskId(id);
  if (resolved !== id) return resolved;
  const entry = pendingAdds.get(id);
  if (!entry) return id;
  const realId = await entry.promise;
  return realId || null;
}

function addFailedError() {
  const error = new Error("Tambah tugas gagal, operasi antre dibatalkan.");
  error.addFailed = true;
  return error;
}

// Kontribusi satu tugas ke activityLog: tanggal penyelesaian yang tercatat
// untuk tugas ini, bila memang tercatat. Batal centang menurunkan tanggal
// itu, bukan tanggal hari ini, dan tidak pernah membuat angka negatif.
// Tugas lama tanpa completedAt tidak punya jejak, jadi tidak diturunkan.
function inferContribution(task) {
  if (!task.done) return null;
  if (!task.completedAt) return { date: null, counted: false };
  const date = dateKeyFromValue(task.completedAt);
  return { date, counted: (AppState.activityLog[date] || 0) > 0 };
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

function findPendingAddForFetched(fetched) {
  for (const entry of pendingAdds.values()) {
    if (entry.realId && entry.realId === fetched.id) return entry;
    const local = entry.task;
    if (
      fetched.timestamp != null &&
      fetched.timestamp === local.timestamp &&
      fetched.title === local.title &&
      fetched.deadline === local.deadline &&
      fetched.userId === local.userId
    ) {
      return entry;
    }
  }
  return null;
}

// Gabungkan hasil fetch dengan keadaan optimistis lokal: tugas yang sedang
// dihapus tidak hidup lagi, tugas sementara yang masih sinkron tidak hilang
// atau dobel, dan centang atau prioritas yang belum terkonfirmasi tidak
// ditimpa data fetch yang basi.
function mergeFetchedTasks(fetchedTasks, fetchStartedAt = 0) {
  const result = [];
  const seen = new Set();

  for (const fetched of fetchedTasks) {
    if (seen.has(fetched.id)) continue;
    if (pendingDeletes.has(fetched.id)) continue;

    const pendingAdd = findPendingAddForFetched(fetched);
    if (pendingAdd) {
      if (pendingDeletes.has(pendingAdd.tempId) || pendingDeletes.has(fetched.id)) continue;
      const local = AppState.tasks.find(t => t.id === pendingAdd.tempId || t.id === fetched.id);
      if (local && !seen.has(local.id)) {
        result.push(local);
        seen.add(local.id);
        seen.add(fetched.id);
      }
      continue;
    }

    const local = AppState.tasks.find(t => t.id === fetched.id);
    const merged = { ...fetched };
    if (local && pendingToggles.has(fetched.id)) {
      merged.done = local.done;
      merged.completedAt = local.completedAt;
    }
    if (local && pendingPriorities.has(fetched.id)) {
      merged.priority = local.priority;
    }
    result.push(merged);
    seen.add(fetched.id);
  }

  for (const local of AppState.tasks) {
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

let priorityMenuListenersBound = false;
function closePriorityMenus(exceptWrap = null) {
  document.querySelectorAll(".priority-menu-wrap").forEach((wrap) => {
    if (wrap === exceptWrap) return;
    wrap.querySelector(".priority-menu")?.classList.add("hidden");
    wrap.querySelector("[data-priority-toggle]")
      ?.setAttribute("aria-expanded", "false");
  });
}
function ensurePriorityMenuListeners() {
  if (priorityMenuListenersBound || typeof document === "undefined") return;
  priorityMenuListenersBound = true;
  document.addEventListener("click", (e) => {
    if (!e.target.closest?.(".priority-menu-wrap")) closePriorityMenus();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const openWrap = [...document.querySelectorAll(".priority-menu-wrap")]
      .find((wrap) => !wrap.querySelector(".priority-menu")?.classList.contains("hidden"));
    if (!openWrap) return;
    closePriorityMenus();
    openWrap.querySelector("[data-priority-toggle]")?.focus({ preventScroll: true });
  });
}

// Dipanggil saat logout atau ganti akun: antrean optimistis akun lama
// dibuang supaya rollback-nya tidak menyentuh sesi berikutnya.
export function clearTaskSessionState() {
  for (const entry of pendingAdds.values()) entry.resolve?.(null);
  pendingToggles.clear();
  pendingPriorities.clear();
  pendingDeletes.clear();
  pendingAdds.clear();
  idAliases.clear();
  addedAtById.clear();
  lastAddSignature = "";
  lastAddAt = 0;
}

export const TaskManager = {
  async load() {
    const captured = captureSession();
    if (!captured.uid) return;
    const fetchStartedAt = Date.now();

    try {
      const q = query(TASKS_COLLECTION, where("userId", "==", captured.uid));
      const querySnapshot = await getDocs(q);
      if (!isSessionCurrent(captured)) return;
      const fetched = querySnapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
      AppState.tasks = mergeFetchedTasks(fetched, fetchStartedAt);

      await this.cleanupOldTasks(fetched, captured);
      if (!isSessionCurrent(captured)) return;

      this.render();
      Dashboard.update();
    } catch (error) {
      if (!isSessionCurrent(captured)) return;
      console.error("Failed to load tasks:", error);
      showToast("Gagal memuat tugas", "error");
    }
  },

  // Cleanup diturunkan dari snapshot pertama di memori: tanpa query
  // tugas selesai terpisah dan tanpa query refresh terakhir. Semantik
  // sama: selesai lebih dari 7 hari dihapus, selesai dibatasi 30.
  async cleanupOldTasks(snapshotTasks = [], captured = captureSession()) {
    if (!captured.uid || !isSessionCurrent(captured)) return;
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const cutoff = sevenDaysAgo.toISOString();

    const completed = snapshotTasks
      .filter(t => t.done)
      .map(t => ({ ...t, completedAt: t.completedAt || new Date(0).toISOString() }))
      .sort((a, b) => new Date(a.completedAt) - new Date(b.completedAt));
    const old = completed.filter(t => t.completedAt <= cutoff);
    const remaining = completed.filter(t => t.completedAt > cutoff);
    const excess = remaining.length > 30 ? remaining.slice(0, remaining.length - 30) : [];
    const toDelete = [...old, ...excess];
    if (!toDelete.length) return;
    if (!isSessionCurrent(captured)) return;

    const results = await Promise.allSettled(
      toDelete.map(task => deleteDoc(doc(db, "tasks", task.id)))
    );
    if (!isSessionCurrent(captured)) return;
    const deletedIds = new Set(
      toDelete.filter((_, i) => results[i].status === "fulfilled").map(t => t.id)
    );
    if (deletedIds.size) {
      AppState.tasks = AppState.tasks.filter(t => !deletedIds.has(t.id));
    }
    const failed = results.filter(r => r.status === "rejected").length;
    if (failed) console.error(`Cleanup tasks: ${failed} hapus gagal.`);
  },

  // Tambah optimistis: tugas langsung tampil di daftar dan Dashboard pada
  // klik yang sama, form langsung bersih, addDoc jalan di latar belakang.
  // ID sementara diganti ID asli di posisi yang sama. Return promise
  // selesai sesudah sinkron beres, true bila berhasil.
  // Jalur Tangkap cepat: judul dari teks tangkapan, deadline hari ini,
  // prioritas sedang. Memakai jalur tambah optimistis yang sama persis.
  addFromCapture(text) {
    const title = String(text || "").trim().slice(0, 500);
    if (!title) return Promise.resolve(false);
    return this.add(null, { title, deadline: todayKey(), priority: "medium", fromCapture: true });
  },

  add(e, override = null) {
    e?.preventDefault?.();
    const user = AppState.currentUser;
    if (!user) {
      showToast("Login dulu!", "error");
      return Promise.resolve(false);
    }

    const input = document.getElementById("taskInput");
    const deadline = document.getElementById("taskDeadline");
    const prioritySelect = document.getElementById("taskPriority");
    const priority = override?.priority || prioritySelect?.value || "medium";
    const title = override?.title || input?.value.trim() || "";
    const deadlineValue = override?.deadline || deadline?.value || "";

    if (!title || !deadlineValue) {
      // Submit kedua dari klik ganda tiba sesudah form dibersihkan oleh
      // submit pertama, jadi jangan balas dengan toast validasi.
      if (Date.now() - lastAddAt < 800) return Promise.resolve(false);
      if (!title) showToast("Isi tugasnya dulu!", "error");
      else showToast("Isi tanggalnya dulu!", "error");
      return Promise.resolve(false);
    }

    const signature = `${title}|${deadlineValue}|${priority}`;
    if (signature === lastAddSignature && Date.now() - lastAddAt < 500) {
      return Promise.resolve(false);
    }
    lastAddSignature = signature;
    lastAddAt = Date.now();

    const captured = captureSession();
    const tempId = makeTempId();
    const task = {
      id: tempId,
      title,
      deadline: deadlineValue,
      priority,
      done: false,
      overdueNotified: false,
      userId: user.uid,
      timestamp: Date.now()
    };

    let resolveEntry;
    const entry = {
      tempId,
      realId: null,
      task,
      failed: false,
      resolve: null,
      promise: new Promise(resolve => { resolveEntry = resolve; })
    };
    entry.resolve = resolveEntry;
    pendingAdds.set(tempId, entry);
    addedAtById.set(tempId, Date.now());

    // Terapkan sekarang, jangan tunggu jaringan.
    AppState.tasks.push(task);
    if (!override) {
      if (input) input.value = "";
      if (deadline) deadline.value = "";
      if (prioritySelect) prioritySelect.value = "medium";
    }
    this.render();
    Dashboard.update();
    showToast(override?.fromCapture
      ? "Tugas dibuat dari tangkapan, deadline hari ini."
      : "Tugas berhasil ditambahkan!");

    const sync = (async () => {
      try {
        const ref = await addDoc(TASKS_COLLECTION, {
          title: task.title,
          deadline: task.deadline,
          priority: task.priority,
          done: false,
          overdueNotified: false,
          userId: user.uid,
          timestamp: task.timestamp
        });
        const realId = ref?.id;
        if (!realId) throw new Error("addDoc tidak mengembalikan ID tugas.");
        entry.realId = realId;
        idAliases.set(tempId, realId);
        addedAtById.set(realId, addedAtById.get(tempId) || Date.now());
        addedAtById.delete(tempId);
        movePendingKey(pendingToggles, tempId, realId);
        movePendingKey(pendingPriorities, tempId, realId);
        movePendingKey(pendingDeletes, tempId, realId);

        // Fetch yang keburu jalan bisa sudah memasukkan versi server tugas
        // ini sebagai objek terpisah. Buang duplikatnya, pertahankan objek
        // optimistis di posisinya dengan ID asli.
        const duplicateIndex = AppState.tasks.findIndex(t => t.id === realId && t !== task);
        if (duplicateIndex !== -1) {
          const duplicate = AppState.tasks[duplicateIndex];
          Object.assign(task, { ...duplicate, ...task, id: realId });
          AppState.tasks.splice(duplicateIndex, 1);
        } else {
          task.id = realId;
        }
        pendingAdds.delete(tempId);
        resolveEntry(realId);
        if (!isSessionCurrent(captured)) return true;
        this.render();
        Dashboard.update();
        // Tugas deadline dekat yang baru ditambah langsung dicek
        // pengingatnya, dedup penanda menjaga tetap satu ringkasan.
        const daysLeft = daysUntilDeadline(task.deadline);
        if (!task.done && daysLeft != null && daysLeft <= 1) {
          window.NotificationManager?.checkDeadlines?.();
        }
        return true;
      } catch (error) {
        entry.failed = true;
        if (!isSessionCurrent(captured)) {
          pendingAdds.delete(tempId);
          resolveEntry(null);
          return false;
        }
        console.error("Failed to add task:", error);
        pendingAdds.delete(tempId);
        addedAtById.delete(tempId);

        const wasDeleted = pendingDeletes.has(tempId);
        const index = AppState.tasks.findIndex(t => t.id === tempId);
        if (index !== -1) AppState.tasks.splice(index, 1);

        // Catatan aktivitas dari centang tugas sementara ikut ditarik,
        // supaya tidak ada catatan hantu untuk tugas yang gagal dibuat.
        const toggleEntry = pendingToggles.get(tempId);
        if (toggleEntry) {
          applyContributionDiff(toggleEntry.currentContribution, null);
          toggleEntry.currentContribution = null;
        }

        resolveEntry(null);
        this.render();
        Dashboard.update();

        if (!wasDeleted && override?.fromCapture) {
          showToast("Gagal membuat tugas dari tangkapan.", "error");
        } else if (!wasDeleted) {
          const formUntouched =
            !(input?.value.trim()) &&
            !(deadline?.value) &&
            (!prioritySelect || prioritySelect.value === "medium");
          if (formUntouched) {
            if (input) input.value = title;
            if (deadline) deadline.value = deadlineValue;
            if (prioritySelect) prioritySelect.value = priority;
            showToast("Gagal menambahkan tugas, isian formulir dikembalikan.", "error");
          } else {
            showToast("Gagal menambahkan tugas. Isian baru di formulir tidak ditimpa.", "error");
          }
        }
        return false;
      }
    })();

    return sync;
  },

  // Ubah prioritas optimistis: label langsung berubah, updateDoc jalan di
  // latar belakang (antre sesudah addDoc bila tugas masih sementara),
  // gagal rollback ke prioritas terkonfirmasi server. Tanpa load().
  updatePriority(id, newPriority) {
    const task = findTask(id);
    const labels = { high: "Tinggi", medium: "Sedang", low: "Rendah" };
    if (!task || !labels[newPriority]) return Promise.resolve(false);

    const currentId = task.id;
    let entry = pendingPriorities.get(currentId) || pendingPriorities.get(id);
    if (!entry) {
      entry = {
        latestSeq: 0,
        active: 0,
        serverPriority: task.priority || "medium",
        currentPriority: task.priority || "medium",
        chain: Promise.resolve()
      };
      pendingPriorities.set(currentId, entry);
    }
    const seq = ++entry.latestSeq;
    entry.active += 1;
    const captured = captureSession();

    task.priority = newPriority;
    entry.currentPriority = newPriority;
    this.render();
    Dashboard.update();
    showToast(`Prioritas diubah ke ${labels[newPriority]}.`, "success");

    const sync = entry.chain
      .then(async () => {
        const realId = await waitForRealId(currentId);
        if (!realId) throw addFailedError();
        await updateDoc(doc(db, "tasks", realId), { priority: newPriority });
        entry.serverPriority = newPriority;
        return true;
      })
      .catch((error) => {
        if (error?.addFailed || pendingDeletes.has(resolveTaskId(currentId))) {
          // Tugasnya gagal dibuat atau sedang dihapus: tidak ada UI yang
          // ditarik mundur dan tidak ada toast prioritas. Keadaan server
          // dipakai lagi bila hapusnya ternyata gagal.
          return false;
        }
        if (!isSessionCurrent(captured)) return false;
        console.error("Failed to update priority:", error);
        if (seq === entry.latestSeq) {
          const current = findTask(currentId);
          if (current) current.priority = entry.serverPriority;
          entry.currentPriority = entry.serverPriority;
          this.render();
          Dashboard.update();
          showToast("Gagal mengubah prioritas, prioritas dikembalikan seperti semula.", "error");
        }
        return false;
      })
      .finally(() => {
        entry.active -= 1;
        if (entry.active === 0) {
          for (const [key, value] of pendingPriorities) {
            if (value === entry) pendingPriorities.delete(key);
          }
        }
      });

    entry.chain = sync;
    return sync;
  },

  getPriorityLabel(priority) {
    const labels = { high: "Tinggi", medium: "Sedang", low: "Rendah" };
    return labels[priority] || "Sedang";
  },

  getPriorityColor(priority) {
    const colors = { high: "priority-high", medium: "priority-medium", low: "priority-low" };
    return colors[priority] || colors.medium;
  },

  // Centang optimistis: AppState, daftar Tugas, dan Dashboard berubah pada
  // klik yang sama, sinkron Firestore jalan di latar belakang lewat antrean
  // per tugas. Return promise selesai sesudah sinkron klik ini beres.
  toggle(id) {
    const task = findTask(id);
    if (!task) return Promise.resolve(false);

    const currentId = task.id;
    const wasDone = task.done;
    const newDone = !wasDone;
    const newCompletedAt = newDone ? new Date().toISOString() : task.completedAt;

    let entry = pendingToggles.get(currentId) || pendingToggles.get(id);
    if (!entry) {
      const inferred = inferContribution(task);
      entry = {
        latestSeq: 0,
        active: 0,
        serverDone: wasDone,
        serverCompletedAt: task.completedAt,
        serverContribution: cloneContribution(inferred),
        currentContribution: cloneContribution(inferred),
        chain: Promise.resolve()
      };
      pendingToggles.set(currentId, entry);
    }
    const seq = ++entry.latestSeq;
    entry.active += 1;
    const captured = captureSession();

    // Terapkan sekarang, jangan tunggu jaringan.
    task.done = newDone;
    if (!newDone) task.overdueNotified = false;
    task.completedAt = newCompletedAt;

    const today = todayKey();
    const newContribution = newDone ? { date: today, counted: true } : null;
    applyContributionDiff(entry.currentContribution, newContribution);
    entry.currentContribution = cloneContribution(newContribution);

    this.render();
    Dashboard.update();

    if (newDone) {
      showTaskCompleteToast(task.title);

      if (window.NotificationManager && getNotificationSettings().taskComplete) {
        window.NotificationManager.send(
          "Tugas selesai",
          `Tugas "${task.title}" berhasil diselesaikan.`,
          { tabId: 'tasks', tag: `complete_${task.id}`, silent: false }
        );
      }
    }

    const payload = newDone
      ? { done: true, completedAt: newCompletedAt }
      : { done: false, overdueNotified: false };

    const sync = entry.chain
      .then(async () => {
        const realId = await waitForRealId(currentId);
        if (!realId) throw addFailedError();
        await updateDoc(doc(db, "tasks", realId), payload);
        entry.serverDone = newDone;
        entry.serverCompletedAt = newCompletedAt;
        entry.serverContribution = cloneContribution(newContribution);
        return true;
      })
      .catch((error) => {
        if (error?.addFailed || pendingDeletes.has(resolveTaskId(currentId))) {
          // Tugasnya gagal dibuat atau sedang dihapus, jadi tidak ada UI
          // yang ditarik mundur dan tidak ada toast centang. Bila hapusnya
          // gagal, keadaan server dan catatan aktivitas dipulihkan di sana.
          return false;
        }
        if (!isSessionCurrent(captured)) return false;
        console.error("Failed to toggle task:", error);
        if (seq === entry.latestSeq) {
          // Klik terakhir gagal: kembalikan ke keadaan terkonfirmasi server,
          // termasuk catatan aktivitasnya.
          const current = findTask(currentId);
          if (current) {
            current.done = entry.serverDone;
            current.completedAt = entry.serverCompletedAt;
          }
          applyContributionDiff(entry.currentContribution, entry.serverContribution);
          entry.currentContribution = cloneContribution(entry.serverContribution);
          this.render();
          Dashboard.update();
          showToast("Gagal menyimpan perubahan tugas, status dikembalikan seperti semula.", "error");
        }
        // Bila sudah ada klik yang lebih baru, klik itu yang menentukan
        // keadaan akhir dan sinkronnya antre sesudah ini, jadi UI tidak
        // ditarik mundur oleh kegagalan klik lama.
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

    // Rantai berikutnya menunggu klik ini, apa pun hasilnya.
    entry.chain = sync;
    return sync;
  },

  // Hapus optimistis, pola yang sama dengan centang: tugas hilang dari
  // AppState, daftar Tugas, dan Dashboard pada klik yang sama, deleteDoc
  // jalan di latar belakang tanpa load() atau cleanup sesudahnya. Bila
  // gagal, tugas dikembalikan ke posisi semula. Return promise selesai
  // sesudah sinkron hapus beres, true bila berhasil.
  // Konfirmasi dulu sebelum hapus. Batal berarti tidak ada yang
  // berubah dan tidak ada permintaan yang dikirim.
  async confirmDelete(id) {
    const task = findTask(id);
    if (!task) return false;
    const ok = await askDeleteConfirmation({
      title: "Hapus tugas ini?",
      itemName: task.title,
    });
    if (!ok) return false;
    return this.delete(task.id);
  },

  delete(id) {
    const task = findTask(id);
    if (!task) return Promise.resolve(false);
    const currentId = task.id;
    if (pendingDeletes.has(currentId)) return Promise.resolve(false);
    const index = AppState.tasks.findIndex(t => t.id === currentId);

    const captured = captureSession();
    const toggleEntry = pendingToggles.get(currentId) || null;
    const priorityEntry = pendingPriorities.get(currentId) || null;
    const entry = { task, index, toggleEntry, priorityEntry };
    pendingDeletes.set(currentId, entry);

    // Terapkan sekarang, jangan tunggu jaringan.
    AppState.tasks.splice(index, 1);
    this.render();
    Dashboard.update();
    showToast("Tugas berhasil dihapus.", "success");

    // Bila centang atau prioritas tugas ini masih sinkron, hapus antre
    // sesudahnya supaya updateDoc tidak menabrak dokumen yang sudah
    // terhapus. Tugas sementara antre sesudah addDoc-nya.
    const sync = (async () => {
      if (toggleEntry) await toggleEntry.chain;
      if (priorityEntry) await priorityEntry.chain;
      const realId = await waitForRealId(currentId);
      if (!realId) {
        // Tugasnya gagal dibuat di server dan sudah hilang dari daftar,
        // jadi keadaan akhir sesuai maksud hapus ini.
        return true;
      }
      await deleteDoc(doc(db, "tasks", realId));
      return true;
    })().catch((error) => {
      if (!isSessionCurrent(captured)) return false;
      console.error("Failed to delete task:", error);
      pendingDeletes.delete(resolveTaskId(currentId));
      pendingDeletes.delete(currentId);
      // Keadaan yang kembali adalah keadaan terkonfirmasi server, bukan
      // keadaan optimistis dari centang atau prioritas yang gagal sinkron.
      if (toggleEntry) {
        task.done = toggleEntry.serverDone;
        task.completedAt = toggleEntry.serverCompletedAt;
        applyContributionDiff(toggleEntry.currentContribution, toggleEntry.serverContribution);
        toggleEntry.currentContribution = cloneContribution(toggleEntry.serverContribution);
      }
      if (priorityEntry) {
        task.priority = priorityEntry.serverPriority;
        priorityEntry.currentPriority = priorityEntry.serverPriority;
      }
      if (!AppState.tasks.some(t => t.id === task.id)) {
        AppState.tasks.splice(Math.min(entry.index, AppState.tasks.length), 0, task);
      }
      this.render();
      Dashboard.update();
      showToast("Gagal menghapus tugas, tugasnya dikembalikan ke daftar.", "error");
      return false;
    });

    return sync;
  },

  updateFilterButtons() {
    const buttons = {
      all: document.getElementById("filterAll"),
      pending: document.getElementById("filterPending"),
      done: document.getElementById("filterDone")
    };
    Object.entries(buttons).forEach(([filter, btn]) => {
      if (btn) btn.setAttribute("aria-pressed", String(AppState.taskFilter === filter));
    });
  },

  // Sinkron dari URL, termasuk Back dan Forward: tanpa parameter
  // filter berarti Semua, supaya URL dan tampilan tidak berlawanan.
  getFilterFromURL() {
    const params = new URLSearchParams(window.location.search);
    const filter = params.get('filter');
    AppState.taskFilter = ['all', 'pending', 'done'].includes(filter)
      ? filter
      : 'all';
    this.updateFilterButtons();
    this.render();
  },

  setFilter(filter) {
    const safeFilter = ['all', 'pending', 'done'].includes(filter) ? filter : 'all';
    AppState.taskFilter = safeFilter;
    this.render();
    this.updateFilterButtons();

    // Filter bawaan tidak perlu parameter. Alamat selalu bentuk
    // bersih /tasks, tanpa parameter menu lain, dan replaceState
    // supaya ganti filter tidak menumpuk riwayat.
    const query = safeFilter === 'all' ? '' : `?filter=${safeFilter}`;
    window.history.replaceState(null, '', `/tasks${query}`);
  },

  render() {
    const list = document.getElementById("taskList");
    if (!list) return;

    let filteredTasks = AppState.tasks;
    if (AppState.taskFilter === "pending") filteredTasks = AppState.tasks.filter(t => !t.done);
    else if (AppState.taskFilter === "done") filteredTasks = AppState.tasks.filter(t => t.done);

    if (filteredTasks.length === 0) {
      list.innerHTML = `<li class="empty-state">Tidak ada tugas di filter ini. Tambah tugas baru lewat formulir di atas.</li>`;
      return;
    }

    list.innerHTML = filteredTasks.map(task => {
      let isMepet = false;
      let daysLeft = null;
      let showDaysLeft = false;

      if (task.deadline && !task.done) {
        daysLeft = daysUntilDeadline(task.deadline);
        if (daysLeft != null && daysLeft <= 3) {
          isMepet = true;
          showDaysLeft = true;
        }
      }

      const priorityColor = this.getPriorityColor(task.priority || "medium");
      const priorityLabel = this.getPriorityLabel(task.priority || "medium");
      const safeId = escapeHtml(task.id);
      const safeTitle = escapeHtml(task.title);

      return `
        <li class="task-row p-3 ${task.done ? "is-done" : ""}">
          <div class="flex flex-wrap items-start gap-1 sm:flex-nowrap sm:items-center sm:gap-3">
            <label class="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
              <input type="checkbox" ${task.done ? "checked" : ""} data-task-action="toggle" data-task-id="${safeId}" aria-label="Tandai tugas ${safeTitle} selesai" class="h-5 w-5 shrink-0 cursor-pointer">
            </label>
            <div class="min-w-0 flex-1">
              <div class="flex flex-col items-start gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
                <p class="task-title min-w-0 max-w-full ${task.done ? "is-done" : "font-medium"}" title="${safeTitle}">${safeTitle}</p>
                <span class="chip ${priorityColor}">Prioritas ${priorityLabel.toLowerCase()}</span>
              </div>
              ${task.deadline ? `
                <div class="mt-1 flex flex-wrap items-center gap-2">
                  <p class="text-xs ${isMepet ? "text-danger font-bold" : "text-muted"}">
                    <i class="fa-regular fa-clock" aria-hidden="true"></i> ${escapeHtml(task.deadline)}
                  </p>
                  ${showDaysLeft ? `
                    <p class="text-xs ${daysLeft === 0 ? "text-danger font-bold" : daysLeft === 1 ? "text-warning font-semibold" : "text-warning"}">
                      ${daysLeft < 0 ? "Terlewat" : daysLeft === 0 ? "HARI INI!" : daysLeft === 1 ? "Besok" : `Sisa ${daysLeft} hari`}
                    </p>
                  ` : ""}
                </div>
              ` : ""}
            </div>
            <div class="flex w-full shrink-0 justify-end gap-1 sm:w-auto">
              ${!task.done ? `
                <div class="priority-menu-wrap relative">
                  <button type="button" class="icon-btn" title="Ubah prioritas" aria-label="Ubah prioritas tugas ${safeTitle}" aria-haspopup="true" aria-expanded="false" data-priority-toggle data-task-id="${safeId}">
                    <i class="fa-solid fa-flag" aria-hidden="true"></i>
                  </button>
                  <div class="priority-menu absolute right-0 top-full z-10 mt-1 hidden min-w-[140px] overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-[var(--shadow-pop)]">
                    <button type="button" data-task-action="priority" data-task-id="${safeId}" data-priority="high" class="dropdown-item text-sm font-semibold text-danger">Prioritas tinggi</button>
                    <button type="button" data-task-action="priority" data-task-id="${safeId}" data-priority="medium" class="dropdown-item text-sm font-semibold text-warning">Prioritas sedang</button>
                    <button type="button" data-task-action="priority" data-task-id="${safeId}" data-priority="low" class="dropdown-item text-sm font-semibold text-primary">Prioritas rendah</button>
                  </div>
                </div>
                <button type="button" data-task-action="reminder" data-task-id="${safeId}" class="icon-btn" title="Atur pengingat" aria-label="Atur pengingat tugas ${safeTitle}">
                  <i class="fa-solid fa-bell" aria-hidden="true"></i>
                </button>
              ` : ""}
              <button type="button" data-task-action="delete" data-task-id="${safeId}" class="icon-btn danger" title="Hapus tugas" aria-label="Hapus tugas ${safeTitle}">
                <i class="fa-solid fa-trash" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </li>
      `;
    }).join("");

    // Judul dan ID tidak pernah masuk konteks kode: listener membaca
    // data-* dan mengambil judul dari AppState.
    if (typeof list.querySelectorAll === "function") {
      ensurePriorityMenuListeners();
      list.querySelectorAll("[data-priority-toggle]").forEach((toggle) => {
        toggle.addEventListener("click", (e) => {
          e.stopPropagation();
          const wrap = toggle.closest(".priority-menu-wrap");
          const menu = wrap?.querySelector(".priority-menu");
          if (!menu) return;
          const willOpen = menu.classList.contains("hidden");
          closePriorityMenus(wrap);
          menu.classList.toggle("hidden", !willOpen);
          toggle.setAttribute("aria-expanded", String(willOpen));
        });
      });
      list.querySelectorAll("[data-task-action]").forEach((el) => {
        const action = el.dataset.taskAction;
        const taskId = el.dataset.taskId;
        if (action === "toggle") {
          el.addEventListener("change", () => this.toggle(taskId));
        } else if (action === "priority") {
          el.addEventListener("click", () => {
            this.updatePriority(taskId, el.dataset.priority);
            list.querySelector(`[data-priority-toggle][data-task-id="${CSS.escape(taskId)}"]`)
              ?.focus({ preventScroll: true });
          });
        } else if (action === "delete") {
          el.addEventListener("click", () => this.confirmDelete(taskId));
        } else if (action === "reminder") {
          el.addEventListener("click", async () => {
            const task = findTask(taskId);
            if (!task || typeof window.showReminderModal !== "function") return;
            const realId = await waitForRealId(task.id);
            if (!realId) return;
            const current = findTask(realId);
            if (current) window.showReminderModal(current.id, current.title);
          });
        }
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
