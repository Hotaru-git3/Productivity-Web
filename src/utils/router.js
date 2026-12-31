// Routing bersih Co-Dash: satu alamat per menu, misalnya /settings.
// Hash lama seperti /#settings tetap diterima sekali lalu dirapikan
// ke alamat bersih dengan replaceState, tanpa entri riwayat dobel
// dan tanpa lompatan anchor browser.

export const VALID_TABS = [
  "dashboard",
  "routines",
  "tasks",
  "notes",
  "capture",
  "tools",
  "settings",
];

const VALID_FILTERS = ["all", "pending", "done"];
const MAX_SEARCH_LENGTH = 200;

function cleanTab(value) {
  const tab = String(value || "").trim().toLowerCase();
  return VALID_TABS.includes(tab) ? tab : null;
}

// Parameter hanya dipertahankan di menu yang relevan. Nilai tidak
// valid jatuh ke bawaan, parameter asing dibuang seluruhnya supaya
// alamat tidak bisa menyusupkan keadaan atau markup ke aplikasi.
export function sanitizeRouteParams(tab, params) {
  const clean = new URLSearchParams();
  if (tab === "notes") {
    const search = String(params.get("search") || "").slice(0, MAX_SEARCH_LENGTH);
    if (search) clean.set("search", search);
  }
  if (tab === "tasks") {
    const filter = params.get("filter");
    if (VALID_FILTERS.includes(filter) && filter !== "all") {
      clean.set("filter", filter);
    }
  }
  return clean;
}

export function buildRoute(tab, params = new URLSearchParams()) {
  const safeTab = cleanTab(tab) || "dashboard";
  const clean = sanitizeRouteParams(safeTab, params);
  const query = clean.toString();
  return `/${safeTab}${query ? `?${query}` : ""}`;
}

// Hash lama bisa berbentuk #settings, #tasks?filter=done, atau
// #/settings. Yang tidak berbentuk menu dikenal diabaikan.
function parseLegacyHash(hash) {
  const raw = String(hash || "").replace(/^#\/?/, "");
  if (!raw) return null;
  const [tabPart, queryPart = ""] = raw.split("?", 2);
  const tab = cleanTab(tabPart.replace(/\/+$/, ""));
  if (!tab) return null;
  return { tab, params: new URLSearchParams(queryPart) };
}

export function parseRoute(input) {
  const url = input instanceof URL
    ? input
    : new URL(String(input || "/"), "http://codash.local");

  let pathname = url.pathname || "/";
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    pathname = "/";
  }
  const segment = pathname.replace(/^\/+|\/+$/g, "").toLowerCase();
  const pathTab = segment && !segment.includes("/") ? cleanTab(segment) : null;
  // Hash lama hanya dihormati di akar. Alamat bersih yang tidak
  // dikenal jatuh ke Dashboard, hash sisa tidak menghidupkannya.
  const legacy = segment === "" ? parseLegacyHash(url.hash) : null;

  // Alamat bersih yang valid menang atas hash sisa. Akar dan alamat
  // tidak dikenal memakai hash lama bila ada, selain itu Dashboard.
  const tab = pathTab || legacy?.tab || "dashboard";

  const params = new URLSearchParams(url.search);
  if (legacy && !pathTab) {
    for (const [key, value] of legacy.params) params.set(key, value);
  }

  const canonical = buildRoute(tab, params);
  const current = `${url.pathname}${url.search}${url.hash}`;
  return {
    tab,
    params: sanitizeRouteParams(tab, params),
    canonical,
    isCanonical: current === canonical,
    usedLegacyHash: Boolean(legacy && !pathTab),
  };
}
