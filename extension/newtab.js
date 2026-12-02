// LazyFileExplorer new-tab page: the explorer with sidebar. Pinned folders
// (right-click in the tree, stored in chrome.storage.local) auto-open on
// every new tab. Files preview in this page's viewer.

const SERVER = 'http://localhost:8737';

const state = {
  expanded: new Set(),
  activePath: null,
  pins: [],
  history: [],
  historyIdx: -1,
};

const els = {
  sidebar: document.getElementById('sidebar'),
  collapseBtn: document.getElementById('collapse-btn'),
  edgeBtn: document.getElementById('edge-btn'),
  pathInput: document.getElementById('path-input'),
  goBtn: document.getElementById('go-btn'),
  tree: document.getElementById('tree'),
  status: document.getElementById('status'),
  previewBar: document.getElementById('preview-bar'),
  previewPath: document.getElementById('preview-path'),
  previewContent: document.getElementById('preview-content'),
  welcome: document.getElementById('welcome'),
  rawLink: document.getElementById('raw-link'),
  backBtn: document.getElementById('back-btn'),
  fwdBtn: document.getElementById('fwd-btn'),
};

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif']);
const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'xml', 'yml', 'yaml',
  'ini', 'cfg', 'conf', 'toml', 'py', 'js', 'ts', 'jsx', 'tsx', 'css', 'html',
  'htm', 'sh', 'bat', 'ps1', 'c', 'cpp', 'h', 'cs', 'java', 'go', 'rs', 'rb',
  'php', 'sql', 'r', 'swift', 'kt', 'vue', 'env',
]);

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

// ---------- Server availability (via background native messaging) ----------

async function apiList(path) {
  const res = await fetch(apiUrl('/api/list', path));
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function loadDrives() {
  try {
    return (await fetch(SERVER + '/api/drives').then((r) => r.json())).drives;
  } catch (e) {
    // Ask the background worker to launch the server, then retry once.
    const retry = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'lfx-ensure-server' }, (resp) => resolve(!!(resp && resp.up)));
      } catch (err) { resolve(false); }
    });
    if (!retry) throw new Error('server offline');
    return (await fetch(SERVER + '/api/drives').then((r) => r.json())).drives;
  }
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

async function savePins() {
  return new Promise((resolve) => {
    chrome.storage.local.set({ pins: state.pins }, resolve);
  });
}

async function togglePin(path) {
  const i = state.pins.indexOf(path);
  if (i >= 0) {
    state.pins.splice(i, 1);
    setStatus('Unpinned: ' + path);
  } else {
    state.pins.push(path);
    setStatus('Pinned: ' + path);
  }
  await savePins();
  await renderTree();
}

// ---------- Tree ----------

async function renderTree() {
  // Preserve the tree's scroll position across re-renders so opening a
  // folder doesn't yank the view back to the top.
  const scrollTop = els.tree.scrollTop;
  els.tree.innerHTML = '';
  let drives;
  try {
    drives = await loadDrives();
  } catch (e) {
    const err = document.createElement('div');
    err.className = 'tree-item';
    err.style.color = '#e8c66a';
    err.style.padding = '12px';
    err.textContent = 'Server offline. Start it with: python server.py';
    els.tree.appendChild(err);
    return;
  }

  // Pinned folders first
  for (const pin of state.pins) {
    const name = pin.split('/').filter(Boolean).pop() || pin;
    els.tree.appendChild(makeRootRow({ name: '\u{1F4CC} ' + name, path: pin, kind: 'directory' }, true));
  }

  for (const d of drives) {
    els.tree.appendChild(makeRootRow({ name: d.name, path: d.path, kind: 'directory' }, false));
  }
  els.tree.scrollTop = scrollTop;
}

