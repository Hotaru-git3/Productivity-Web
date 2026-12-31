import { AppState } from "./state";
import {
  todayKey, addDaysToKey, dateKeyFromValue, daysUntilDeadline,
  deadlineLabel, formatDateKeyId, isScheduledOnDay, routineStreak
} from "../utils/dateLocal";

export const Dashboard = {
  _framePending: false,

  // Update beruntun dalam satu frame disatukan jadi satu render pada
  // frame berikutnya. Render membaca AppState terbaru saat frame jalan,
  // jadi mutasi terakhir tidak pernah hilang.
  update() {
    if (this._framePending) return;
    this._framePending = true;
    const run = () => {
      this._framePending = false;
      this._updateNow();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else run();
  },

  // Render saat itu juga, untuk logout dan pengujian.
  flushUpdate() {
    this._framePending = false;
    this._updateNow();
  },

  _updateNow() {
    const pendingTasks = AppState.tasks.filter(t => !t.done);
    const doneTasks = AppState.tasks.filter(t => t.done);

    const elPending = document.getElementById("stat-pending-tasks");
    const elNotes = document.getElementById("stat-total-notes");
    const elDone = document.getElementById("stat-done-tasks");

    if (elPending) elPending.innerText = pendingTasks.length;
    if (elNotes) elNotes.innerText = AppState.notes.length;
    if (elDone) elDone.innerText = doneTasks.length;

    this.renderUpNext(pendingTasks);
    this.renderChart(pendingTasks.length, doneTasks.length);
    this.renderHeatmap();
    this.updateMiniStats();
    this.updateRoutineWidget();
  },

  // Di dalam object Dashboard, tambahkan method ini:

  bindSwitchTabButtons(container) {
    if (!container || typeof container.querySelectorAll !== "function") return;
    container.querySelectorAll("[data-switch-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        window.app?.switchTab(button.dataset.switchTab);
      });
    });
  },

  renderUpNext(pendingTasks) {
  const list = document.getElementById("upNextList");
  if (!list) return;

  // Filter task yang punya deadline, urutkan dari terdekat
  const withDeadline = pendingTasks
    .filter(t => t.deadline)
    .sort((a, b) => new Date(a.deadline) - new Date(b.deadline))
    .slice(0, 5); // Maksimal 5 tugas

  if (withDeadline.length === 0) {
    list.innerHTML = `
      <li class="empty-state">
        Tidak ada deadline yang mendekat. Tambah tugas baru dari menu Tugas kalau ada.
      </li>
    `;
    return;
  }

  list.innerHTML = withDeadline.map(t => {
    const daysLeft = daysUntilDeadline(t.deadline);
    const label = deadlineLabel(daysLeft);
    const colorClass = daysLeft <= 1 ? 'chip-danger'
      : daysLeft <= 5 ? 'chip-warning' : 'chip-accent';
    const formattedDate = formatDateKeyId(dateKeyFromValue(t.deadline));

    return `
      <li class="clickable-row flex items-center gap-1 rounded-2xl border border-line bg-surface p-2 sm:gap-2 sm:p-3">
        <button type="button" class="deadline-check" data-complete-task="${escapeHtml(t.id)}"
          aria-label="Tandai selesai: ${escapeHtml(t.title)}" title="Tandai selesai">
          <span class="deadline-check-circle" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
        </button>
        <div class="flex-1 min-w-0">
          <p class="font-medium text-sm truncate">${escapeHtml(t.title)}</p>
          <p class="text-xs text-muted dark:text-muted mt-0.5">
            <i class="fa-regular fa-calendar mr-1" aria-hidden="true"></i> ${formattedDate}
          </p>
        </div>
        <span class="chip ${colorClass} flex-none">${label}</span>
      </li>
    `;
  }).join("");

  // Shortcut centang memakai jalur toggle yang sama dengan menu Tugas.
  // Listener dipasang di sini, bukan handler inline, supaya id tugas tidak
  // pernah masuk ke konteks kode. window.taskManager menghindari circular
  // import Dashboard dan TaskManager.
  list.querySelectorAll("[data-complete-task]").forEach((button) => {
    button.addEventListener("click", () => {
      window.taskManager?.toggle(button.dataset.completeTask);
    });
  });
},

  renderChart(pending, done) {
  const container = document.getElementById("taskChart");
  if (!container) return;

  const total = done + pending;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const doneWidth = total > 0 ? (done / total) * 100 : 0;
  const pendingWidth = total > 0 ? (pending / total) * 100 : 0;

  if (total === 0) {
    container.innerHTML = `
      <p class="text-2xl font-extrabold tracking-tight">Belum ada tugas</p>
      <p class="mt-1 text-sm text-muted">Tambahkan tugas pertamamu, progresnya akan tampil di sini.</p>
      <p class="mt-2 text-sm text-muted">${done} dari ${total} tugas sudah tuntas${pending > 0 ? `, ${pending} masih menunggu` : ""}.</p>
    <div class="task-stack mt-2" role="img" aria-label="Belum ada tugas"></div>
      <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span class="inline-flex items-center gap-2"><span class="legend-dot legend-dot-done" aria-hidden="true"></span>Selesai: 0 tugas</span>
        <span class="inline-flex items-center gap-2"><span class="legend-dot legend-dot-pending" aria-hidden="true"></span>Belum selesai: 0 tugas</span>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <p class="flex flex-wrap items-baseline gap-x-2">
      <span class="text-5xl font-extrabold tracking-tight">${percent}%</span>
      <span class="text-sm font-medium text-muted">tugas selesai</span>
    </p>
    <p class="mt-2 text-sm text-muted">${done} dari ${total} tugas sudah tuntas${pending > 0 ? `, ${pending} masih menunggu` : ""}.</p>
    <div class="task-stack mt-2" role="img"
      aria-label="Progres tugas: ${done} dari ${total} tugas selesai, ${pending} belum selesai">
      <div class="task-stack-done" data-stack-width="${doneWidth}" style="width: 0%"></div>
      <div class="task-stack-pending" data-stack-width="${pendingWidth}" style="width: 0%"></div>
    </div>
    <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
      <span class="inline-flex items-center gap-2"><span class="legend-dot legend-dot-done" aria-hidden="true"></span>Selesai: <strong>${done} tugas</strong></span>
      <span class="inline-flex items-center gap-2"><span class="legend-dot legend-dot-pending" aria-hidden="true"></span>Belum selesai: <strong>${pending} tugas</strong></span>
    </div>
    <p class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-xs text-muted"><span>Total ${total} tugas tercatat</span><span>${100 - percent}% belum selesai</span></p>
  `;

  // Lebar bar dianimasikan dari nol; reduced-motion mematikannya lewat CSS global.
  requestAnimationFrame(() => {
    container.querySelectorAll("[data-stack-width]").forEach((segment) => {
      segment.style.width = `${segment.dataset.stackWidth}%`;
    });
  });
},

  renderHeatmap() {
  const grid = document.getElementById("heatmapGrid");
  if (!grid) return;
  grid.innerHTML = "";

  const today = todayKey();
  for (let i = 29; i >= 0; i--) {
    const dateStr = addDaysToKey(today, -i);
    const d = new Date(`${dateStr}T00:00:00`);
    const count = AppState.activityLog[dateStr] || 0;

    let colorClass = "heat-0";
    if (count >= 1 && count <= 2) colorClass = "heat-1";
    else if (count >= 3 && count <= 4) colorClass = "heat-2";
    else if (count >= 5) colorClass = "heat-3";

    const box = document.createElement("button");
    box.type = "button";
    box.className = `heat-cell ${colorClass}`;
    const label = `${d.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })}: ${count} aktivitas`;
    box.setAttribute("aria-label", label);
    box.title = label;
    box.addEventListener("click", (e) => {
      e.stopPropagation();
      this.showHeatmapDetail(dateStr, count, box);
    });

    grid.appendChild(box);
  }
},

showHeatmapDetail(dateStr, count, targetBox) {
  document.getElementById("heatmap-tooltip")?.remove();

  const tooltip = document.createElement("div");
  tooltip.id = "heatmap-tooltip";
  tooltip.className = "fixed z-50 px-3 py-2 text-xs pointer-events-none animate-fade-in";
  tooltip.setAttribute("role", "status");
  const strong = document.createElement("strong");
  strong.textContent = dateStr;
  const detail = document.createElement("div");
  detail.className = "mt-1 text-[11px] opacity-80";
  detail.textContent = count === 0 ? "Tidak ada aktivitas" : `${count} aktivitas`;
  tooltip.append(strong, document.createElement("br"), detail);
  document.body.appendChild(tooltip);

  // Clamp penuh ke viewport: tepi kiri, kanan, dan atas tidak kepotong.
  const rect = targetBox.getBoundingClientRect();
  const tipRect = tooltip.getBoundingClientRect();
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - tipRect.width - margin);
  const left = Math.min(
    Math.max(rect.left + rect.width / 2 - tipRect.width / 2, margin),
    maxLeft
  );
  let top = rect.top - tipRect.height - margin;
  if (top < margin) top = rect.bottom + margin;
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;

  const dismiss = () => {
    tooltip.remove();
    document.removeEventListener("click", dismiss);
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e) => { if (e.key === "Escape") dismiss(); };
  document.addEventListener("click", dismiss);
  document.addEventListener("keydown", onKey);
  setTimeout(dismiss, 2500);
},

  updateMiniStats() {
    const streakCount = document.getElementById("streakCount");
    const todayTasksDone = document.getElementById("todayTasksDone");

    if (streakCount) {
      streakCount.innerText = this.getStreak();
    }

    if (todayTasksDone) {
      const today = todayKey();
      const completedToday = AppState.tasks.filter(t => {
        if (!t.done || !t.completedAt) return false;
        return dateKeyFromValue(t.completedAt) === today;
      });
      todayTasksDone.innerText = completedToday.length;
    }
  },

  getStreak() {
    let streak = 0;
    const today = todayKey();
    for (let i = 0; i < 365; i++) {
      const dateStr = addDaysToKey(today, -i);
      if (AppState.activityLog[dateStr] > 0) streak++;
      else if (i > 0) break;
    }
    return streak;
  },

  updateRoutineWidget() {
    const container = document.getElementById("routineWidget");
    if (!container) return;

    const routines = AppState.routines || [];
    const today = todayKey();

    const todayRoutines = routines
      .filter(r => isScheduledOnDay(r.days))
      .sort((a, b) => String(a.startTime || "99:99").localeCompare(String(b.startTime || "99:99")));

    const completedToday = todayRoutines.filter(r => r.history?.[today]).length;
    const totalToday = todayRoutines.length;
    const percent = totalToday > 0 ? Math.round((completedToday / totalToday) * 100) : 0;

    if (totalToday === 0) {
      container.innerHTML = `
        <div class="card h-full p-5">
          <div class="mb-3 flex items-center justify-between gap-3">
            <h3 class="min-w-0 font-bold">Rutinitas hari ini</h3>
            <button type="button" data-switch-tab="routines" class="min-h-[44px] shrink-0 whitespace-nowrap px-2 text-sm font-semibold text-primary hover:underline">Atur</button>
          </div>
          <div class="empty-state">Belum ada rutinitas untuk hari ini. Tambahkan dari menu Rutinitas.</div>
        </div>
      `;
      this.bindSwitchTabButtons(container);
      return;
    }

    // Ambil rutinitas yang belum selesai hari ini (maks 3)
const upcoming = todayRoutines.filter(r => !r.history?.[today]).slice(0, 3);

let upcomingHtml = '';
if (upcoming.length > 0) {
  upcomingHtml = `
  <div class="grid grid-cols-1 gap-3 ${upcoming.length === 2 ? 'sm:grid-cols-2' : upcoming.length >= 3 ? 'sm:grid-cols-2 lg:grid-cols-3' : ''}">
    ${upcoming.map(r => `
      <button type="button" class="clickable-row w-full rounded-2xl border border-line bg-surface p-3 text-left"
        data-switch-tab="routines">
        <div class="flex items-start gap-2">
          <span class="shrink-0 text-xl" aria-hidden="true">${escapeHtml(r.icon || '📌')}</span>
          <div class="flex-1 min-w-0">
            <p class="truncate text-sm font-medium">${escapeHtml(r.title)}</p>
            <p class="text-xs text-muted mt-0.5">
              <i class="fa-regular fa-clock" aria-hidden="true"></i> ${escapeHtml(r.startTime || '??:??')} - ${escapeHtml(r.endTime || '??:??')}
            </p>
            ${routineStreak(r.history, r.days) > 0 ? `<p class="mt-0.5 text-xs font-medium text-warning"><i class="fa-solid fa-fire" aria-hidden="true"></i> ${escapeHtml(routineStreak(r.history, r.days))} hari beruntun</p>` : ''}
          </div>
        </div>
      </button>
    `).join('')}
  </div>
`;
} else if (percent < 100) {
  upcomingHtml = '';
} else {
  upcomingHtml = '';
}

    container.innerHTML = `
  <div class="card h-full p-5">
    <div class="mb-3 flex items-center justify-between gap-3">
      <h3 class="min-w-0 font-bold">Rutinitas hari ini</h3>
      <span class="chip chip-accent">${completedToday} dari ${totalToday} selesai</span>
    </div>
    <div class="progress-track" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100" aria-label="Progres rutinitas hari ini">
      <div class="progress-fill" style="width: ${percent}%"></div>
    </div>
    <p class="mb-4 mt-2 text-xs text-muted">
      ${percent === 100 ? "Semua rutinitas hari ini selesai." : `Masih ada ${totalToday - completedToday} rutinitas lagi hari ini.`}
    </p>

    <!-- Preview grid 2 kolom (rutinitas belum selesai) -->
    ${upcomingHtml}

    <!-- Link ke semua rutinitas -->
    <button type="button" data-switch-tab="routines"
      class="mt-2 min-h-[44px] w-full text-center text-sm font-semibold text-primary hover:underline">
      Lihat semua rutinitas
    </button>
  </div>
`;
    this.bindSwitchTabButtons(container);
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