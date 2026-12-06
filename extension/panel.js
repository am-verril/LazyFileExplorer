// LazyFileExplorer side panel: the full tree (pins, expansion, reveal,
// navigation) inside Chrome's side panel, available on every tab including
// the new tab page and chrome:// pages. Files open in a real browser tab.
// All API calls go direct to the local server (same-origin policy does not
// apply here: this is an extension page with the localhost host permission).

const SERVER = 'http://127.0.0.1:8737';
const DEFAULT_PIN = 'C:/';

const state = {
  expanded: new Set(),
  activePath: null,
  pins: [],
  revealTarget: null,
  focusFirst: false,
  root: null,
};

const els = {
  pathInput: document.getElementById('path-input'),
  tree: document.getElementById('tree'),
  pinBox: document.getElementById('pin-box'),
  status: document.getElementById('status'),
  backBtn: document.getElementById('nav-back'),
  fwdBtn: document.getElementById('nav-fwd'),
};

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif']);

function extOf(name) {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

const VIDEO_EXT = new Set(['mp4', 'webm', 'ogg', 'ogv', 'm4v', 'mov', 'mp3', 'wav', 'm4a', 'flac', 'opus']);

function iconFor(entry) {
  if (entry.kind === 'directory') return state.expanded.has(entry.path) ? '\u{1F5C1}' : '\u{1F5C0}';
  const ext = extOf(entry.name);
  if (IMAGE_EXT.has(ext)) return '\u{1F5BC}';
  if (VIDEO_EXT.has(ext)) return '\u{1F3AC}';
  if (ext === 'pdf') return '\u{1F4D5}';
  return '\u{1F4C4}';
}

function apiUrl(route, path) {
  return SERVER + route + '?path=' + encodeURIComponent(path);
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setStatus(msg) {
  els.status.textContent = msg;
  els.status.hidden = false;
  clearTimeout(setStatus._t);
  setStatus._t = setTimeout(() => { els.status.hidden = true; }, 5000);
}

// ---------- API with offline cache ----------
// Folder listings are cached in chrome.storage.local so the tree keeps
// working (from cache) whenever the local server is unreachable — truly
// offline: no internet is involved anywhere, the server is 127.0.0.1.

async function apiSend(route, path) {
  let url = SERVER + route;
  if (path) url += '?path=' + encodeURIComponent(path);
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

const apiDrives = async () => {
  try {
    const data = await apiSend('/api/drives', null);
    cachePut('::drives', data);
    return data;
  } catch (e) {
    const cached = await cacheGet('::drives');
    if (cached) return cached;
    throw e;
  }
};

async function apiList(path) {
  try {
    const data = await apiSend('/api/list', path);
    cachePut(path, data);
    return data;
  } catch (e) {
    const cached = await cacheGet(path);
    if (cached) return cached;
    throw e;
  }
}

// ---------- Listing cache (chrome.storage.local) ----------

const CACHE_KEY = 'lfx-listing-cache';
const CACHE_MAX = 200; // folders kept — storage.local quota is 10 MB total

async function cachePut(path, data) {
  try {
    const cfg = await new Promise((resolve) =>
      chrome.storage.local.get({ [CACHE_KEY]: {} }, resolve));
    const cache = cfg[CACHE_KEY] || {};
    // Slim the listing: name/path/kind only. size/mtime bloat the cache
    // toward the 10 MB storage quota — and once the quota trips, ALL
    // writes to storage.local fail silently, including pin saves.
    const slim = {
      path: data.path,
      entries: (data.entries || []).map((e) => ({
        name: e.name, path: e.path, kind: e.kind,
      })),
    };
    cache[path] = { t: Date.now(), data: slim };
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX) {
      keys.sort((a, b) => cache[a].t - cache[b].t);
      for (const k of keys.slice(0, keys.length - CACHE_MAX)) delete cache[k];
    }
    await new Promise((resolve) =>
      chrome.storage.local.set({ [CACHE_KEY]: cache }, resolve));
  } catch (e) { /* cache is best-effort */ }
}

async function cacheGet(path) {
  try {
    const cfg = await new Promise((resolve) =>
      chrome.storage.local.get({ [CACHE_KEY]: {} }, resolve));
    const hit = cfg[CACHE_KEY] && cfg[CACHE_KEY][path];
    return hit ? hit.data : null;
  } catch (e) {
    return null;
  }
}

// ---------- Offline ----------

function showOffline() {
  setStatus('Server offline — click Reload to retry');
  els.tree.innerHTML = '';
  const box = document.createElement('div');
  box.id = 'offline';
  const p = document.createElement('p');
  p.textContent = 'The LazyFileExplorer server is not reachable (offline).';
  const retry = document.createElement('button');
  retry.id = 'retry';
  retry.textContent = 'Reload';
  retry.addEventListener('click', () => {
    state.root = null;
    renderTree();
  });
  box.appendChild(p);
  box.appendChild(retry);
  els.tree.appendChild(box);
}

// ---------- Sorting ----------

// Sort settings (persisted): field + direction, like Windows Explorer's
// sort menu. Applies client-side to every folder listing.
const SORTS = {
  name:  { label: 'Name',  cmp: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) },
  size:  { label: 'Size',  cmp: (a, b) => (a.size || 0) - (b.size || 0) },
  mtime: { label: 'Date modified', cmp: (a, b) => (a.mtime || 0) - (b.mtime || 0) },
  type:  { label: 'Type',  cmp: (a, b) => extOf(a.name).localeCompare(extOf(b.name)) },
};

const sort = {
  field: 'name',
  asc: true,
};

function loadSortPrefs() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ 'lfx-sort': { field: 'name', asc: true } }, (cfg) => {
      const s = cfg['lfx-sort'];
      if (s && SORTS[s.field]) {
        sort.field = s.field;
        sort.asc = s.asc !== false;
      }
      resolve();
    });
  });
}

function saveSortPrefs() {
  chrome.storage.local.set({ 'lfx-sort': { field: sort.field, asc: sort.asc } });
}

function sortEntries(entries) {
  // Folders always group before files, whatever the field/order —
  // like Windows Explorer's default grouping.
  const dir = sort.asc ? 1 : -1;
  const cmp = SORTS[sort.field].cmp;
  return entries.slice().sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    const c = cmp(a, b) * dir;
    if (c !== 0) return c;
    return a.name.localeCompare(b.name); // stable tiebreak
  });
}

