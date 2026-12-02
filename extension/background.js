// Background service worker: starts the local server via native messaging
// when the extension needs it, and toggles the sidebar on toolbar click.

const NATIVE_HOST = 'com.lazyfileexplorer.host';
const SERVER = 'http://localhost:8737';

// Remember native-messaging port + pending callers while a start is in flight.
let hostPort = null;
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

// Messages from the content script.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'lfx-ensure-server') {
    ensureServer().then((up) => sendResponse({ up }));
    return true; // async response
  }
  if (msg && msg.type === 'lfx-toggle') {
    // No-op here; toolbar toggle is handled below via action click.
  }
});

// Toolbar button: toggle the sidebar on the active page.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id || !tab.url || !/^https?:/i.test(tab.url)) {
    return; // no injectable page (chrome://, file://, web store, etc.)
  }
  // File-viewer tabs (where PDFs render full-window) have no sidebar to
  // toggle — the content script never builds one there.
  let url;
  try { url = new URL(tab.url); } catch (e) { return; }
  if (url.origin === SERVER && url.pathname === '/api/file') {
    return;
  }
  // Make sure the server is up before the sidebar tries to render.
  await ensureServer();
  chrome.tabs.sendMessage(tab.id, { type: 'lfx-toggle' });
});

// On browser startup, warm the server so the first sidebar open is instant.
chrome.runtime.onStartup.addListener(() => {
  ensureServer();
});
chrome.runtime.onInstalled.addListener(() => {
  ensureServer();
});
