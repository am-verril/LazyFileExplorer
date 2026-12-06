// Background service worker: starts the local server via native messaging
// when the extension needs it, and opens the side panel on Ctrl+B.
// The side panel (panel.html) is the only UI — it works on every tab,
// including the new tab page and chrome:// pages.

const NATIVE_HOST = 'com.lazyfileexplorer.host';
const SERVER = 'http://127.0.0.1:8737';

// Remember native-messaging port + pending callers while a start is in flight.
let startPromise = null;

async function pingServer() {
  try {
    const res = await fetch(SERVER + '/api/drives', { cache: 'no-store' });
    return res.ok;
  } catch (e) {
    return false;
  }
}

function startServerViaHost() {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (!settled) { settled = true; resolve(result); }
    };
    try {
      const port = chrome.runtime.connectNative(NATIVE_HOST);
      port.onMessage.addListener((msg) => {
        done({ ok: !!msg.ok, error: msg.error });
        port.disconnect();
      });
      port.onDisconnect.addListener(() => {
        done({ ok: false, error: 'native host unavailable' });
      });
      port.postMessage({ start: true });
    } catch (e) {
      done({ ok: false, error: String(e) });
    }
  });
}

// Ensure the server is up: check first, start through the native host only
// when needed. Returns true when the server is reachable.
async function ensureServer() {
  if (await pingServer()) return true;
  if (!startPromise) {
    startPromise = (async () => {
      const result = await startServerViaHost();
      // Give the just-started server a moment and verify.
      await new Promise((r) => setTimeout(r, 500));
      const up = await pingServer();
      startPromise = null;
      return up || result.ok;
    })();
  }
  return startPromise;
}

// Toolbar button: always opens the side panel. Chrome handles the user
// gesture itself — calling chrome.sidePanel.open() after an await loses the
// gesture context and the panel silently fails to open. The panel warms
// the server itself on first render, so no await is needed here.
async function openPanelOnActionClick() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (e) {
    // Older Chrome without setPanelBehavior: fall back to direct open in
    // the click handler (kept below for those versions).
  }
}
openPanelOnActionClick();
chrome.runtime.onInstalled.addListener(openPanelOnActionClick);
chrome.runtime.onStartup.addListener(openPanelOnActionClick);

// Ctrl+B: toggle the side panel. Chrome 141+ has sidePanel.close(), so the
// toggle is symmetric. The critical ordering rule: chrome.sidePanel.open()
// only works while the keypress's user gesture is still alive, so the
// command handler calls open() synchronously — never after an await. Panel
// state is therefore tracked synchronously (the panel announces itself on
// load; the background clears the state after a successful close) instead
// of queried asynchronously.
const panelState = {
  openWindowIds: new Set(),   // windows whose side panel is showing
  focusedWindowId: null,      // cached from window focus events
};

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    panelState.focusedWindowId = windowId;
  }
});

// Synchronous toggle, called directly from the command listener while the
// user gesture is alive.
function togglePanel() {
  const windowId = panelState.focusedWindowId;
  const isOpen = windowId != null && panelState.openWindowIds.has(windowId);

  if (isOpen) {
    chrome.sidePanel.close({ windowId }).then(() => {
      panelState.openWindowIds.delete(windowId);
    }).catch(() => {
      // Older Chrome without close(): ask the panel to self-close.
      chrome.runtime.sendMessage({ type: 'lfx-close-panel' }, () => {
        void chrome.runtime.lastError;
      });
    });
    return;
  }
  // Must not await anything before open(): the gesture expires.
  const target = windowId != null ? windowId : undefined;
  chrome.sidePanel.open(target != null ? { windowId: target } : {})
    .then(() => {
      if (target != null) panelState.openWindowIds.add(target);
    })
    .catch(() => {
      chrome.sidePanel.open({}).catch(() => {});
    });
}

// Re-sync panel state from Chrome's ground truth: the panel may have been
// closed with Chrome's own close button, which our toggle never sees.
// Also seeds the focused window id. Safe to await everything here — this
// runs at worker startup, not inside a gesture.
async function resyncPanelState() {
  if (panelState.focusedWindowId == null) {
    try {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tabs && tabs[0]) panelState.focusedWindowId = tabs[0].windowId;
    } catch (e) { /* keep null; open({}) still works */ }
  }
  try {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] });
    const live = new Set((ctx || []).map((c) => c.windowId));
    panelState.openWindowIds = live;
  } catch (e) { /* older Chrome: keep tracked state */ }
}
chrome.runtime.onStartup.addListener(resyncPanelState);
chrome.runtime.onInstalled.addListener(resyncPanelState);
resyncPanelState();

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-panel') togglePanel();
});

