# LazyFileExplorer

A file explorer that lives inside Chrome. Press Ctrl+B or click the
extension button and a panel will appear on the right
side of your Chrome Window. 

<img width="2553" height="1344" alt="Screenshot 2026-12-04 100023" src="https://github.com/user-attachments/assets/b129eb99-6a2c-47d4-9cce-b37aa9c6a156" />

## Features

- Save a few clicks (by not having to open your File Explorer)
- Preview images, PDFs, and text files on Chrome
- Edit text files right from Chrome
- Pin your favorite folders.
- Organize files, rename, delete, duplicate. Right-click for Copy and
  Paste (within the panel) and Open file location (an Explorer window
  with the item selected). Drag rows onto folders to move them.
- Drag a file out of the panel: dropping it on the desktop, Explorer, or
  another app downloads it there. Dropping it on a web page delivers the
  file's path as text (browsers do not allow script-initiated drags to
  carry real file bytes onto form upload inputs — a Chrome platform
  limit, not an extension choice).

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
- click the green **Code** button in the repository
- **Download ZIP**
- Right-click the ZIP → *Extract all…*.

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

## Updates

On the folder, run `git pull`, then run `python install.py` again, then click the
↻ reload button on the LazyFileExplorer card in `chrome://extensions`.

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