// Re-sort the already-rendered tree IN PLACE: moving existing DOM nodes
// (appendChild re-parents without destroying) preserves the scroll
// position naturally — no rebuild, no clamp, no jump. Row metadata lives
// on the node (dataset.path/kind, .name text, sort key on dataset).
function resortTree() {
  const rowMeta = (row) => {
    const path = row.dataset.path || '';
    return {
      kind: row.dataset.kind,
      name: (row.querySelector('.name') || {}).textContent || path.split('/').pop(),
      size: Number(row.dataset.size || 0),
      mtime: Number(row.dataset.mtime || 0),
    };
  };
  const cmp = SORTS[sort.field].cmp;
  const dir = sort.asc ? 1 : -1;
  const order = (a, b) => {
    const ra = rowMeta(a), rb = rowMeta(b);
    if (ra.kind !== rb.kind) return ra.kind === 'directory' ? -1 : 1;
    const c = cmp(ra, rb) * dir;
    if (c !== 0) return c;
    return ra.name.localeCompare(rb.name);
  };
  // Re-sort every .children container and the pin box order stays as-is.
  const boxes = els.tree.querySelectorAll('.children');
  for (const box of boxes) {
    const rows = Array.from(box.children).filter((n) => n.classList && n.classList.contains('item'));
    for (const row of rows) box.appendChild(row); // keep others (err rows) in place
    rows.sort(order).forEach((row) => box.appendChild(row));
  }
}

// ---------- Tree ----------

let treeSeq = 0;

async function renderTree({ keepScroll = false } = {}) {
  const seq = ++treeSeq;
  const scrollTop = els.tree.scrollTop;
  // Remember which row was focused (and its old offset) so a sort re-render
  // can restore focus without the browser auto-scrolling to it.
  const focusedPath = document.activeElement && document.activeElement.dataset
    ? document.activeElement.dataset.path : null;
  els.tree.innerHTML = '';
  let roots;
  try {
    const data = await apiDrives();
    if (seq !== treeSeq) return;
    roots = data.drives.map((d) => ({ name: d.name, path: d.path, kind: 'directory' }));
  } catch (e) {
    // Try launching the server via the background worker, then retry.
    setStatus('Starting server\u2026');
    const up = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'lfx-ensure-server' }, (resp) => {
          resolve(!!(resp && resp.up));
        });
      } catch (e2) { resolve(false); }
    });
    if (!up) { if (seq === treeSeq) showOffline(); return; }
    try {
      const data = await apiDrives();
      if (seq !== treeSeq) return;
      roots = data.drives.map((d) => ({ name: d.name, path: d.path, kind: 'directory' }));
    } catch (e2) {
      if (seq === treeSeq) showOffline();
      return;
    }
  }
  if (seq !== treeSeq) return;

  state.root = roots;

  renderPinRows();
  await renderBookmarks();
  for (const rootEntry of roots) {
    await renderDir(rootEntry, els.tree, true);
    if (seq !== treeSeq) return;
  }

  if (state.revealTarget) {
    const t = els.tree.querySelector('.item[data-kind="directory"][data-path="' + CSS.escape(state.revealTarget) + '"]');
    if (t) {
      const treeRect = els.tree.getBoundingClientRect();
      const rowRect = t.getBoundingClientRect();
      els.tree.scrollTop += rowRect.top - treeRect.top;
      t.classList.add('active');
      t.focus({ preventScroll: true });
    }
    state.revealTarget = null;
  } else {
    // Restore scroll AFTER the tree is fully populated. Re-assert it on
    // the next frame too: rows rendering late (async folder fetches)
    // would otherwise clamp the position mid-render — the "clicking sort
    // makes it jump to the top" glitch.
    els.tree.scrollTop = scrollTop;
    requestAnimationFrame(() => {
      if (seq === treeSeq) els.tree.scrollTop = scrollTop;
    });
  }
  if (state.focusFirst) {
    state.focusFirst = false;
    const first = els.tree.querySelector('.item');
    if (first) first.focus({ preventScroll: true });
  }
  if (keepScroll && focusedPath) {
    const r = els.tree.querySelector('.item[data-path="' + CSS.escape(focusedPath) + '"]');
    if (r) r.focus({ preventScroll: true });
  }
}

async function renderDir(item, container, isRoot = false) {
  const isExpanded = isRoot || state.expanded.has(item.path);
  const row = document.createElement('div');
  row.className = 'item' + (state.activePath === item.path ? ' active' : '');
  row.tabIndex = -1;
  row.draggable = true;   // drag onto folder rows to move
  row.dataset.path = item.path;
  row.dataset.kind = 'directory';
  const arrow = isExpanded ? '\u25BC' : '\u25B6';
  const pinned = state.pins.indexOf(item.path) >= 0;
  row.innerHTML =
    `<span class="toggle">${isRoot ? '\u25CF' : arrow}</span>` +
    `<span class="icon">${iconFor(item)}</span>` +
    `<span class="name">${escapeHtml(item.name)}</span>` +
    `<span class="pin-btn${pinned ? ' pinned' : ''}" title="${pinned ? 'Unpin' : 'Pin this folder'}">\u{1F4CC}</span>`;
  row.title = item.path;
  row.addEventListener('click', (e) => {
    if (e.target.classList.contains('pin-btn')) {
      togglePin(item.path);
      return;
    }
    if (!isRoot) {
      if (state.expanded.has(item.path)) state.expanded.delete(item.path);
      else state.expanded.add(item.path);
      state.revealTarget = state.expanded.has(item.path) ? item.path : null;
      // Expanding a folder is a navigation: ← can come back to it.
      if (state.revealTarget) pushNav(item.path);
    }
    renderTree();
  });
  container.appendChild(row);

  if (isExpanded) {
    const childBox = document.createElement('div');
    childBox.className = 'children';
    container.appendChild(childBox);
    try {
      const data = await apiList(item.path);
      for (const child of sortEntries(data.entries)) {
        if (child.kind === 'directory') {
          await renderDir(child, childBox);
        } else {
          childBox.appendChild(makeFileRow(child));
        }
      }
    } catch (err) {
      const errRow = document.createElement('div');
      errRow.className = 'item err';
      errRow.textContent = 'Cannot read: ' + err.message;
      childBox.appendChild(errRow);
    }
  }
}