// Fallback for Chrome versions without setPanelBehavior: open directly on
// click, synchronously, with no awaits in between.
chrome.action.onClicked.addListener((tab) => {
  try {
    chrome.sidePanel.open({ tabId: tab && tab.id }).catch(() => {
      chrome.sidePanel.open({}).catch(() => {});
    });
  } catch (e) {
    chrome.sidePanel.open({}).catch(() => {});
  }
});

// Messages from the panel.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'lfx-panel-open') {
    // The panel page announces itself on load: its window's side panel is
    // now showing.
    const wid = panelState.focusedWindowId;
    if (wid != null) panelState.openWindowIds.add(wid);
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === 'lfx-ensure-server') {
    ensureServer().then((up) => sendResponse({ up }));
    return true; // async response
  }
  if (msg && msg.type === 'lfx-toggle-panel') {
    // Ctrl+B pressed inside the panel: extension commands don't fire when
    // an extension page has focus, so the panel forwards the key here and
    // the same toggle logic runs.
    togglePanel();
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === 'lfx-file') {
    proxyFile(msg.path).then(sendResponse);
    return true; // async response
  }
  if (msg && msg.type === 'lfx-office-text') {
    // docx/pptx text extraction: /api/text on the local server.
    (async () => {
      try {
        const res = await fetch(SERVER + '/api/text?path=' + encodeURIComponent(msg.path));
        if (!res.ok) {
          let err = res.statusText;
          try { const j = await res.json(); if (j.error) err = j.error; } catch (e) {}
          sendResponse({ ok: false, error: err });
          return;
        }
        sendResponse({ ok: true, text: await res.text() });
      } catch (e) {
        sendResponse({ ok: false, error: 'server unreachable' });
      }
    })();
    return true; // async response
  }
  if (msg && msg.type === 'lfx-save') {
    proxySave(msg.path, msg.content).then(sendResponse);
    return true; // async response
  }
  if (msg && msg.type === 'lfx-move') {
    proxyMove(msg.path, msg.to).then(sendResponse);
    return true; // async response
  }
  if (msg && msg.type === 'lfx-preview') {
    showPreviewInTab(msg).then(sendResponse);
    return true; // async response
  }
  if (msg && msg.type === 'lfx-open') {
    // Right-click Open from the panel: browser-renderable types
    // (PDF/images) open in a real tab; everything else launches its
    // native application.
    (async () => {
      const NATIVE_TAB = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif',
                                  'webp', 'bmp', 'svg', 'ico', 'avif',
                                  'mp4', 'webm', 'ogg', 'ogv', 'm4v',
                                  'mov', 'mp3', 'wav', 'm4a', 'flac',
                                  'opus']);
      const ext = (msg.name.split('.').pop() || '').toLowerCase();
      if (NATIVE_TAB.has(ext)) {
        chrome.tabs.create({ url: SERVER + '/api/file?path=' + encodeURIComponent(msg.path) });
      } else {
        try {
          await fetch(SERVER + '/api/open', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: msg.path }),
          });
        } catch (e) { /* server unreachable */ }
      }
      sendResponse({ ok: true });
    })();
    return true; // async response
  }
  if (msg && msg.type === 'lfx-head') {
    // HEAD request for a file's size (heavy-PDF routing).
    (async () => {
      try {
        const res = await fetch(SERVER + '/api/file?path=' + encodeURIComponent(msg.path),
                                { method: 'HEAD', cache: 'no-store' });
        sendResponse({ ok: res.ok, size: Number(res.headers.get('Content-Length')) || 0 });
      } catch (e) {
        sendResponse({ ok: false, size: 0 });
      }
    })();
    return true; // async response
  }
  if (msg && msg.type === 'lfx-office-open') {
    // Launch the file's native application (Word/Excel/PowerPoint) via
    // the server's /api/open.
    (async () => {
      try {
        const res = await fetch(SERVER + '/api/open', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: msg.path }),
        });
        const data = await res.json();
        sendResponse({ ok: res.ok, error: data.error });
      } catch (e) {
        sendResponse({ ok: false, error: 'server unreachable' });
      }
    })();
    return true; // async response
  }
  if (msg && msg.type === 'lfxpv-ready') {
    // The preview script finished loading and attached its listener:
    // re-deliver a preview that raced ahead of it.
    const tabId = sender.tab && sender.tab.id;
    const pending = tabId != null && pendingPreview.get(tabId);
    if (pending) pendingPreview.delete(tabId);
    sendResponse(pending ? { pending: true, ...pending } : { pending: false });
    return false;
  }
});

// Stream a file's bytes as base64 so the preview overlay can show it as a
// data: URL on any page regardless of the site's own permissions. Cap size
// to keep message passing responsive; larger files open in a tab instead.
const MAX_FILE_BYTES = 20 * 1024 * 1024;