// Refresh only the active/expanded visuals (arrows, icons, active row)
// without rebuilding the tree: keeps scroll and avoids flicker.
function refreshTreeAppearance() {
  els.tree.querySelectorAll('.tree-item').forEach((row) => {
    const path = row.dataset.path;
    if (!path) return;
    row.classList.toggle('active', state.activePath === path);
    const toggle = row.querySelector('.tree-toggle');
    const icon = row.querySelector('.icon');
    if (toggle && row.dataset.kind === 'directory' && !row.dataset.root) {
      toggle.textContent = state.expanded.has(path) ? '\u25BC' : '\u25B6';
    }
    if (icon && row.dataset.kind === 'directory' && !row.dataset.root) {
      icon.textContent = state.expanded.has(path) ? '\u{1F5C1}' : '\u{1F5C0}';
    }
  });
}

function makeRootRow(item, isPin) {
  const row = document.createElement('div');
  row.className = 'tree-item' + (state.activePath === item.path ? ' active' : '');
  row.dataset.path = item.path;
  row.dataset.kind = 'directory';
  row.dataset.root = '1';
  row.innerHTML =
    `<span class="tree-toggle">\u25CF</span>` +
    `<span class="icon">${iconFor(item)}</span>` +
    `<span class="name">${escapeHtml(item.name)}</span>` +
    (isPin ? '<span class="pin-badge">PIN</span>' : '');
  row.title = item.path + ' — right-click to ' + (isPin ? 'unpin' : 'pin');
  row.addEventListener('click', () => {
    state.expanded.add(item.path);
    navigate(item);
  });
  // Right-click: pin/unpin drive roots and pinned entries alike.
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    togglePin(item.path);
  });
  return row;
}

async function renderDir(item, container) {
  const isExpanded = state.expanded.has(item.path);
  const arrow = isExpanded ? '\u25BC' : '\u25B6';
  const row = document.createElement('div');
  row.className = 'tree-item' + (state.activePath === item.path ? ' active' : '');
  row.dataset.path = item.path;
  row.dataset.kind = 'directory';
  row.innerHTML =
    `<span class="tree-toggle">${arrow}</span>` +
    `<span class="icon">${iconFor(item)}</span>` +
    `<span class="name">${escapeHtml(item.name)}</span>`;
  row.title = item.path;
  row.addEventListener('click', () => {
    if (state.expanded.has(item.path)) state.expanded.delete(item.path);
    else state.expanded.add(item.path);
    // Expansion changed: rebuild the tree (children show/hide) but the
    // scroll position is preserved by renderTree.
    renderTree();
    navigate(item);
  });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    togglePin(item.path);
  });
  container.appendChild(row);

  if (isExpanded) {
    const childBox = document.createElement('div');
    childBox.className = 'tree-children';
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
      errRow.className = 'tree-item';
      errRow.style.color = '#e8c66a';
      errRow.textContent = 'Cannot read: ' + err.message;
      childBox.appendChild(errRow);
    }
  }
}

function makeFileRow(item) {
  const row = document.createElement('div');
  row.className = 'tree-item' + (state.activePath === item.path ? ' active' : '');
  row.dataset.path = item.path;
  row.dataset.kind = 'file';
  row.innerHTML =
    `<span class="tree-toggle"></span>` +
    `<span class="icon">${iconFor(item)}</span>` +
    `<span class="name">${escapeHtml(item.name)}</span>`;
  row.title = item.path;
  row.addEventListener('click', () => navigate(item));
  return row;
}

// ---------- Navigation + history ----------

function pushHistory(entry) {
  state.history = state.history.slice(0, state.historyIdx + 1);
  state.history.push(entry);
  state.historyIdx = state.history.length - 1;
  updateNavButtons();
}

function updateNavButtons() {
  els.backBtn.disabled = state.historyIdx <= 0;
  els.fwdBtn.disabled = state.historyIdx >= state.history.length - 1;
}

async function navigate(entry, { skipHistory = false } = {}) {
  if (!skipHistory) pushHistory(entry);
  if (entry.kind === 'directory') {
    state.expanded.add(entry.path);
    await showFolderListing(entry);
    // Active row changed but expansion didn't: touch up the visuals only,
    // leaving the tree DOM (and its scroll) untouched.
    refreshTreeAppearance();
  } else {
    await openFile(entry);
  }
}

