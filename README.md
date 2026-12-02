# LazyFileExplorer

A Jupyter-style file browser sidebar for real Chrome. Chrome stays Chrome —
the extension injects a dark file-tree sidebar into any page; Ctrl+B toggles
it, and clicking a file opens it in a real Chrome tab. A tiny local server
(read-only, stdlib only) provides filesystem access, and **Chrome starts it
automatically via Native Messaging** — no manual `python server.py`.

## One-time setup

1. **Load the extension**: `chrome://extensions` → Developer mode →
   *Load unpacked* → select the `extension/` folder. The manifest contains a
   pinned key, so the extension ID is stable (`ngpjdlfhjfoekaegncdkpincaakaiibh`),
   which the native host registration depends on.
2. **Native host registration** (already done on this machine, recorded in
   `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.lazyfileexplorer.host`):
   points Chrome at `native/com.lazyfileexplorer.host.json`. On another
   machine, re-register with:
   ```python
   python -c "import winreg; k = winreg.CreateKey(winreg.HKEY_CURRENT_USER, r'Software\Google\Chrome\NativeMessagingHosts\com.lazyfileexplorer.host'); winreg.SetValueEx(k, None, 0, winreg.REG_SZ, r'<ABSOLUTE PATH>\native\com.lazyfileexplorer.host.json')"
   ```
3. Reload the extension after any of its files change.

## Daily use

- Browse as usual. **Ctrl+B** (or the toolbar button) toggles the sidebar on
  any http/https page. The design is discreet: no new-tab takeover — Chrome's
  default new tab stays as-is — and the sidebar only exists when you summon it.
- The first open per Chrome session may show "Starting server…" for a second
  while the extension launches the server in the background (detached,
  windowless `pythonw`). Chrome also warms it on startup.
- Click folders to expand; click a file to open it in a new Chrome tab
  (images, PDFs, text, anything Chrome renders).
- Hidden sidebar? A thin tab on the left edge reopens it. Drag the sidebar's
  right edge to resize.
- **Pin folders**: hover a folder row in the tree and click the small pin
  icon on its right edge. Pinned folders appear as quick-access entries at
  the top of the tree; click one to jump there, click its ✕ to unpin.
- The server runs only when Chrome is running (started on demand, dies when
  Chrome closes it or you reboot). It binds to 127.0.0.1, is read-only, and
  uses only the Python standard library.

## Architecture

```
extension/            Chrome extension
  manifest.json         pinned key; content script + nativeMessaging
  sidebar.js            the Jupyter-style tree sidebar (injected into pages)
  sidebar.css           namespaced #lfx-* styles, no host-page interference
  background.js         toolbar toggle; auto-starts the server via native host
native/               Native messaging host (Chrome-launched)
  host.py               starts the server detached, reports back, exits
  host.bat              executable shim Chrome invokes
  launch-server.bat     runs `pythonw server.py 8737 --no-browser`
  com.lazyfileexplorer.host.json   host manifest (allowed extension ID)
server.py             Local HTTP server (threaded, stdlib, read-only, CORS+PNA)
web/                  Standalone full-page explorer at http://localhost:8737
```

## Manual run (optional)

`python server.py` still works and opens the standalone explorer page —
useful for debugging or when Chrome isn't running.
