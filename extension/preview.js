// LazyFileExplorer preview overlay: injected into the active tab on demand
// by the background worker when a file is previewed from the side panel.
// The overlay replaces the site visually (leaving room for the right-docked
// side panel) and shows the file with a top bar: ←/→ file stepping,
// "Open in a new tab", and ✕ to restore the site. All file bytes come via
// the background worker as base64 data: URLs — the host page's own origin
// and permissions never matter.

const SERVER = 'http://localhost:8737';

let pv = null;   // { overlay, bar, path, content }
let selected = null;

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

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildOverlay() {
  const overlay = document.createElement('div');
  overlay.id = 'lfxpv-root';
  overlay.hidden = true;

  const bar = document.createElement('div');
  bar.id = 'lfxpv-bar';
  const back = document.createElement('button');
  back.type = 'button';
  back.id = 'lfxpv-back';
  back.title = 'Previous file (\u2190)';
  back.textContent = '\u2190';
  const fwd = document.createElement('button');
  fwd.type = 'button';
  fwd.id = 'lfxpv-fwd';
  fwd.title = 'Next file (\u2192)';
  fwd.textContent = '\u2192';
  const path = document.createElement('span');
  path.id = 'lfxpv-path';
  const spacer = document.createElement('span');
  spacer.id = 'lfxpv-spacer';
  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.id = 'lfxpv-open';
  openBtn.title = 'Open in a new tab (Enter or double-click)';
  openBtn.textContent = 'Open in a new tab \u2197';
  const openX = document.createElement('button');
  openX.type = 'button';
  openX.id = 'lfxpv-x';
  openX.title = 'Close preview and return to the site';
  openX.textContent = '\u2715';
  bar.appendChild(back);
  bar.appendChild(fwd);
  bar.appendChild(path);
  bar.appendChild(spacer);
  bar.appendChild(openBtn);
  bar.appendChild(openX);

  const content = document.createElement('div');
  content.id = 'lfxpv-content';

  overlay.appendChild(bar);
  overlay.appendChild(content);
  document.documentElement.appendChild(overlay);

  // Keep input inside the overlay from reaching the site underneath.
  overlay.addEventListener('click', (e) => e.stopPropagation());
  overlay.addEventListener('mousedown', (e) => e.stopPropagation());
  overlay.addEventListener('mouseup', (e) => e.stopPropagation());

  back.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'lfxpv-step', dir: -1 }));
  fwd.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'lfxpv-step', dir: 1 }));
  openBtn.addEventListener('click', () => {
    if (selected) window.open(SERVER + '/api/file?path=' + encodeURIComponent(selected.path), '_blank');
  });
  openX.addEventListener('click', () => closeOverlay());

  pv = { overlay, bar, path, content };
  return pv;
}

function ensureOverlay() {
  if (!pv || !document.getElementById('lfxpv-root')) return buildOverlay();
  return pv;
}

// The overlay fills the page viewport. Chrome's side panel already shrinks
// the page area, so no extra space needs to be reserved — subtracting the
// panel width here would leave a dead gap between preview and panel.
function syncBounds() {
  if (!pv) return;
  pv.overlay.style.right = '0px';
}

async function showFile(item) {
  const p = ensureOverlay();
  selected = item;
  syncBounds();
  p.overlay.hidden = false;
  removeSaveButton(p.bar);  // only text files get one
  p.path.textContent = item.path;
  p.path.title = item.path;
  p.content.className = '';
  p.content.innerHTML = '';
  // Clear any leftover docx/pptx extraction note.
  const oldNote = p.overlay.querySelector('.lfxpv-note');
  if (oldNote) oldNote.remove();

  const ext = extOf(item.name);
  try {
    if (ext === 'docx' || ext === 'pptx') {
      // Word/PowerPoint (modern XML formats): read-only text preview —
      // the server extracts the text from the document's XML. Formatting
      // and images aren't rendered; "Open in a new tab" downloads the
      // real file for Word/PowerPoint to display.
      const text = await fetchOfficeText(item.path);
      p.content.className = 'doc';
      const pre = document.createElement('pre');
      pre.textContent = text;
      p.content.appendChild(pre);
      const note = document.createElement('div');
      note.className = 'lfxpv-note';
      note.textContent = 'Text extracted from ' + item.name + ' — open in a new tab for the full document.';
      note.style.position = 'absolute';
      note.style.bottom = '8px';
      note.style.left = '0';
      note.style.right = '0';
      note.style.padding = '8px';
      p.overlay.appendChild(note);
    } else if (IMAGE_EXT.has(ext)) {
      const resp = await apiFile(item.path);
      const img = document.createElement('img');
      img.src = 'data:' + resp.mime + ';base64,' + resp.b64;
      img.alt = item.name;
      p.content.className = 'media';
      p.content.appendChild(img);
    } else if (ext === 'pdf') {
      const resp = await apiFile(item.path);
      const frame = document.createElement('iframe');
      frame.src = 'data:' + resp.mime + ';base64,' + resp.b64;
      p.content.className = 'doc';
      p.content.appendChild(frame);
    } else if (TEXT_EXT.has(ext)) {
      // Text files get an editable textarea; a Save button appears in the
      // bar and Ctrl+S works inside it. Saves POST to /api/save.
      const resp = await apiFile(item.path);
      const text = atob(resp.b64);
      p.content.className = 'doc edit';
      const ta = document.createElement('textarea');
      ta.id = 'lfxpv-editor';
      ta.value = text;
      ta.spellcheck = false;
      ta.dataset.path = item.path;
      ta.dataset.orig = text;
      p.content.appendChild(ta);
      addSaveButton(p.bar);
      ta.focus();
    } else {
      const note = document.createElement('div');
      note.className = 'lfxpv-note';
      note.textContent = 'No inline preview for .' + ext + ' files. Use "Open in a new tab".';
      p.content.appendChild(note);
    }
  } catch (err) {
    const errBox = document.createElement('div');
    errBox.className = 'lfxpv-note';
    errBox.textContent = 'Could not preview: ' + err.message;
    p.content.appendChild(errBox);
  }
}