async function showFolderListing(item) {
  state.activePath = item.path;
  els.pathInput.value = item.path;
  document.title = item.name + ' - LazyFileExplorer';
  els.previewBar.hidden = false;
  els.previewPath.textContent = item.path.replace(/\/+$/, '') + '/';
  els.rawLink.hidden = true;
  els.welcome.hidden = true;

  const grid = document.createElement('div');
  grid.className = 'folder-grid';
  let entries;
  try {
    entries = (await apiList(item.path)).entries;
  } catch (err) {
    showErrorPreview(item, err.message);
    renderTree();
    return;
  }
  // Swap the viewer content in one step; a new folder starts at the top
  // (it's a different listing), same scroll behavior as before.
  els.previewContent.className = 'noflex';
  els.previewContent.replaceChildren(grid);
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'color:#5f6368;padding:20px;width:100%;text-align:center;';
    empty.textContent = 'This folder is empty.';
    grid.appendChild(empty);
  }
  for (const child of entries) {
    const cell = document.createElement('div');
    cell.className = 'folder-card';
    cell.title = child.path;
    cell.innerHTML =
      `<span class="icon">${iconFor(child)}</span>` +
      `<span class="name">${escapeHtml(child.name)}</span>`;
    cell.addEventListener('click', () => navigate(child));
    grid.appendChild(cell);
  }
  els.previewContent.scrollTop = 0;
}

// ---------- File preview ----------

async function openFile(item) {
  const ext = extOf(item.name);
  state.activePath = item.path;
  document.title = item.name + ' - LazyFileExplorer';
  els.previewBar.hidden = false;
  els.previewPath.textContent = item.path;
  els.rawLink.hidden = false;
  els.rawLink.href = apiUrl('/api/file', item.path);
  els.welcome.hidden = true;
  els.previewContent.className = '';
  els.previewContent.innerHTML = '';

  try {
    if (IMAGE_EXT.has(ext)) {
      const img = document.createElement('img');
      img.src = apiUrl('/api/file', item.path);
      img.alt = item.name;
      els.previewContent.appendChild(img);
    } else if (ext === 'pdf') {
      const iframe = document.createElement('iframe');
      iframe.src = apiUrl('/api/file', item.path);
      els.previewContent.appendChild(iframe);
    } else if (ext === 'md' || ext === 'markdown') {
      const text = await fetch(apiUrl('/api/text', item.path)).then((r) => r.text());
      els.previewContent.className = 'noflex';
      const md = document.createElement('div');
      md.className = 'markdown-body';
      md.innerHTML = renderMarkdown(text);
      els.previewContent.appendChild(md);
    } else if (TEXT_EXT.has(ext)) {
      const text = await fetch(apiUrl('/api/text', item.path)).then((r) => r.text());
      els.previewContent.className = 'noflex';
      const pre = document.createElement('pre');
      pre.textContent = text;
      els.previewContent.appendChild(pre);
    } else {
      const text = await fetch(apiUrl('/api/text', item.path)).then((r) => r.text());
      const binary = /\u0000/.test(text.slice(0, 4096));
      if (binary) {
        showErrorPreview(item, 'No preview for .' + ext + ' files. Use "Raw" to open or download.');
      } else {
        els.previewContent.className = 'noflex';
        const pre = document.createElement('pre');
        pre.textContent = text;
        els.previewContent.appendChild(pre);
      }
    }
  } catch (err) {
    showErrorPreview(item, err.message);
  }
}

function showErrorPreview(item, message) {
  els.previewBar.hidden = false;
  els.previewPath.textContent = item.path || item.name;
  els.rawLink.hidden = true;
  els.welcome.hidden = true;
  els.previewContent.className = '';
  els.previewContent.innerHTML =
    `<div class="preview-error"><p>Could not open <b>${escapeHtml(item.name)}</b></p><p>${escapeHtml(message)}</p></div>`;
}

// ---------- Sidebar toggle ----------

function toggleSidebar(show) {
  const willShow = typeof show === 'boolean' ? show : els.sidebar.classList.contains('collapsed');
  els.sidebar.classList.toggle('collapsed', !willShow);
  els.edgeBtn.hidden = willShow;
}

