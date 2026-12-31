let toastContainer = null;

const MAX_VISIBLE_TOASTS = 3;

export function initToast() {
  toastContainer = document.getElementById("toastContainer");
  if (!toastContainer) {
    toastContainer = document.createElement("div");
    toastContainer.id = "toastContainer";
    toastContainer.className = "fixed bottom-5 right-5 z-50 flex flex-col gap-2";
    toastContainer.setAttribute("aria-live", "polite");
    document.body.appendChild(toastContainer);
  }
}

export function escapeToastHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncateTitle(title, maxLength = 60) {
  const text = String(title ?? "").trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3).trimEnd()}...`;
}

function closeToast(toast, immediate = false) {
  if (!toast || toast.dataset.closing === "true") return;
  toast.dataset.closing = "true";
  if (toast._timeoutId) clearTimeout(toast._timeoutId);
  if (immediate) {
    toast.remove();
    return;
  }
  toast.style.opacity = "0";
  toast.style.transition = "opacity 0.25s ease";
  setTimeout(() => toast.remove(), 250);
}

// Jaga tumpukan: maksimal 3 toast terlihat, yang paling lama ditutup dulu.
function trimToastStack() {
  if (!toastContainer) return;
  const visible = [...toastContainer.children].filter(
    (child) => child.dataset.closing !== "true"
  );
  while (visible.length >= MAX_VISIBLE_TOASTS) {
    closeToast(visible.shift(), true);
  }
}

function buildToast({ variant, icon, title, message, messageHtml, duration, action }) {
  if (!toastContainer) initToast();
  trimToastStack();

  const toast = document.createElement("div");
  toast.className = `toast toast-${variant} animate-slide-in-right`;
  toast.setAttribute("role", variant === "error" ? "alert" : "status");

  const bodyHtml = messageHtml ?? `<p class="mt-0.5 text-sm text-muted">${escapeToastHtml(message)}</p>`;
  toast.innerHTML = `
    <span class="toast-icon"><i class="fa-solid ${icon}" aria-hidden="true"></i></span>
    <div class="min-w-0 flex-1">
      <p class="text-sm font-bold">${escapeToastHtml(title)}</p>
      ${bodyHtml}
      ${action ? `<button type="button" class="toast-action mt-1 inline-flex min-h-[44px] items-center px-1 text-sm font-semibold text-primary hover:underline">${escapeToastHtml(action.label)}</button>` : ""}
    </div>
    <button type="button" class="icon-btn toast-close -mr-1 shrink-0" aria-label="Tutup notifikasi">
      <i class="fa-solid fa-xmark" aria-hidden="true"></i>
    </button>
  `;

  toastContainer.appendChild(toast);

  toast._timeoutId = setTimeout(() => closeToast(toast), duration);
  toast.querySelector(".toast-close").addEventListener("click", () => closeToast(toast));
  if (action) {
    toast.querySelector(".toast-action").addEventListener("click", () => {
      closeToast(toast);
      action.onClick?.();
    });
  }

  return toast;
}

export function showToast(message, type = "success", duration = 3000) {
  const config = {
    success: { icon: "fa-circle-check", title: "Berhasil" },
    error: { icon: "fa-circle-exclamation", title: "Gagal" },
    warning: { icon: "fa-triangle-exclamation", title: "Peringatan" },
    info: { icon: "fa-circle-info", title: "Info" },
    celebration: { icon: "fa-circle-check", title: "Berhasil" }
  };
  const selected = config[type] || config.success;
  return buildToast({
    variant: type === "celebration" ? "success" : type,
    icon: selected.icon,
    title: selected.title,
    message,
    duration
  });
}

// Toast khusus untuk tugas selesai
export function showTaskCompleteToast(taskTitle) {
  return buildToast({
    variant: "success",
    icon: "fa-check-double",
    title: "Tugas selesai",
    message: `"${truncateTitle(taskTitle)}" sudah ditandai selesai.`,
    duration: 4000
  });
}

const DEADLINE_LABELS = {
  overdue: "terlewat",
  "h-0": "hari ini",
  "h-1": "besok"
};

// items sudah terurut paling mendesak dulu: { title, type } dengan
// type overdue, h-0, atau h-1. Mengembalikan teks ringkasan yang sama
// untuk toast dan notifikasi browser.
export function buildDeadlineSummary(items) {
  const urgent = items[0];
  const variant = urgent.type === "h-1" ? "warning" : "error";
  const icon = urgent.type === "h-1" ? "fa-clock" : "fa-circle-exclamation";

  if (items.length === 1) {
    const titles = {
      overdue: "Tugas terlewat",
      "h-0": "Deadline hari ini",
      "h-1": "Deadline mendekat"
    };
    const details = {
      overdue: "Sudah melewati deadline. Segera selesaikan.",
      "h-0": "Deadline-nya hari ini. Selesaikan hari ini.",
      "h-1": "Deadline-nya besok. Kerjakan mulai sekarang."
    };
    return {
      variant,
      icon,
      title: titles[urgent.type],
      body: `"${truncateTitle(urgent.title)}". ${details[urgent.type]}`,
      duration: 6000
    };
  }

  const shown = items.slice(0, 3);
  const rest = items.length - shown.length;
  const lines = shown.map(
    (item) => `"${truncateTitle(item.title, 48)}" (${DEADLINE_LABELS[item.type]})`
  );
  if (rest > 0) lines.push(`+${rest} tugas lainnya`);

  const urgencyNote =
    urgent.type === "overdue"
      ? ", ada yang sudah terlewat"
      : urgent.type === "h-0"
        ? ", ada yang deadline hari ini"
        : "";

  return {
    variant,
    icon,
    title: `${items.length} deadline dekat${urgencyNote}`,
    body: lines.join("\n"),
    lines,
    duration: 8000
  };
}

// Satu toast ringkasan untuk semua deadline pada satu putaran cek.
export function showDeadlineSummaryToast(items, onViewTasks) {
  if (!items.length) return null;
  const summary = buildDeadlineSummary(items);

  const messageHtml = summary.lines
    ? `<ul class="mt-0.5 space-y-0.5 text-sm text-muted">${summary.lines
        .map((line) => `<li class="truncate">${escapeToastHtml(line)}</li>`)
        .join("")}</ul>`
    : undefined;

  return buildToast({
    variant: summary.variant,
    icon: summary.icon,
    title: summary.title,
    message: summary.body,
    messageHtml,
    duration: summary.duration,
    action: onViewTasks ? { label: "Lihat tugas", onClick: onViewTasks } : null
  });
}

// Jalur lama satu tugas, dipertahankan untuk pemanggil yang masih ada.
export function showDeadlineToast(taskTitle, daysLeft, onViewTasks) {
  const type = daysLeft < 0 ? "overdue" : daysLeft === 0 ? "h-0" : "h-1";
  return showDeadlineSummaryToast([{ title: taskTitle, type }], onViewTasks);
}
