// LazyFileExplorer side panel: the full tree (pins, expansion, reveal,
// navigation) inside Chrome's side panel, available on every tab including
// the new tab page and chrome:// pages. Files open in a real browser tab.
// All API calls go direct to the local server (same-origin policy does not
// apply here: this is an extension page with the localhost host permission).

const SERVER = 'http://localhost:8737';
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

function iconFor(entry) {
  if (entry.kind === 'directory') return state.expanded.has(entry.path) ? '\u{1F5C1}' : '\u{1F5C0}';
  const ext = extOf(entry.name);
  if (IMAGE_EXT.has(ext)) return '\u{1F5BC}';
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
const CACHE_MAX = 500; // folders kept; storage stays bounded

async function cachePut(path, data) {
  try {
    const cfg = await new Promise((resolve) =>
      chrome.storage.local.get({ [CACHE_KEY]: {} }, resolve));
    const cache = cfg[CACHE_KEY] || {};
    cache[path] = { t: Date.now(), data };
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

// ---------- Tree ----------

let treeSeq = 0;

async function renderTree() {
  const seq = ++treeSeq;
  const scrollTop = els.tree.scrollTop;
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
    els.tree.scrollTop = scrollTop;
  }
  if (state.focusFirst) {
    state.focusFirst = false;
    const first = els.tree.querySelector('.item');
    if (first) first.focus({ preventScroll: true });
  }
}

async function renderDir(item, container, isRoot = false) {
  const isExpanded = isRoot || state.expanded.has(item.path);
  const row = document.createElement('div');
  row.className = 'item' + (state.activePath === item.path ? ' active' : '');
  row.tabIndex = -1;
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
      for (const child of data.entries) {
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
  row.dataset.path = item.path;
  row.dataset.kind = 'file';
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
// panel). The overlay's bar handles ←/→, Open in a new tab, and ✕.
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

function savePins() {
  return new Promise((resolve) => {
    chrome.storage.local.set({ pins: state.pins }, resolve);
  });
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
    jumpTo(navHistory[navIdx], { skipHistory: true });
  } else {
    const cur = state.activePath || DEFAULT_PIN;
    const parent = parentOf(cur);
    if (parent) jumpTo(parent);
  }
}

function goForward() {
  if (navIdx < navHistory.length - 1) {
    navIdx++;
    jumpTo(navHistory[navIdx], { skipHistory: true });
  }
}

// ---------- Wire up ----------

document.getElementById('path-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const p = els.pathInput.value.trim();
  if (p) navigate({ name: p, path: p, kind: 'directory' });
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

loadPins().then(() => renderTree());