function makeFileRow(item) {
  const row = document.createElement('div');
  row.className = 'item' + (state.activePath === item.path ? ' active' : '');
  row.tabIndex = -1;
  row.draggable = true;   // drag onto folder rows to move
  row.dataset.path = item.path;
  row.dataset.kind = 'file';
  row.dataset.size = item.size || 0;
  row.dataset.mtime = item.mtime || 0;
  row.innerHTML =
    `<span class="toggle"></span>` +
    `<span class="icon">${iconFor(item)}</span>` +
    `<span class="name">${escapeHtml(item.name)}</span>`;
  row.title = item.path;
  // Single click previews the file in the page's overlay window; the
  // overlay's bar (and Enter / double-click) is what opens a real tab.
  row.addEventListener('click', () => {
    previewInPage(item);
    row.focus();
  });
  row.addEventListener('dblclick', () => openFileInTab(item));
  return row;
}

// ---------- File preview (overlay in the page, orchestrated via background) ----------

// The panel stays a pure tree: clicking a file asks the background to show
// the preview overlay in the current tab's page (large window next to this
// panel). The overlay's bar handles ←/→, Open, and ✕.
function previewInPage(item) {
  chrome.runtime.sendMessage({ type: 'lfx-preview', path: item.path, name: item.name });
}

// The overlay's ←/→ buttons (relayed by the background): find the
// next/previous file in the same folder and tell the overlay to show it.
async function stepPreview(dir, currentPath) {
  const folder = parentOf(currentPath);
  if (!folder) return;
  let entries;
  try {
    entries = (await apiList(folder)).entries;
  } catch (e) {
    return;
  }
  const files = entries.filter((e) => e.kind === 'file');
  const idx = files.findIndex((f) => f.path === currentPath);
  if (idx === -1) return;
  const next = files[idx + dir];
  if (next) chrome.runtime.sendMessage({ type: 'lfx-preview', path: next.path, name: next.name });
}

// ---------- Pins (shared with the injected sidebar via storage) ----------

function normalizePin(p) {
  if (typeof p !== 'string' || !p.trim()) return null;
  let s = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:$/.test(s)) s += '/';
  return s || null;
}

function mergeDefaultPin(raw) {
  const pins = [];
  for (const p of raw) {
    const n = normalizePin(p);
    if (n && n !== DEFAULT_PIN && !pins.includes(n)) pins.push(n);
  }
  return [DEFAULT_PIN, ...pins];
}

function loadPins() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ pins: [] }, (cfg) => {
      state.pins = mergeDefaultPin(cfg.pins || []);
      resolve();
    });
  });
}

async function savePins() {
  // Verify the write landed: storage.local has a quota, and set() fails
  // silently when exceeded — losing pins without any error.
  await new Promise((resolve) => {
    chrome.storage.local.set({ pins: state.pins }, () => {
      if (chrome.runtime.lastError) {
        setStatus('Could not save pins: ' + chrome.runtime.lastError.message);
      }
      resolve();
    });
  });
  // Read-back confirmation.
  const check = await new Promise((resolve) =>
    chrome.storage.local.get({ pins: null }, (cfg) => resolve(cfg.pins)));
  if (JSON.stringify(check) !== JSON.stringify(state.pins)) {
    setStatus('Pin save failed — storage quota? Try clearing the offline cache.');
  }
}

// ---------- Bookmarks (chrome.bookmarks) ----------
// Shown as a special section after the pins: the Chrome bookmarks tree,
// browsable like a drive. Folders expand in place; links open in a real
// tab on click. Virtual paths: bookmarks://<id>.

const BOOKMARKS_ROOT = 'bookmarks://';
const expandedBookmarks = new Set();

function renderBookmarks() {
  return new Promise((resolve) => {
    if (!chrome.bookmarks) { resolve(); return; }
    chrome.bookmarks.getTree((tree) => {
      const root = tree && tree[0];
      if (!root) { resolve(); return; }
      // Flatten: skip Chrome's fixed container nodes (Bookmarks bar,
      // Other bookmarks, Mobile bookmarks) — their children merge
      // directly under our single 'Bookmarks' section.
      const isChromeContainer = (n) => n.id === '1' || n.id === '2' || n.id === '3';
      renderFlatBookmarks(root, els.tree, isChromeContainer);
      resolve();
    });
  });
}

// One visible 'Bookmarks' row; below it, the merged children of every
// Chrome container (containers themselves are not rendered).
function renderFlatBookmarks(root, container, isChromeContainer) {
  const isOpen = expandedBookmarks.has(BOOKMARKS_ROOT + 'all');
  const row = document.createElement('div');
  row.className = 'item bookmarks-root';
  row.tabIndex = -1;
  row.dataset.path = BOOKMARKS_ROOT + 'all';
  row.dataset.kind = 'bookmark-folder';
  row.draggable = false;
  row.innerHTML =
    '<span class="toggle">' + (isOpen ? '\u25BC' : '\u25B6') + '</span>' +
    '<span class="icon">\u{1F516}</span>' +
    '<span class="name">Bookmarks</span>';
  row.title = 'Your Chrome bookmarks';
  row.addEventListener('click', () => {
    if (expandedBookmarks.has(row.dataset.path)) expandedBookmarks.delete(row.dataset.path);
    else expandedBookmarks.add(row.dataset.path);
    renderTree();
  });
  container.appendChild(row);

  // Gather all children across Chrome's containers, then render them.
  if (isOpen) {
    const childBox = document.createElement('div');
    childBox.className = 'children';
    container.appendChild(childBox);
    const gather = (node) => {
      if (!node.children) return;
      if (isChromeContainer(node)) {
        for (const child of node.children) gather(child);
        return;
      }
      // A real user folder: render it (recursively, with subfolders).
      renderBookmarkFolder(node, childBox);
    };
    for (const child of root.children) gather(child);
  }
}

// A bookmark folder the user created (nested to any depth).
function renderBookmarkFolder(node, container) {
  const row = document.createElement('div');
  const isOpen = expandedBookmarks.has(BOOKMARKS_ROOT + node.id);
  row.className = 'item';
  row.tabIndex = -1;
  row.dataset.path = BOOKMARKS_ROOT + node.id;
  row.dataset.kind = 'bookmark-folder';
  row.draggable = false;
  const name = node.title;
  row.innerHTML =
    '<span class="toggle">' + (isOpen ? '\u25BC' : '\u25B6') + '</span>' +
    '<span class="icon">\u{1F5C0}</span>' +
    '<span class="name">' + escapeHtml(name || 'Untitled') + '</span>';
  row.title = name || '';
  row.addEventListener('click', () => {
    if (expandedBookmarks.has(row.dataset.path)) expandedBookmarks.delete(row.dataset.path);
    else expandedBookmarks.add(row.dataset.path);
    renderTree();
  });
  container.appendChild(row);

  if (isOpen) {
    const childBox = document.createElement('div');
    childBox.className = 'children';
    container.appendChild(childBox);
    for (const child of node.children) {
      if (child.children) {
        renderBookmarkFolder(child, childBox);
      } else {
        childBox.appendChild(makeBookmarkLinkRow(child));
      }
    }
  }
}