// ---------- Minimal markdown renderer ----------

function renderMarkdown(src) {
  const lines = escapeHtml(src).split('\n');
  const out = [];
  let inCode = false, listType = null, inTable = false;

  const inline = (s) => s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img alt="$1" src="$2">')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\*([^*]+)\*/g, '<i>$1</i>');

  const closeList = () => { if (listType) { out.push('</' + listType + '>'); listType = null; } };
  const closeTable = () => { if (inTable) { out.push('</tbody></table>'); inTable = false; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      if (inCode) { out.push('</code></pre>'); inCode = false; }
      else { closeList(); closeTable(); out.push('<pre><code>'); inCode = true; }
      continue;
    }
    if (inCode) { out.push(line); continue; }
    if (/^\s*$/.test(line)) { closeList(); closeTable(); continue; }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList(); closeTable();
      out.push(`<h${Math.min(heading[1].length, 6)}>${inline(heading[2])}</h${Math.min(heading[1].length, 6)}>`);
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { closeList(); closeTable(); out.push('<hr>'); continue; }
    if (line.startsWith('&gt;')) { closeList(); closeTable(); out.push('<blockquote>' + inline(line.replace(/^&gt;\s?/, '')) + '</blockquote>'); continue; }

    if (line.startsWith('|') && line.endsWith('|')) {
      const next = lines[i + 1] || '';
      if (/^\|[\s:|-]+\|$/.test(next)) {
        if (!inTable) {
          closeList();
          const heads = line.slice(1, -1).split('|').map((c) => c.trim());
          out.push('<table><thead><tr>' + heads.map((h) => '<th>' + inline(h) + '</th>').join('') + '</tr></thead><tbody>');
          inTable = true;
        } else {
          const cells = line.slice(1, -1).split('|').map((c) => c.trim());
          out.push('<tr>' + cells.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>');
        }
        i++;
        continue;
      }
    }
    if (inTable) closeTable();

    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ul || ol) {
      const type = ul ? 'ul' : 'ol';
      if (listType !== type) { closeList(); out.push('<' + type + '>'); listType = type; }
      out.push('<li>' + inline((ul || ol)[1]) + '</li>');
      continue;
    }
    closeList();
    out.push('<p>' + inline(line) + '</p>');
  }
  if (inCode) out.push('</code></pre>');
  closeList();
  closeTable();
  return out.join('\n');
}

// ---------- Wire up ----------

els.collapseBtn.addEventListener('click', () => toggleSidebar(false));
els.edgeBtn.addEventListener('click', () => toggleSidebar(true));
els.backBtn.addEventListener('click', () => {
  if (state.historyIdx > 0) {
    state.historyIdx--;
    updateNavButtons();
    navigate(state.history[state.historyIdx], { skipHistory: true });
  }
});
els.fwdBtn.addEventListener('click', () => {
  if (state.historyIdx < state.history.length - 1) {
    state.historyIdx++;
    updateNavButtons();
    navigate(state.history[state.historyIdx], { skipHistory: true });
  }
});

els.goBtn.addEventListener('click', () => {
  const p = els.pathInput.value.trim();
  if (p) {
    const path = p.replace(/[\\/]+$/, '');
    navigate({ name: path.split('/').pop() || path, path, kind: 'directory' });
  }
});
els.pathInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') els.goBtn.click();
  e.stopPropagation();
});
els.pathInput.addEventListener('focus', () => els.pathInput.select());

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    toggleSidebar();
  }
}, true);

// ---------- Init ----------

async function init() {
  toggleSidebar(true);
  await loadPins();
  await renderTree();
  updateNavButtons();
  // Auto-open the most recent pin so a new tab lands in your folder.
  if (state.pins.length > 0) {
    const pin = state.pins[state.pins.length - 1];
    state.expanded.add(pin);
    try {
      await navigate({ name: pin.split('/').filter(Boolean).pop() || pin, path: pin, kind: 'directory' });
    } catch (e) { /* pin vanished; welcome page stays */ }
  }
}

init();