// Write text content to a file (text-editing save).
async function proxySave(path, content) {
  if (!path) return { ok: false, error: 'no path' };
  try {
    const res = await fetch(SERVER + '/api/save', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content: content || '' }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data.error || res.statusText };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'server unreachable' };
  }
}

// Rename/move an entry. Refuses to overwrite (the server enforces it).
async function proxyMove(path, to) {
  if (!path || !to) return { ok: false, error: 'path and to are required' };
  try {
    const res = await fetch(SERVER + '/api/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, to }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data.error || res.statusText };
    return { ok: true, path: data.path };
  } catch (e) {
    return { ok: false, error: 'server unreachable' };
  }
}

async function proxyFile(path) {
  if (!path) return { ok: false, error: 'no path' };
  const url = SERVER + '/api/file?path=' + encodeURIComponent(path);
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      let msg = res.statusText;
      try { const j = await res.json(); if (j.error) msg = j.error; } catch (e) {}
      return { ok: false, error: msg };
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_FILE_BYTES) {
      return { ok: false, error: 'file too large to preview' };
    }
    const mime = res.headers.get('Content-Type') || 'application/octet-stream';
    let b64 = '';
    const BYTES_PER_CHUNK = 3 * 3072;
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += BYTES_PER_CHUNK) {
      b64 += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + BYTES_PER_CHUNK)));
    }
    return { ok: true, mime, b64 };
  } catch (e) {
    return { ok: false, error: 'server unreachable' };
  }
}

// ---------- Preview overlay injection ----------

const PREVIEW_FILES = [ 'preview.js', 'preview.css' ];

// Injection can fail transiently (page still committing, frame not ready)
// as well as permanently (chrome:// pages, Web Store). Distinguish: retry
// briefly on transient errors before giving up and opening a real tab.
const NOT_INJECTABLE = /cannot access|permission|chrome:\/\/|chrome-extension|web store|gallery|protected/i;

async function injectPreviewScripts(tabId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await chrome.scripting.insertCSS({ target: { tabId }, files: ['preview.css'] });
      await chrome.scripting.executeScript({ target: { tabId }, files: ['preview.js'] });
      return true;
    } catch (e) {
      const msg = String(e && e.message || e);
      if (NOT_INJECTABLE.test(msg)) return false; // permanent: no retry
      // Transient: wait a beat and retry.
      await new Promise((r) => setTimeout(r, 200 + attempt * 300));
    }
  }
  return false;
}

// Show the preview overlay for a file in the given (or active) tab. Falls
// back to opening the file in a real tab when the page isn't injectable.
async function showPreviewInTab({ path, name, step, tabId }) {
  let targetId = tabId;
  if (!targetId) {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    targetId = tabs && tabs[0] && tabs[0].id;
  }
  if (!targetId) return { ok: false, error: 'no active tab' };

  const injected = await injectPreviewScripts(targetId);
  if (!injected) {
    // Not injectable (chrome:// page, Web Store, ...): Office files launch
    // their real application; everything else opens a plain browser tab.
    const OFFICE = /\.(docx?|xlsx?|pptx?|rtf|odt|ods)(\?|$)/i;
    if (OFFICE.test(path)) {
      fetch(SERVER + '/api/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      }).catch(() => {});
    } else {
      chrome.tabs.create({ url: SERVER + '/api/file?path=' + encodeURIComponent(path) });
    }
    return { ok: true, opened: 'tab' };
  }
  deliverPreview(targetId, { path, name });
  return { ok: true, opened: 'overlay' };
}

// Deliver a preview to a tab's overlay, with retry: the first injection
// races listener registration (executeScript resolves on script start,
// not when listeners attach), so a failed delivery is kept pending and
// re-delivered when the script announces lfxpv-ready.
const pendingPreview = new Map(); // tabId -> { path, name }

function deliverPreview(tabId, { path, name }) {
  pendingPreview.set(tabId, { path, name });
  chrome.tabs.sendMessage(tabId, { type: 'lfxpv-show', path, name }, (resp) => {
    if (chrome.runtime.lastError || !resp) {
      // Listener not up yet — stays pending; lfxpv-ready re-delivers.
      return;
    }
    pendingPreview.delete(tabId);
  });
}

// On browser startup, warm the server so the first panel open is instant.
chrome.runtime.onStartup.addListener(() => {
  ensureServer();
});
chrome.runtime.onInstalled.addListener(() => {
  ensureServer();
  // Default pin: C:/ drive root, first in the list. The panel normalizes
  // and merges pins on load, so this only seeds first-run storage.
  chrome.storage.local.get({ pins: [] }, (cfg) => {
    const pins = Array.isArray(cfg.pins) ? cfg.pins : [];
    if (!pins.includes('C:/')) {
      chrome.storage.local.set({ pins: ['C:/', ...pins] });
    }
  });
});