function makeBookmarkLinkRow(node) {
  const row = document.createElement('div');
  row.className = 'item bookmark-link';
  row.tabIndex = -1;
  row.dataset.path = node.url || '';
  row.dataset.kind = 'bookmark-link';
  row.title = node.url || '';
  row.innerHTML =
    '<span class="toggle"></span>' +
    '<span class="icon">\u{1F517}</span>' +
    '<span class="name">' + escapeHtml(node.title || node.url || 'Untitled') + '</span>';
  row.addEventListener('click', () => {
    if (node.url) window.open(node.url, '_blank');
  });
  return row;
}

function renderPinRows() {
  els.pinBox.innerHTML = '';
  for (const pin of state.pins) {
    const name = pin.split('/').filter(Boolean).pop() || pin;
    const row = document.createElement('div');
    row.className = 'item pin-row';
    row.tabIndex = -1;
    row.dataset.path = pin;
    row.dataset.kind = 'pin';
    const locked = pin === DEFAULT_PIN;
    row.title = locked ? pin + ' — pinned by default' : pin;
    row.innerHTML =
      `<span class="toggle">\u{1F4CC}</span>` +
      `<span class="icon">\u{1F5C0}</span>` +
      `<span class="name">${escapeHtml(name)}</span>` +
      (locked ? '' : '<span class="pin-remove" title="Unpin">\u2715</span>');
    row.addEventListener('click', (e) => {
      if (e.target.classList.contains('pin-remove')) {
        togglePin(pin);
        return;
      }
      jumpTo(pin);
    });
    els.pinBox.appendChild(row);
  }
  if (state.pins.length > 0) {
    const sep = document.createElement('div');
    sep.className = 'sep';
    els.pinBox.appendChild(sep);
  }
}

async function togglePin(path) {
  const pin = normalizePin(path);
  if (!pin) return;
  if (pin === DEFAULT_PIN) {
    setStatus('C:/ is pinned by default');
    return;
  }
  const i = state.pins.indexOf(pin);
  if (i >= 0) {
    state.pins.splice(i, 1);
    setStatus('Unpinned');
  } else {
    state.pins.push(pin);
    setStatus('Pinned');
  }
  await savePins();
  renderPinRows();
}

// Pin changes from other windows/pages update this panel in place.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.pins) return;
  state.pins = mergeDefaultPin(changes.pins.newValue || []);
  renderPinRows();
});

// ---------- Navigation ----------

function parentOf(path) {
  const p = path.replace(/\/+$/, '');
  const i = p.lastIndexOf('/');
  if (i < 0) return null;
  if (i === 0) return '/';
  const parent = p.slice(0, i);
  if (parent.length === 2 && parent[1] === ':') return parent + '/';
  return parent;
}

function jumpTo(path, { skipHistory = false } = {}) {
  if (!skipHistory) pushNav(path);
  const chain = [];
  let cur = normalizePin(path) || path;
  while (cur) {
    chain.unshift(cur);
    cur = parentOf(cur);
  }
  const want = new Set(chain.flatMap((p) => {
    const noSlash = p.replace(/\/+$/, '');
    return p.endsWith('/') && p.length > 3 ? [p, noSlash] : [p];
  }));
  state.expanded = want;
  state.activePath = chain[chain.length - 1];
  state.revealTarget = state.activePath;
  renderTree();
}

let navHistory = [];
let navIdx = -1;

function pushNav(path) {
  if (navHistory[navIdx] === path) return;
  navHistory = navHistory.slice(0, navIdx + 1);
  navHistory.push(path);
  navIdx = navHistory.length - 1;
}

function goBack() {
  if (navIdx > 0) {
    navIdx--;
    goTo(navHistory[navIdx]);
  } else {
    const cur = state.activePath || DEFAULT_PIN;
    const parent = parentOf(cur);
    if (parent) jumpTo(parent);
  }
}

function goForward() {
  if (navIdx < navHistory.length - 1) {
    navIdx++;
    goTo(navHistory[navIdx]);
  }
}

// Navigate to a history entry without resetting the tree: ensure the
// target's ancestor chain is expanded (adding to what's already open),
// set it active, and scroll to it. Back/forward should feel like stepping
// through where you've been, not collapsing the world.
function goTo(path) {
  const chain = [];
  let cur = normalizePin(path) || path;
  while (cur) {
    chain.unshift(cur);
    cur = parentOf(cur);
  }
  for (const p of chain) state.expanded.add(p);
  state.activePath = chain[chain.length - 1];
  state.revealTarget = state.activePath;
  renderTree();
}

// ---------- Context menu: Open / Rename / Move / Delete / New ----------

const ctxMenu = document.getElementById('ctx-menu');
let ctxTarget = null; // { name, path, kind } of the right-clicked row
let clipPath = null;  // copied entry (Copy -> Paste within the panel)

// Right-click a tree row: full menu. Right-click empty tree space: only
// New Folder / New Text Document (created inside the active folder).
els.tree.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const row = e.target.closest('.item');
  if (row && row.dataset.path) {
    ctxTarget = { name: row.querySelector('.name').textContent, path: row.dataset.path, kind: row.dataset.kind };
    setCtxItemEnabled(true);
    row.classList.add('ctx-source');
  } else {
    ctxTarget = null;
    setCtxItemEnabled(false);
  }
  ctxMenu.hidden = false;
  const rect = ctxMenu.getBoundingClientRect();
  const x = Math.min(e.clientX, document.documentElement.clientWidth - rect.width - 4);
  const y = Math.min(e.clientY, document.documentElement.clientHeight - rect.height - 4);
  ctxMenu.style.left = x + 'px';
  ctxMenu.style.top = y + 'px';
});

