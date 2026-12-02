// LazyFileExplorer web client: a plain file explorer page (tree + viewer)
// served by the local server. The Chrome extension injects a separate
// sidebar into regular pages; this page is what `python server.py` opens.

const state = {
  expanded: new Set(),
  activePath: null,
  history: [],
  historyIdx: -1,
};

const els = {
  sidebar: document.getElementById('sidebar'),
  toggleBtn: document.getElementById('toggle-btn'),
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
  if (entry.kind === 'directory') return state.expanded.has(entry.path) ? '&#128449;' : '&#128448;';
  const ext = extOf(entry.name);
  if (IMAGE_EXT.has(ext)) return '&#128444;';
  if (ext === 'pdf') return '&#128213;';
  return '&#128196;';
}

function apiUrl(route, path) {
  return route + '?path=' + encodeURIComponent(path);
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

// ---------- History ----------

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

async function goBack() {
  if (state.historyIdx > 0) {
    state.historyIdx--;
    updateNavButtons();
    await navigate(state.history[state.historyIdx], { skipHistory: true });
  }
}

async function goForward() {
  if (state.historyIdx < state.history.length - 1) {
    state.historyIdx++;
    updateNavButtons();
    await navigate(state.history[state.historyIdx], { skipHistory: true });
  }
}

// ---------- Tree ----------

async function apiList(path) {
  const res = await fetch(apiUrl('/api/list', path));
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function renderTree() {
  // Preserve scroll across re-renders so expanding/collapsing a folder
  // doesn't yank the tree back to the top.
  const scrollTop = els.tree.scrollTop;
  els.tree.innerHTML = '';
  let roots;
  try {
    const data = await fetch('/api/drives').then((r) => r.json());
    roots = data.drives.map((d) => ({ name: d.name, path: d.path, kind: 'directory' }));
  } catch (e) {
    setStatus('Server unreachable');
    return;
  }
  for (const root of roots) {
    await renderDir(root, els.tree, /*isRoot*/ true);
  }
  els.tree.scrollTop = scrollTop;
}

// Update only the active/expanded visuals (arrows, icons, active row)
// without rebuilding the tree: keeps scroll position, avoids flicker.
function refreshTreeAppearance() {
  els.tree.querySelectorAll('.tree-item').forEach((row) => {
    const path = row.dataset.path;
    if (!path) return;
    row.classList.toggle('active', state.activePath === path);
    const toggle = row.querySelector('.tree-toggle');
    const icon = row.querySelector('.icon');
    if (row.dataset.kind === 'directory' && !row.dataset.root) {
      if (toggle) toggle.textContent = state.expanded.has(path) ? '\u25BC' : '\u25B6';
      if (icon) icon.textContent = state.expanded.has(path) ? '\u{1F5C1}' : '\u{1F5C0}';
    }
  });
}

async function renderDir(item, container, isRoot = false) {
  const isExpanded = isRoot || state.expanded.has(item.path);
  const row = document.createElement('div');
  row.className = 'tree-item' + (state.activePath === item.path ? ' active' : '');
  row.dataset.path = item.path;
  row.dataset.kind = 'directory';
  if (isRoot) row.dataset.root = '1';
  const arrow = isExpanded ? '&#9660;' : '&#9654;';
  row.innerHTML =
    `<span class="tree-toggle">${isRoot ? '\u25CF' : arrow}</span>` +
    `<span class="icon">${iconFor(item)}</span>` +
    `<span class="name">${escapeHtml(item.name)}</span>`;
  row.title = item.path;
  row.addEventListener('click', () => {
    if (!isRoot) {
      if (state.expanded.has(item.path)) state.expanded.delete(item.path);
      else state.expanded.add(item.path);
    }
    // Expansion changed: full rebuild (children show/hide); scroll is
    // preserved by renderTree itself.
    renderTree();
    navigate(item, { keepTree: true });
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
  row.addEventListener('click', () => navigate(item, { keepTree: true }));
  return row;
}

// ---------- Navigation ----------

async function navigate(entry, { skipHistory = false, keepTree = false } = {}) {
  if (!skipHistory) pushHistory(entry);
  if (entry.kind === 'directory') {
    state.expanded.add(entry.path);
    await showFolderListing(entry);
    // keepTree: the tree DOM was just rebuilt for an expansion change; only
    // touch up visuals so the scroll position survives.
    if (keepTree) refreshTreeAppearance();
    else renderTree();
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
  // Swap content in one step: no empty-flash between listings. A new
  // folder starts at the top of its own listing.
  els.previewContent.className = 'noflex';
  els.previewContent.replaceChildren(grid);
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'color:var(--text-dim);padding:20px;width:100%;text-align:center;';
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

  const closeList = () => {
    if (listType) { out.push('</' + listType + '>'); listType = null; }
  };
  const closeTable = () => {
    if (inTable) { out.push('</tbody></table>'); inTable = false; }
  };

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
      const level = Math.min(heading[1].length, 6);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      closeList(); closeTable();
      out.push('<hr>');
      continue;
    }

    if (line.startsWith('&gt;')) {
      closeList(); closeTable();
      out.push('<blockquote>' + inline(line.replace(/^&gt;\s?/, '')) + '</blockquote>');
      continue;
    }

    if (line.startsWith('|') && line.endsWith('|')) {
      const next = lines[i + 1] || '';
      if (/^\|[\s:|-]+\|$/.test(next)) {
        if (!inTable) {
          closeList();
          const heads = line.slice(1, -1).split('|').map((c) => c.trim());
          out.push('<table><thead><tr>' +
            heads.map((h) => '<th>' + inline(h) + '</th>').join('') +
            '</tr></thead><tbody>');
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

// ---------- Sidebar toggle ----------

function toggleSidebar(show) {
  const willShow = typeof show === 'boolean' ? show : els.sidebar.classList.contains('collapsed');
  els.sidebar.classList.toggle('collapsed', !willShow);
  els.edgeBtn.hidden = willShow;
}

// ---------- Wire up ----------

els.toggleBtn.addEventListener('click', () => toggleSidebar(false));
els.edgeBtn.addEventListener('click', () => toggleSidebar(true));
els.backBtn.addEventListener('click', goBack);
els.fwdBtn.addEventListener('click', goForward);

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
// Focus selects all, like a browser address bar, so typing replaces the path.
els.pathInput.addEventListener('focus', () => els.pathInput.select());

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    toggleSidebar();
  }
}, true);

renderTree();
updateNavButtons();
