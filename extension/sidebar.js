// LazyFileExplorer content script: injects a Jupyter-style file sidebar into
// any page. The local server (server.py) provides the API; files open in a
// real browser tab. This script only adds UI — it never touches the page's
// own content.

const SERVER = 'http://localhost:8737';

const state = {
  expanded: new Set(),
  activePath: null,
  pins: [],
  root: null,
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

// ---------- Build the sidebar once per page ----------

let els = null;

function buildSidebar() {
  const root = document.createElement('div');
  root.id = 'lfx-root';
  root.hidden = true;

  const header = document.createElement('div');
  header.id = 'lfx-header';
  const title = document.createElement('span');
  title.id = 'lfx-title';
  title.textContent = 'LazyFileExplorer';
  const close = document.createElement('button');
  close.id = 'lfx-close';
  close.title = 'Hide sidebar (Ctrl+B)';
  close.textContent = '\u2715';
  close.addEventListener('click', () => toggle(false));
  header.appendChild(title);
  header.appendChild(close);

  const form = document.createElement('form');
  form.id = 'lfx-path-form';
  const path = document.createElement('input');
  path.id = 'lfx-path';
  path.placeholder = 'C:/ or / ...';
  path.spellcheck = false;
  const go = document.createElement('button');
  go.id = 'lfx-go';
  go.type = 'submit';
  go.textContent = 'Go';
  form.appendChild(path);
  form.appendChild(go);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    navigate({ name: path.value.trim(), path: path.value.trim(), kind: 'directory' });
  });

  const tree = document.createElement('div');
  tree.id = 'lfx-tree';

  const status = document.createElement('div');
  status.id = 'lfx-status';
  status.hidden = true;

  root.appendChild(header);
  root.appendChild(form);
  root.appendChild(tree);
  root.appendChild(status);

  // Thin edge handle to reopen the sidebar when hidden.
  const edge = document.createElement('div');
  edge.id = 'lfx-edge';
  edge.title = 'Open LazyFileExplorer (Ctrl+B)';
  edge.hidden = true;
  edge.addEventListener('click', () => toggle(true));

  // Drag handle on the sidebar's right edge.
  const resizer = document.createElement('div');
  resizer.id = 'lfx-resizer';
  resizer.title = 'Drag to resize';
  resizer.hidden = true;
  resizer.addEventListener('mousedown', startResize);

  document.documentElement.appendChild(root);
  document.documentElement.appendChild(edge);
  document.documentElement.appendChild(resizer);

  els = { root, title, path, tree, status, edge, resizer };
  syncResizer();
}

function syncResizer() {
  if (!els) return;
  const width = els.root.getBoundingClientRect().width || 300;
  els.resizer.style.left = (width - 5) + 'px';
}

function startResize(e) {
  e.preventDefault();
  els.resizer.classList.add('dragging');
  const move = (ev) => {
    const width = ev.clientX;
    if (width >= 180 && width <= window.innerWidth * 0.6) {
      els.root.style.width = width + 'px';
      syncResizer();
    }
  };
  const up = () => {
    els.resizer.classList.remove('dragging');
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function toggle(show) {
  if (!els) buildSidebar();
  const willShow = typeof show === 'boolean' ? show : els.root.hidden;
  els.root.hidden = !willShow;
  els.edge.hidden = willShow;      // edge only when sidebar is hidden
  els.resizer.hidden = !willShow;
  if (willShow && !state.root) renderTree();
}

// ---------- Tree ----------

async function apiList(path) {
  const res = await fetch(apiUrl('/api/list', path));
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function renderTree() {
  if (!els) return;
  // Preserve scroll across re-renders so expanding a folder doesn't yank
  // the tree back to the top.
  const scrollTop = els.tree.scrollTop;
  els.tree.innerHTML = '';
  let roots;
  try {
    const data = await fetch(SERVER + '/api/drives').then((r) => r.json());
    roots = data.drives.map((d) => ({ name: d.name, path: d.path, kind: 'directory' }));
  } catch (e) {
    // Server is down: ask the background worker to launch it via native
    // messaging, then retry once.
    els.title.textContent = 'Starting server\u2026';
    const retry = await ensureServerAndRetry();
    if (!retry) {
      els.title.textContent = 'Server offline';
      const err = document.createElement('div');
      err.className = 'lfx-item lfx-err';
      err.style.padding = '12px';
      err.textContent = 'Could not start the local server. Run: python server.py';
      els.tree.appendChild(err);
      return;
    }
    try {
      const data = await fetch(SERVER + '/api/drives').then((r) => r.json());
      roots = data.drives.map((d) => ({ name: d.name, path: d.path, kind: 'directory' }));
    } catch (e2) {
      els.title.textContent = 'Server offline';
      const err = document.createElement('div');
      err.className = 'lfx-item lfx-err';
      err.style.padding = '12px';
      err.textContent = 'Could not start the local server. Run: python server.py';
      els.tree.appendChild(err);
      return;
    }
  }
  els.title.textContent = 'LazyFileExplorer';

  // Pinned folders first: one-click jump entries.
  if (state.pins.length > 0) {
    for (const pin of state.pins) {
      const name = pin.split('/').filter(Boolean).pop() || pin;
      const row = document.createElement('div');
      row.className = 'lfx-item lfx-pin';
      row.title = pin + ' — click the pin again to unpin';
      row.innerHTML =
        `<span class="lfx-toggle">\u{1F4CC}</span>` +
        `<span class="lfx-icon">\u{1F5C0}</span>` +
        `<span class="lfx-name">${escapeHtml(name)}</span>` +
        `<span class="lfx-pin-remove" title="Unpin">\u2715</span>`;
      row.addEventListener('click', (e) => {
        if (e.target.classList.contains('lfx-pin-remove')) {
          togglePin(pin);
          return;
        }
        state.expanded.add(pin);
        renderTree();
        navigate({ name, path: pin, kind: 'directory' });
      });
      els.tree.appendChild(row);
    }
    const sep = document.createElement('div');
    sep.className = 'lfx-sep';
    els.tree.appendChild(sep);
  }

  for (const rootEntry of roots) {
    await renderDir(rootEntry, els.tree, /*isRoot*/ true);
  }
  els.tree.scrollTop = scrollTop;
}

// ---------- Pins (chrome.storage.local) ----------

async function loadPins() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ pins: [] }, (cfg) => {
      state.pins = cfg.pins || [];
      resolve();
    });
  });
}