function setCtxItemEnabled(onRow) {
  for (const id of ['ctx-open', 'ctx-reveal', 'ctx-copy', 'ctx-duplicate',
                    'ctx-rename', 'ctx-move', 'ctx-delete']) {
    const b = document.getElementById(id);
    if (b) b.hidden = !onRow;
  }
  // Paste needs a copied item on the internal clipboard.
  const paste = document.getElementById('ctx-paste');
  if (paste) paste.disabled = !clipPath;
}

function hideCtxMenu() {
  ctxMenu.hidden = true;
  els.tree.querySelectorAll('.ctx-source').forEach((r) => r.classList.remove('ctx-source'));
}

document.addEventListener('click', (e) => {
  if (!ctxMenu.hidden && !ctxMenu.contains(e.target)) hideCtxMenu();
});
ctxMenu.addEventListener('click', (e) => {
  e.stopPropagation();
});

// The folder that receives "New Folder"/"New Text": the right-clicked
// folder itself, the file's parent, or the active folder.
function targetParentFolder() {
  if (!ctxTarget) return state.activePath || DEFAULT_PIN;
  if (ctxTarget.kind === 'directory') return ctxTarget.path;
  return parentOf(ctxTarget.path) || DEFAULT_PIN;
}

document.getElementById('ctx-open').addEventListener('click', () => {
  hideCtxMenu();
  if (!ctxTarget) return;
  if (ctxTarget.kind === 'directory') jumpTo(ctxTarget.path);
  else if (ctxTarget.kind === 'file') {
    // Right-click Open skips the preview: PDFs/images open directly in a
    // Chrome tab; Office and other types launch their native app.
    chrome.runtime.sendMessage({ type: 'lfx-open', path: ctxTarget.path, name: ctxTarget.name });
  }
});

// Reveal in an Explorer window, item selected.
document.getElementById('ctx-reveal').addEventListener('click', () => {
  hideCtxMenu();
  if (!ctxTarget) return;
  fetch(SERVER + '/api/reveal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: ctxTarget.path }),
  }).catch(() => setStatus('Reveal failed'));
});

// Copy remembers the entry; Paste copies it into the target folder.
document.getElementById('ctx-copy').addEventListener('click', () => {
  hideCtxMenu();
  if (!ctxTarget) return;
  clipPath = ctxTarget.path;
  setStatus('Copied ' + ctxTarget.name);
  // Refresh the menu so Paste enables next time it opens.
});

document.getElementById('ctx-paste').addEventListener('click', async () => {
  hideCtxMenu();
  if (!clipPath) return;
  const dest = targetParentFolder();
  const name = clipPath.split('/').filter(Boolean).pop();
  const entry = await copyEntry(clipPath, dest);
  if (entry) setStatus('Pasted ' + name);
});

// Duplicate: copy beside the original (server auto-names "- Copy").
document.getElementById('ctx-duplicate').addEventListener('click', () => {
  hideCtxMenu();
  if (!ctxTarget) return;
  copyEntry(ctxTarget.path, parentOf(ctxTarget.path) || '')
    .then((ok) => { if (ok) setStatus('Duplicated ' + ctxTarget.name); });
});

async function copyEntry(srcPath, destFolder) {
  try {
    const res = await fetch(SERVER + '/api/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: srcPath, to: destFolder || undefined }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatus(data.error || 'Copy failed');
      return false;
    }
    // Refresh so the new copy appears — WITHOUT the reveal scroll: the
    // view stays exactly where it is (no jumping). The status line
    // confirms the action instead.
    const parent = parentOf(data.path) || destFolder;
    if (parent) state.expanded.add(parent);
    state.root = null;
    renderTree({ keepScroll: true });
    return true;
  } catch (e) {
    setStatus('Copy failed: ' + e.message);
    return false;
  }
}

document.getElementById('ctx-rename').addEventListener('click', async () => {
  hideCtxMenu();
  if (!ctxTarget) return;
  const newName = await showPrompt('Rename', 'New name:', ctxTarget.name);
  if (!newName || !newName.trim() || newName === ctxTarget.name) return;
  const dir = parentOf(ctxTarget.path) || '';
  const dest = dir.replace(/\/$/, '') + '/' + newName.trim();
  moveEntry(ctxTarget.path, dest, ctxTarget.name);
});

document.getElementById('ctx-move').addEventListener('click', async () => {
  hideCtxMenu();
  if (!ctxTarget) return;
  const dest = await showPrompt('Move to', 'Destination folder:', '');
  if (!dest || !dest.trim()) return;
  moveEntry(ctxTarget.path, dest.trim(), ctxTarget.name);
});

document.getElementById('ctx-delete').addEventListener('click', async () => {
  hideCtxMenu();
  if (!ctxTarget) return;
  const ok = await showConfirm('Delete', 'Delete "' + ctxTarget.name + '"? Goes to the Recycle Bin when available.');
  if (!ok) return;
  deleteEntry(ctxTarget.path, ctxTarget.name);
});

document.getElementById('ctx-newfolder').addEventListener('click', async () => {
  hideCtxMenu();
  const parent = targetParentFolder();
  const name = await showPrompt('New Folder', 'Folder name:', 'New folder');
  if (!name) return;
  createEntry(parent, name.trim(), 'folder');
});

document.getElementById('ctx-newtext').addEventListener('click', async () => {
  hideCtxMenu();
  const parent = targetParentFolder();
  const name = await showPrompt('New Text Document', 'File name:', 'New document.txt');
  if (!name) return;
  createEntry(parent, name.trim(), 'text');
});

async function moveEntry(srcPath, dest, name) {
  try {
    const res = await fetch(SERVER + '/api/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: srcPath, to: dest }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatus(data.error || 'Move failed');
      return;
    }
    setStatus('Moved ' + name);
    state.root = null;
    renderTree({ keepScroll: false });
  } catch (e) {
    setStatus('Move failed: ' + e.message);
  }
}

async function deleteEntry(path, name) {
  try {
    const res = await fetch(SERVER + '/api/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatus(data.error || 'Delete failed');
      return;
    }
    setStatus('Deleted ' + name);
    state.root = null;
    renderTree({ keepScroll: false });
  } catch (e) {
    setStatus('Delete failed: ' + e.message);
  }
}

async function createEntry(parent, name, kind) {
  try {
    const res = await fetch(SERVER + '/api/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent, name, kind }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatus(data.error || 'Create failed');
      return;
    }
    setStatus('Created ' + name);
    // Show the new entry: expand its parent and reveal it.
    state.expanded.add(parent);
    state.revealTarget = kind === 'folder' ? data.path : parent;
    state.root = null;
    renderTree({ keepScroll: false });
  } catch (e) {
    setStatus('Create failed: ' + e.message);
  }
}