// Save button injected into the preview bar for text files.
function addSaveButton(bar) {
  removeSaveButton(bar);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'lfxpv-save';
  btn.title = 'Save (Ctrl+S)';
  btn.textContent = 'Save';
  btn.addEventListener('click', saveEditor);
  // Insert before the ✕ so it sits at the bar's right end.
  const x = bar.querySelector('#lfxpv-x');
  bar.insertBefore(btn, x);
}

function removeSaveButton(bar) {
  const old = (bar || document).querySelector('#lfxpv-save');
  if (old) old.remove();
}

async function saveEditor() {
  const ta = document.getElementById('lfxpv-editor');
  if (!ta) return;
  const btn = document.getElementById('lfxpv-save');
  if (btn) { btn.textContent = 'Saving\u2026'; }
  try {
    // The page overlay can't reach localhost cross-origin with POST
    // preflight-less JSON easily on every site; route through the
    // background worker, which holds the host permission.
    const resp = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: 'lfx-save', path: ta.dataset.path, content: ta.value },
        (r) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else if (!r || !r.ok) reject(new Error((r && r.error) || 'save failed'));
          else resolve(r);
        });
    });
    ta.dataset.orig = ta.value;
    if (btn) { btn.textContent = 'Saved \u2713'; }
    setTimeout(() => { if (btn) btn.textContent = 'Save'; }, 1500);
  } catch (e) {
    if (btn) { btn.textContent = 'Save failed'; }
    const note = document.createElement('div');
    note.className = 'lfxpv-note';
    note.textContent = 'Save failed: ' + e.message;
    pv.content.appendChild(note);
    setTimeout(() => note.remove(), 3000);
  }
}

// Word/PowerPoint text: fetched via the background worker (the overlay
// runs on arbitrary sites; the worker holds the localhost permission).
function fetchOfficeText(path) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage({ type: 'lfx-office-text', path }, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!resp || !resp.ok) {
          reject(new Error((resp && resp.error) || 'extraction failed'));
          return;
        }
        resolve(resp.text);
      });
    } catch (e) {
      reject(e);
    }
  });
}

function closeOverlay() {
  selected = null;
  removeSaveButton(pv && pv.bar);
  if (pv) {
    pv.overlay.hidden = true;
    const oldNote = pv.overlay.querySelector('.lfxpv-note');
    if (oldNote) oldNote.remove();
  }
}

function apiFile(path) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage({ type: 'lfx-file', path }, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!resp || !resp.ok) {
          reject(new Error((resp && resp.error) || 'request failed'));
          return;
        }
        resolve(resp);
      });
    } catch (e) {
      reject(e);
    }
  });
}

// Messages from the background/panel.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'lfxpv-show') {
    showFile({ name: msg.name, path: msg.path, kind: 'file' });
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === 'lfxpv-close') {
    closeOverlay();
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === 'lfxpv-file') {
    showFile({ name: msg.name, path: msg.path, kind: 'file' });
    sendResponse({ ok: true });
    return false;
  }
});

window.addEventListener('resize', () => { if (pv && !pv.overlay.hidden) syncBounds(); });

// Keyboard: ←/→ step (the panel/worker computes the next file), Esc closes,
// Enter opens the real tab, Ctrl+S saves the text editor.
window.addEventListener('keydown', (e) => {
  if (!pv || pv.overlay.hidden) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    const ta = document.getElementById('lfxpv-editor');
    if (ta) {
      e.preventDefault();
      e.stopPropagation();
      saveEditor();
    }
    return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeOverlay();
  } else if (e.key === 'Enter') {
    // Don't hijack Enter while editing text.
    if (e.target && e.target.id === 'lfxpv-editor') return;
    e.preventDefault();
    e.stopPropagation();
    if (selected) window.open(SERVER + '/api/file?path=' + encodeURIComponent(selected.path), '_blank');
  }
}, true);

// Note: ←/→ stepping is driven from the panel (it owns the folder listing),
// which sends lfxpv-file with the next/previous file.
