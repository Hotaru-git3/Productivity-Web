// Escape teks untuk konteks HTML dan atribut. Dipakai untuk data dari
// pengguna, API, dan respons AI sebelum masuk innerHTML.
export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}