// ---------- Drag tree rows onto folders to move ----------

// getData() returns '' during dragover (browsers only expose drop data on
// drop), so the dragged path is tracked in a variable instead.
let draggingPath = null;

// A drag from the panel can carry three things:
// - the file path (text) — accepted by terminals, address bars, and our
//   own folder rows for moves
// - DownloadURL — lets a file be dropped OUT of Chrome onto the desktop,
//   Explorer, or other apps; Chrome downloads it at the drop target
// Script-created drags can NOT carry real File objects in Chromium (only
// OS-initiated drags can), so dropping onto a web form's upload input is
// a platform limitation — the file's path/URL text is delivered instead.
els.tree.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.item');
  if (!row || !row.dataset.path) return;
  const kind = row.dataset.kind;
  if (kind !== 'file' && kind !== 'directory') return; // pins don't drag
  const path = row.dataset.path;
  const name = path.split('/').filter(Boolean).pop();
  draggingPath = path;
  e.dataTransfer.setData('application/x-lfx-path', path);
  e.dataTransfer.setData('text/plain', path);
  if (kind === 'file') {
    try {
      e.dataTransfer.setData(
        'DownloadURL',
        'application/octet-stream:' + encodeURIComponent(name) + ':' +
        SERVER + '/api/file?path=' + encodeURIComponent(path));
    } catch (err) { /* ignore */ }
  }
  // copy+move: external targets copy, internal folder rows move.
  e.dataTransfer.effectAllowed = 'copyMove';
  row.classList.add('dragging');
});

els.tree.addEventListener('dragend', () => {
  draggingPath = null;
  els.tree.querySelectorAll('.dragging').forEach((r) => r.classList.remove('dragging'));
  els.tree.querySelectorAll('.drop-into').forEach((r) => r.classList.remove('drop-into'));
});

els.tree.addEventListener('dragover', (e) => {
  const row = e.target.closest('.item[data-kind="directory"]');
  if (!row || !draggingPath) return;
  if (!canDropInto(draggingPath, row.dataset.path)) {
    e.dataTransfer.dropEffect = 'none';
    els.tree.querySelectorAll('.drop-into').forEach((r) => r.classList.remove('drop-into'));
    return;
  }
  e.preventDefault();  // required for the drop to be allowed
  e.stopPropagation();
  e.dataTransfer.dropEffect = 'move';
  els.tree.querySelectorAll('.drop-into').forEach((r) => r.classList.remove('drop-into'));
  row.classList.add('drop-into');
});

els.tree.addEventListener('drop', (e) => {
  // Only handle internal drags here; OS drops go to the body handler.
  const dragged = draggingPath || e.dataTransfer.getData('application/x-lfx-path');
  if (!dragged) return;
  const row = e.target.closest('.item[data-kind="directory"]');
  if (!row) return;
  if (!canDropInto(dragged, row.dataset.path)) return;
  e.preventDefault();
  e.stopPropagation();
  draggingPath = null;
  els.tree.querySelectorAll('.drop-into').forEach((r) => r.classList.remove('drop-into'));
  moveEntry(dragged, row.dataset.path, dragged.split('/').filter(Boolean).pop());
});

// No dropping a folder into itself or one of its own subfolders.
function canDropInto(srcPath, destFolder) {
  if (srcPath === destFolder) return false;
  const norm = (p) => p.replace(/\/+$/, '');
  const src = norm(srcPath);
  const dest = norm(destFolder);
  return !(dest + '/').startsWith(src + '/');
}

// Confirm dialog (pair of showPrompt).
function showConfirm(title, message) {
  const overlay = document.createElement('div');
  overlay.id = 'lfx-dialog';
  overlay.innerHTML =
    '<div class="dialog-box">' +
    '<div class="dialog-title"></div>' +
    '<div class="dialog-message"></div>' +
    '<div class="dialog-row">' +
    '<button class="dialog-cancel">Cancel</button>' +
    '<button class="dialog-ok">OK</button>' +
    '</div></div>';
  overlay.querySelector('.dialog-title').textContent = title;
  overlay.querySelector('.dialog-message').textContent = message;
  document.body.appendChild(overlay);
  return new Promise((resolve) => {
    overlay.querySelector('.dialog-cancel').addEventListener('click', () => {
      overlay.remove(); resolve(false);
    });
    overlay.querySelector('.dialog-ok').addEventListener('click', () => {
      overlay.remove(); resolve(true);
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { overlay.remove(); resolve(false); }
    });
    const esc = (e) => {
      if (e.key === 'Escape') { overlay.remove(); resolve(false); document.removeEventListener('keydown', esc); }
    };
    document.addEventListener('keydown', esc);
  });
}

// Minimal prompt dialog (extension pages can't use window.prompt).
function showPrompt(title, label, value) {
  const overlay = document.createElement('div');
  overlay.id = 'lfx-dialog';
  overlay.innerHTML =
    '<div class="dialog-box">' +
    '<div class="dialog-title"></div>' +
    '<label class="dialog-label"></label>' +
    '<input class="dialog-input" spellcheck="false">' +
    '<div class="dialog-row">' +
    '<button class="dialog-cancel">Cancel</button>' +
    '<button class="dialog-ok">OK</button>' +
    '</div></div>';
  overlay.querySelector('.dialog-title').textContent = title;
  overlay.querySelector('.dialog-label').textContent = label;
  const input = overlay.querySelector('.dialog-input');
  input.value = value || '';
  document.body.appendChild(overlay);
  input.focus();
  if (value) input.select();
  return new Promise((resolve) => {
    overlay.querySelector('.dialog-cancel').addEventListener('click', () => {
      overlay.remove(); resolve(null);
    });
    overlay.querySelector('.dialog-ok').addEventListener('click', () => {
      overlay.remove(); resolve(input.value);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { overlay.remove(); resolve(input.value); }
      if (e.key === 'Escape') { overlay.remove(); resolve(null); }
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { overlay.remove(); resolve(null); }
    });
  });
}

// ---------- Live file search ----------

// Typing in the box searches filenames under the active folder (the
// server walks subfolders breadth-first, capped). The tree is swapped
// for a flat results list until the box is cleared (or Esc).
let searchSeq = 0;
let searching = false;

const PATH_LIKE = /^[A-Za-z]:[\\/]|^\\\\|^\//;

