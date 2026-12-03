# LazyFileExplorer

A file explorer that lives inside Chrome. Press **Ctrl+B** (or click the
extension's toolbar button) and a panel will appear on the right
side of your Chrome Window. 

## Features

- Save a few clicks (by not having to open your File Explorer)
- Preview images, PDFs, and text files on a Chrome tab.
- Edit text files right in the preview (word wrap, Ctrl+S to save).
- Read Word, PowerPoint, and Excel documents as real rendered pages
  (converted to PDF via the installed Office app) with an extracted-text
  fallback. "Open in a new tab" launches Word/PowerPoint/Excel itself.
  Rendering needs Windows + Office + `pip install pywin32 Send2Trash`.
- Pin your favorite folders.
- Organize files: drag rows onto folders to move them, right-click for
  Rename / Move to / Delete, and create New Folders and Text Documents.
  Deletes go to the Recycle Bin when the optional `pip install Send2Trash`
  package is present (otherwise permanent, after a confirm dialog).

## Prerequisites

1. **Google Chrome** (or a Chromium-based browser that supports side
   panels)
2. **Python 3** installed and on your PATH. The helper program is a
   single Python file using only the standard library — `python` must be
   runnable from a command prompt. (Check with `python --version`. The
   installer from [python.org](https://python.org) has a checkbox for
   this: *Add python to PATH*.)
3. **Git** (optional)

## Installation


**Step 1 — download the repository:**

Run this on the terminal:
```
git clone https://github.com/am-verril/LazyFileExplorer.git
```

Or download the repository as a ZIP:
open <https://github.com/am-verril/LazyFileExplorer>, click the green **Code**
button, **Download ZIP**, then right-click the ZIP → *Extract all…*.
Everything below works the same — just skip the `cd` into a folder you
didn't clone.

**Step 2 — go into the folder:**

Go to the folder in the terminal:
```
cd LazyFileExplorer
```

**Step 3**

Run this code in the terminal:
```
python install.py
```

**Step 4 — load the extension in Chrome:**

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (toggle, top right).
3. Click **Load unpacked**.
4. Select the `extension` folder *inside* the repository
   (e.g. `C:\Users\<you>\LazyFileExplorer\extension`).

> **Updating:** `git pull`, run `python install.py` again, then click the
> ↻ reload button on the LazyFileExplorer card in `chrome://extensions`.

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
