// Pola fokus modal bersama, mengikuti pop up target fokus yang sudah
// benar: fokus awal masuk ke modal, Tab terkurung di dalam, Escape
// menutup lewat callback pemilik modal, dan fokus kembali ke pemicu
// (atau elemen cadangan bila pemicu sudah hilang atau tersembunyi).

const stack = [];

function focusableIn(modal) {
  return [...modal.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter((el) => el.getClientRects().length > 0);
}

function resolveTarget(target, modal) {
  if (!target) return null;
  if (typeof target === "string") {
    return (modal && modal.querySelector(target)) || document.querySelector(target);
  }
  return target;
}

function isUsableFocusTarget(el) {
  return Boolean(
    el &&
    el !== document.body &&
    el.isConnected &&
    typeof el.focus === "function" &&
    el.getClientRects().length > 0
  );
}

export function activateModalFocus(modal, options = {}) {
  if (!modal) return;
  // Modal yang sama dibuka lagi: entri lama dilepas tanpa mengembalikan
  // fokus, supaya listener tidak menumpuk dan pemicu awal tetap tercatat.
  const existingIndex = stack.findIndex((entry) => entry.modal === modal);
  let previousFocus = document.activeElement;
  if (existingIndex !== -1) {
    previousFocus = stack[existingIndex].previousFocus;
    document.removeEventListener("keydown", stack[existingIndex].handler, true);
    stack.splice(existingIndex, 1);
  }

  const entry = {
    modal,
    previousFocus,
    fallbackFocus: options.fallbackFocus || null,
    handler: null,
  };
  entry.handler = (event) => {
    if (stack[stack.length - 1] !== entry) return;
    if (event.key === "Escape") {
      if (typeof options.onEscape === "function") {
        event.preventDefault();
        event.stopPropagation();
        options.onEscape();
      }
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = focusableIn(modal);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (!modal.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus({ preventScroll: true });
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  };
  stack.push(entry);
  document.addEventListener("keydown", entry.handler, true);

  const initial = resolveTarget(options.initialFocus, modal) || focusableIn(modal)[0];
  if (initial) {
    initial.focus({ preventScroll: true });
  } else {
    if (!modal.hasAttribute("tabindex")) modal.setAttribute("tabindex", "-1");
    modal.focus({ preventScroll: true });
  }
}

export function deactivateModalFocus(modal, { restoreFocus = true } = {}) {
  if (!modal) return;
  const index = stack.findIndex((entry) => entry.modal === modal);
  if (index === -1) return;
  const [entry] = stack.splice(index, 1);
  document.removeEventListener("keydown", entry.handler, true);
  if (!restoreFocus) return;
  const target = isUsableFocusTarget(entry.previousFocus)
    ? entry.previousFocus
    : resolveTarget(entry.fallbackFocus, null);
  if (isUsableFocusTarget(target)) target.focus({ preventScroll: true });
}

export function isAnyModalOpen() {
  if (stack.length > 0) return true;
  return Boolean(document.querySelector(
    ".modal-backdrop:not(.hidden), #focusTargetModal, #profileModal"
  ));
}