els.pathInput.addEventListener('input', () => {
  const q = els.pathInput.value.trim();
  if (!q || PATH_LIKE.test(q) || q.length < 2) { clearSearch(); return; }
  runSearch(q);
});

els.pathInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    clearSearch();
    els.pathInput.value = '';
    els.pathInput.blur();
  }
  e.stopPropagation();
});

async function runSearch(query) {
  const seq = ++searchSeq;
  searching = true;
  const root = state.activePath || DEFAULT_PIN;
  setStatus('Searching for "' + query + '"...');
  let data;
  try {
    const url = SERVER + '/api/search?root=' + encodeURIComponent(root) +
      '&q=' + encodeURIComponent(query) + '&limit=50';
    const res = await fetch(url, { cache: 'no-store' });
    data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
  } catch (err) {
    if (seq === searchSeq) setStatus('Search failed: ' + err.message);
    searching = false;
    return;
  }
  if (seq !== searchSeq) return; // a newer query superseded this one
  searching = false;
  renderSearchResults(data.results || [], query, root);
}

function renderSearchResults(results, query, root) {
  // Replace the tree with a flat result list. Rows reuse .item styling;
  // clicking a folder jumps to it in the tree, clicking a file previews.
  els.tree.innerHTML = '';
  els.tree.scrollTop = 0;
  state.root = null; // force full tree rebuild when search clears

  const header = document.createElement('div');
  header.className = 'search-header';
  header.textContent = results.length + ' result' + (results.length === 1 ? '' : 's') +
    ' for "' + query + '" under ' + root;
  els.tree.appendChild(header);

  for (const hit of results) {
    const row = document.createElement('div');
    row.className = 'item';
    row.tabIndex = -1;
    row.dataset.path = hit.path;
    row.dataset.kind = hit.kind;
    row.dataset.size = hit.size || 0;
    row.dataset.mtime = hit.mtime || 0;
    row.title = hit.path;
    row.innerHTML =
      '<span class="toggle"></span>' +
      '<span class="icon">' + (hit.kind === 'directory' ? '\u{1F5C0}' : '\u{1F4C4}') + '</span>' +
      '<span class="name">' + escapeHtml(hit.name) + '</span>';
    // Dim the parent folder inline after the name.
    const loc = document.createElement('span');
    loc.className = 'search-loc';
    loc.textContent = parentOf(hit.path) || '';
    row.appendChild(loc);
    row.addEventListener('click', () => {
      if (hit.kind === 'directory') {
        clearSearch();
        els.pathInput.value = '';
        jumpTo(hit.path);
      } else {
        previewInPage(hit);
        row.focus();
      }
    });
    els.tree.appendChild(row);
  }
  if (results.length === 0) {
    const none = document.createElement('div');
    none.className = 'search-header';
    none.textContent = 'No results for "' + query + '" under ' + root;
    els.tree.appendChild(none);
  }
  els.status.hidden = true;
}

// Back to the tree: re-render from cache/network and restore the view.
function clearSearch() {
  if (searching) { searchSeq++; searching = false; }
  if (!els.pathInput.value && state.root === null) {
    renderTree();
  }
}

// ---------- Wire up ----------

document.getElementById('path-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const p = els.pathInput.value.trim();
  if (!p) return;
  // Path-like input (C:/..., network, /home) navigates; free text was
  // already searched live — Enter jumps to the top result.
  if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/')) {
    navigate({ name: p, path: p, kind: 'directory' });
    clearSearch();
    els.pathInput.value = '';
  } else {
    // Free text: run (or re-run) the search and show the results —
    // never auto-open the top hit. The user picks from the list.
    runSearch(p);
  }
});
els.backBtn.addEventListener('click', goBack);
els.fwdBtn.addEventListener('click', goForward);
document.getElementById('reload-btn').addEventListener('click', () => {
  state.expanded.clear();
  state.revealTarget = null;
  state.root = null;
  chrome.runtime.sendMessage({ type: 'lfxpv-close' });
  renderTree();
});

function navigate(entry) {
  if (entry.kind === 'directory') jumpTo(entry.path);
}

// ---------- Sort menu ----------

const sortBtn = document.getElementById('sort-btn');
const sortMenu = document.getElementById('sort-menu');

function refreshSortMenu() {
  sortMenu.querySelectorAll('button[data-sort]').forEach((b) => {
    b.classList.toggle('checked', b.dataset.sort === sort.field);
  });
  const ascBtn = sortMenu.querySelector('#sort-dir');
  const descBtn = sortMenu.querySelector('#sort-dir-desc');
  if (ascBtn) ascBtn.classList.toggle('checked', sort.asc);
  if (descBtn) descBtn.classList.toggle('checked', !sort.asc);
  sortBtn.textContent = 'Sort \u25BE';
  sortBtn.title = 'Sort: ' + SORTS[sort.field].label +
    (sort.asc ? ' (ascending)' : ' (descending)') + ' — click for options';
}

// Left-click opens the menu (no more surprise direction flips — the
// direction is chosen inside the menu, like Explorer's sort menu).
sortBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  refreshSortMenu();
  sortMenu.hidden = !sortMenu.hidden;
});

sortMenu.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-sort], button[data-dir]');
  if (!b) return;
  if (b.dataset.sort) {
    if (sort.field === b.dataset.sort) {
      // Same field picked again: flip the direction.
      sort.asc = !sort.asc;
    } else {
      sort.field = b.dataset.sort;
    }
  } else if (b.dataset.dir) {
    sort.asc = b.dataset.dir === 'asc';
  }
  saveSortPrefs();
  refreshSortMenu();
  sortMenu.hidden = true;
  // Re-sort the existing rows in place — DOM node moves preserve the
  // scroll position, so the view never jumps.
  resortTree();
});

// Close the sort menu when clicking anywhere else.
document.addEventListener('click', (e) => {
  if (!sortMenu.hidden && !sortMenu.contains(e.target) && e.target !== sortBtn) {
    sortMenu.hidden = true;
  }
});

refreshSortMenu();

// ---------- Drag & drop from the OS file explorer ----------

// Files/folders dragged from Windows Explorer (or the desktop) onto the
// panel: navigate to the containing folder and highlight the dropped
// entry. The web API can't read arbitrary OS paths from a drop, but the
// drop carries the file *name*; combined with the currently browsed
// folder we can locate it. For files dragged from outside the current
// folder, we can't resolve the path — show a hint instead.
// Chrome additionally exposes the absolute path on the File object via
// the (Chromium-only) `path` property, which the side panel page can read.

