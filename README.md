# LazyFileExplorer

A file explorer that lives inside Chrome. Press **Ctrl+B** (or click the
extension's toolbar button) and a file browser panel appears on the right
side of whatever website you're on. Click a file to preview it right there
on the page — images, PDFs, and text — or open it in a real Chrome tab.
Your favorite folders can be pinned for one-click access, just like
bookmarks.

## What is this, in plain terms?

Normally, Chrome can only see the internet — it can't browse the files on
your own computer. LazyFileExplorer adds that missing piece:

- **A panel in Chrome** (Ctrl+B or the toolbar button) shows your drives
  and folders as a tree, like the left sidebar of VS Code or Jupyter.
- **A tiny helper program** runs quietly on your machine and reads your
  files when you ask it to. It only reads — it never modifies, deletes, or
  uploads anything. Chrome starts and stops it automatically; you never
  run it yourself.
- **Clicking a file** shows it in a big preview window on the page you're
  on (with ←/→ arrows to flip through the files in that folder, like a
  photo gallery). Press Enter or double-click to open it in a real tab.
- **Pin folders** you visit often — they appear at the top of the tree,
  saved across all your Chrome windows. `C:/` is always pinned.

It works on every page — including the new tab page — and it works
offline: nothing you do here touches the internet.

## Prerequisites

Before the panel can show your files, two one-time things are needed:

1. **Google Chrome** (or a Chromium-based browser that supports side
   panels), on your preferred OS.
2. **Python 3** installed and on your PATH. The helper program is a
   single Python file using only the standard library — `python` must be
   runnable from a command prompt. (Check with `python --version`. The
   installer from [python.org](https://python.org) has a checkbox for
   this: *Add python to PATH*.)
3. **Git**, to download the repository. (Get it from
   [git-scm.com](https://git-scm.com); the installer's defaults are fine.)

## Installation

Open a terminal (Windows: press the Start button, type `cmd`, press
Enter), then run these commands one by one.

**Step 1 — download the repository:**

```
git clone https://github.com/am-verril/LazyFileExplorer.git
```

This creates a `LazyFileExplorer` folder inside whatever folder the
terminal was in (on Windows, typically `C:\Users\<you>\LazyFileExplorer`).

No Git? Download it as a ZIP instead: open
<https://github.com/am-verril/LazyFileExplorer>, click the green **Code**
button, **Download ZIP**, then right-click the ZIP → *Extract all…*.
Everything below works the same — just skip the `cd` into a folder you
didn't clone.

**Step 2 — go into the folder:**

```
cd LazyFileExplorer
```

**Step 3 — run the one-time setup:**

```
python install.py
```

This writes the native-messaging manifest with your machine's paths and
registers it with Chrome (current user only — no admin rights needed,
nothing is installed outside the repository folder). It takes a few
seconds and is safe to re-run anytime.

**Step 4 — load the extension in Chrome:**

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (toggle, top right).
3. Click **Load unpacked**.
4. Select the `extension` folder *inside* the repository
   (e.g. `C:\Users\<you>\LazyFileExplorer\extension`).

**Step 5 — you're done.** Press **Ctrl+B** on any page (or click the
LazyFileExplorer toolbar icon) and the file panel opens. Chrome handles
everything from here — including starting the helper program
automatically whenever it's needed.

> **Updating:** `git pull`, run `python install.py` again, then click the
> ↻ reload button on the LazyFileExplorer card in `chrome://extensions`.

## Daily use

- **Ctrl+B** or the **toolbar button** opens the panel on the current
  tab. Ctrl+B closes it again. (The panel sits on the right — Chrome's
  side panels are right-docked only.)
- **Clicking a folder** expands it; the view jumps to its contents.
- **Clicking a pinned folder** expands the whole path from `C:` down to
  it. **C:/ is pinned by default** and cannot be unpinned. Hover a folder
  row and click the pin icon to pin/unpin your own — pins are shared live
  across all Chrome windows.
- **Clicking a file previews it on the page**, next to the panel: a bar
  on top with **←/→** to step through the folder's files, an **Open in a
  new tab** button, and **✕** to close the preview and restore the site.
  **Enter / double-click** opens a real tab. On pages where previewing
  isn't possible (`chrome://` pages, the Web Store), the file opens in a
  tab directly.
- The **←/→ buttons next to the path box** go back/forward through
  folders you've visited; ↻ reloads the tree.
- Keyboard: **↑/↓** move through tree rows, **Tab** cycles, **Enter**
  previews the focused file, and in a preview: **←/→** step files,
  **Enter** opens a tab, **Esc** closes.
- **Offline**: folders you've browsed before are cached, so the tree
  works even when the helper isn't running. First open per Chrome session
  may show "Starting server…" for a second.

## Architecture

```
install.py           One-time setup: writes the native-host manifest and registers it
extension/            Chrome extension
  manifest.json         sidePanel + nativeMessaging + scripting + Ctrl+B command
  panel.html/js/css     the side panel: file tree, pins, navigation
  preview.js/css        full-window preview overlay injected into the active tab
  background.js         starts the server; Ctrl+B → panel; injects previews; file proxy
native/               Native messaging host (Chrome-launched)
  host.py               starts the server detached, reports back, exits
  host.bat              executable shim Chrome invokes
  launch-server.bat     runs `pythonw server.py 8737 --no-browser`
  com.lazyfileexplorer.host.json   host manifest (allowed extension ID)
server.py             Local HTTP server (threaded, stdlib, read-only, CORS+PNA)
web/                  Standalone full-page explorer at http://localhost:8737
```

Security notes: the server binds to 127.0.0.1 only (not reachable from
other machines), is strictly read-only, and uses only the Python standard
library. The extension requests only the permissions it needs
(storage, native messaging, side panel, scripting).

## Manual run (optional)

`python server.py` starts the server by hand and opens the standalone
explorer page at `http://localhost:8737` — useful for debugging or when
Chrome isn't running.