function savePins() {
  return new Promise((resolve) => {
    chrome.storage.local.set({ pins: state.pins }, resolve);
  });
}

async function togglePin(path) {
  const i = state.pins.indexOf(path);
  if (i >= 0) {
    state.pins.splice(i, 1);
    setStatus('Unpinned');
  } else {
    state.pins.push(path);
    setStatus('Pinned');
  }
  await savePins();
  renderTree();
}

function ensureServerAndRetry() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'lfx-ensure-server' }, (resp) => {
        resolve(!!(resp && resp.up));
      });
    } catch (e) {
      resolve(false);
    }
  });
}

async function renderDir(item, container, isRoot = false) {
  const isExpanded = isRoot || state.expanded.has(item.path);
  const row = document.createElement('div');
  row.className = 'lfx-item' + (state.activePath === item.path ? ' active' : '');
  const arrow = isExpanded ? '\u25BC' : '\u25B6';
  const pinned = state.pins.indexOf(item.path) >= 0;
  row.innerHTML =
    `<span class="lfx-toggle">${isRoot ? '\u25CF' : arrow}</span>` +
    `<span class="lfx-icon">${iconFor(item)}</span>` +
    `<span class="lfx-name">${escapeHtml(item.name)}</span>` +
    `<span class="lfx-pin-btn${pinned ? ' pinned' : ''}" title="${pinned ? 'Unpin' : 'Pin this folder'}">${pinned ? '\u{1F4CC}' : '\u{1F4CC}'}</span>`;
  row.title = item.path;
  row.addEventListener('click', (e) => {
    // The pin button is on the right edge of the row: pin instead of open.
    if (e.target.classList.contains('lfx-pin-btn')) {
      togglePin(item.path);
      return;
    }
    if (!isRoot) {
      if (state.expanded.has(item.path)) state.expanded.delete(item.path);
      else state.expanded.add(item.path);
    }
    renderTree();
  });
  container.appendChild(row);

  if (isExpanded) {
    const childBox = document.createElement('div');
    childBox.className = 'lfx-children';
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
      errRow.className = 'lfx-item lfx-err';
      errRow.textContent = 'Cannot read: ' + err.message;
      childBox.appendChild(errRow);
    }
  }
}

function makeFileRow(item) {
  const row = document.createElement('div');
  row.className = 'lfx-item' + (state.activePath === item.path ? ' active' : '');
  row.innerHTML =
    `<span class="lfx-toggle"></span>` +
    `<span class="lfx-icon">${iconFor(item)}</span>` +
    `<span class="lfx-name">${escapeHtml(item.name)}</span>`;
  row.title = item.path;
  row.addEventListener('click', () => openFile(item));
  return row;
}

function setStatus(msg) {
  if (!els) return;
  els.status.textContent = msg;
  els.status.hidden = false;
  clearTimeout(setStatus._t);
  setStatus._t = setTimeout(() => { els.status.hidden = true; }, 5000);
}

// ---------- Actions ----------

function navigate(entry) {
  if (entry.kind === 'directory') {
    state.expanded.add(entry.path);
    renderTree();
  } else {
    openFile(entry);
  }
}

function openFile(item) {
  // Open in a real Chrome tab; the server streams with correct MIME type so
  // images/PDFs/text all render natively.
  state.activePath = item.path;
  window.open(apiUrl('/api/file', item.path), '_blank');
  renderTree();
}

// ---------- Global wiring ----------

// Ctrl+B toggles the sidebar on any page. Stop propagation so the page's own
// shortcuts don't also fire. Use capture so we win over page handlers.
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    e.stopPropagation();
    toggle();
  }
}, true);

// Toolbar button (from the background service worker).
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'lfx-toggle') toggle();
});

// This script also runs on the local server's pages. On file-viewer URLs
// (/api/file, where PDFs/images render full-window) the sidebar must never
// appear — it would cover the document. Everything else on the server gets
// the sidebar like any page.
const onViewerUrl = location.origin === SERVER && location.pathname === '/api/file';

if (onViewerUrl) {
  // No sidebar on viewer tabs.
} else {
  loadPins().then(() => {
    chrome.storage.local.get({ visible: true }, (cfg) => {
      if (cfg.visible !== false) toggle(true);
    });
  });
}