function onDrop(e) {
  e.preventDefault();
  dropHint.hidden = true;
  const files = Array.from(e.dataTransfer.files || []);
  if (files.length === 0) {
    // A drop with no files: could be an internal drag that slipped
    // through, or a browser-internal drag (tab URL, text selection).
    return;
  }

  // Extension pages still receive the absolute path of OS-dropped files
  // (Chromium removed it for regular pages but kept it for extensions).
  // Try several channels, plus the item entry API.
  const first = files[0];
  let absPath = '';
  if (typeof first.path === 'string' && first.path) {
    absPath = first.path;
  } else {
    const item = e.dataTransfer.items && e.dataTransfer.items[0];
    if (item && typeof item.getAsFile === 'function') {
      const f = item.getAsFile();
      if (f && typeof f.path === 'string' && f.path) absPath = f.path;
    }
  }

  if (absPath && /^[A-Za-z]:[\\/]/.test(absPath)) {
    const norm = normalizePin(absPath) || absPath;
    navigateToDropped(norm);
    return;
  }

  // No absolute path available (path property stripped): fall back to
  // matching the dropped file by name inside the currently browsed
  // folder — right most of the time, since users usually drag from the
  // folder they're looking at.
  const name = first.name;
  if (name && state.activePath) {
    lookupByName(name, state.activePath);
    return;
  }
  dropHintText.textContent = 'Could not read the dropped file’s location. Open its folder in the tree first, then drop again.';
  dropHint.hidden = false;
  setTimeout(() => { dropHint.hidden = true; }, 5000);
}

// Fallback: find a file with this name in the given folder via the
// server, then navigate/preview it. Handles both files and subfolders.
async function lookupByName(name, folder) {
  try {
    const data = await apiList(folder);
    const hit = data.entries.find((en) => en.name === name);
    if (hit) {
      if (hit.kind === 'directory') jumpTo(hit.path);
      else {
        state.expanded.add(folder);
        state.activePath = hit.path;
        state.revealTarget = hit.path;
        renderTree();
        previewInPage(hit);
      }
      return;
    }
  } catch (err) { /* folder unreadable */ }
  dropHintText.textContent = '"' + name + '" was not found in ' + folder;
  dropHint.hidden = false;
  setTimeout(() => { dropHint.hidden = true; }, 5000);
}

async function navigateToDropped(norm) {
  // Try treating the drop as a folder first.
  try {
    const data = await apiList(norm);
    // It's a folder: jump to it and pin-less navigate.
    jumpTo(norm);
    return;
  } catch (e) { /* not a folder — show its parent folder */ }
  const parent = parentOf(norm);
  if (parent) {
    state.expanded.add(parent);
    state.activePath = norm;
    state.revealTarget = norm;
    renderTree();
    // Preview the dropped file right away.
    previewInPage({ name: norm.split('/').filter(Boolean).pop(), path: norm, kind: 'file' });
  }
}

// A small hint area above the status line for drop feedback.
const dropHint = document.createElement('div');
dropHint.id = 'drop-hint';
dropHint.hidden = true;
const dropHintText = document.createElement('span');
dropHint.appendChild(dropHintText);
els.tree.parentNode.insertBefore(dropHint, els.tree);

// Visual feedback while dragging OS files over the panel. Internal row
// drags (draggingPath set) are owned by the tree listeners above — this
// body handler stays out of their way to avoid dropEffect conflicts.
['dragenter', 'dragover'].forEach((ev) => {
  document.body.addEventListener(ev, (e) => {
    if (draggingPath) return; // internal drag: tree handlers own it
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    els.tree.classList.add('drop-target');
  });
});
['dragleave', 'drop'].forEach((ev) => {
  document.body.addEventListener(ev, () => {
    els.tree.classList.remove('drop-target');
  });
});
document.body.addEventListener('drop', (e) => {
  if (draggingPath) return; // internal drop handled by the tree listener
  onDrop(e);
});

// Keyboard: ↑/↓ move through tree rows, Tab cycles, Enter previews the
// focused file in the page's overlay window (Enter on the overlay, or
// double-click here, opens a real tab). ←/→ step the page overlay through
// the folder's files while a file row is focused.
window.addEventListener('keydown', (e) => {
  if (e.target === els.pathInput) return;

  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const row = document.activeElement;
    if (row && row.dataset && row.dataset.kind === 'file') {
      e.preventDefault();
      stepPreview(e.key === 'ArrowRight' ? 1 : -1, row.dataset.path);
    }
    return;
  }

  const rows = Array.from(els.tree.querySelectorAll('.item'));
  if (rows.length === 0) return;
  const current = rows.indexOf(document.activeElement);
  if (current === -1) return;
  const move = (idx) => {
    e.preventDefault();
    rows[Math.max(0, Math.min(idx, rows.length - 1))].focus();
  };
  if (e.key === 'ArrowDown') return move(current + 1);
  if (e.key === 'ArrowUp') return move(current - 1);
  if (e.key === 'Tab') return move(e.shiftKey ? current - 1 : current + 1);
  if (e.key === 'Enter') {
    e.preventDefault();
    const row = rows[current];
    if (row.dataset.kind === 'file') {
      previewInPage({
        name: row.querySelector('.name').textContent,
        path: row.dataset.path,
        kind: 'file',
      });
    } else {
      row.click();
    }
  }
});

// Ctrl+B inside the panel: extension commands don't fire when an
// extension page has focus, so forward the key to the background, whose
// toggle logic closes the panel (sidePanel.close, Chrome 141+).
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    e.stopPropagation();
    chrome.runtime.sendMessage({ type: 'lfx-toggle-panel' }, () => {
      void chrome.runtime.lastError;
    });
  }
}, true);

// Tell the background this panel is open, so its Ctrl+B toggle knows the
// current state without an async query (which would expire the gesture
// before open() could run).
chrome.runtime.sendMessage({ type: 'lfx-panel-open' }, () => {
  void chrome.runtime.lastError;
});

// Legacy close request (old background versions): best-effort self-close.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'lfx-close-panel') {
    window.close();
    sendResponse({ closed: true });
    return false;
  }
  if (msg && msg.type === 'lfx-step') {
    stepPreview(msg.dir, msg.path).then(() => sendResponse({ ok: true }));
    return true;
  }
});

loadPins().then(() => loadSortPrefs()).then(() => renderTree());
