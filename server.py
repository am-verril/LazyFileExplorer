#!/usr/bin/env python3
"""LazyFileExplorer local server.

Serves the explorer web UI and a small JSON API for browsing the local
filesystem. Read-only: it lists directories and streams file contents with
correct MIME types so Chrome can render images, PDFs, and text inline.

Run:  python server.py [port] [--no-browser]
      default port 8737. --no-browser skips opening a tab (used when Chrome
      launches the server itself via native messaging).
Open: http://localhost:8737
"""

import json
import mimetypes
import os
import sys
import threading
import webbrowser
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import unquote, urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
WEBROOT = os.path.join(HERE, "web")

# Everything the viewer pane can display inline. Other files fall back to
# plain-text preview client-side.
TEXT_PREVIEW_EXT = {
    ".txt", ".md", ".markdown", ".log", ".csv", ".tsv", ".json", ".xml", ".yml",
    ".yaml", ".ini", ".cfg", ".conf", ".toml", ".py", ".js", ".ts", ".jsx",
    ".tsx", ".css", ".html", ".htm", ".sh", ".bat", ".ps1", ".c", ".cpp", ".h",
    ".cs", ".java", ".go", ".rs", ".rb", ".php", ".sql", ".r", ".swift",
    ".kt", ".vue", ".env",
}

mimetypes.add_type("application/markdown", ".md")
mimetypes.add_type("application/markdown", ".markdown")


def safe_resolve(path_param):
    """Turn an ?path= parameter into an absolute local path, or None."""
    if not path_param:
        return None
    p = unquote(path_param)
    # Accept both URL-style (C:/x/y) and Windows-style (C:\\x\\y) input.
    p = p.replace("\\", "/")
    # Windows drive roots may arrive as "C:" (the trailing slash got dropped).
    if len(p) >= 2 and p[1] == ":" and (len(p) == 2 or p[2] != "/"):
        p = p[:2] + "/" + p[2:]
    return os.path.abspath(p)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEBROOT, **kwargs)

    # ---------- helpers ----------

    def send_cors(self):
        # The extension's content script fetches this server from http(s)
        # pages (cross-origin, and localhost from a private-network page).
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def end_headers(self):
        # CORS on every response, including static files and streams.
        self.send_cors()
        super().end_headers()

    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, message, status=400):
        self.send_json({"error": message}, status)

    def query_path(self):
        qs = parse_qs(urlparse(self.path).query)
        return qs.get("path", [None])[0]

    def log_message(self, fmt, *args):
        # Keep the console quiet: one line per request, no headers.
        sys.stderr.write("%s %s\n" % (self.command, self.path))

    # ---------- API ----------

    def do_OPTIONS(self):
        # Preflight for cross-origin fetches from the content script.
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def read_json_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 10 * 1024 * 1024:
            return None
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None

    def do_POST(self):
        parsed = urlparse(self.path)
        route = parsed.path
        if route == "/api/move":
            self.handle_move()
        else:
            self.send_error_json("Unknown route: " + route, 404)

    def do_PUT(self):
        parsed = urlparse(self.path)
        route = parsed.path
        if route == "/api/save":
            self.handle_save()
        else:
            self.send_error_json("Unknown route: " + route, 404)

    # Move or rename: {"path": "...", "to": "..."}. The destination is the
    # new full path (rename) or the target folder path prefixed by "to:".
    # Refuses to overwrite anything that already exists.
    def handle_move(self):
        body = self.read_json_body()
        if not body or not body.get("path") or not body.get("to"):
            self.send_error_json("path and to are required", 400)
            return
        src = safe_resolve(body["path"])
        if not src or not os.path.exists(src):
            self.send_error_json("Path not found: " + str(body.get("path")), 404)
            return
        to = body["to"]
        # "to" is either a full destination path (rename) or a folder.
        dest_root = safe_resolve(to)
        if dest_root and os.path.isdir(dest_root) and to.rstrip("/").lower() != src.rstrip("\\/").lower():
            # Target is a folder: move into it, keeping the same name.
            dest = os.path.join(dest_root, os.path.basename(src))
        else:
            # Target is the new full path (rename or move-with-new-name).
            dest = dest_root
        if not dest:
            self.send_error_json("Invalid destination: " + str(to), 400)
            return
        if os.path.exists(dest):
            self.send_error_json("Destination already exists: " + dest, 409)
            return
        try:
            os.rename(src, dest)
        except OSError as e:
            self.send_error_json("Move failed: " + str(e), 500)
            return
        self.send_json({"ok": True, "path": dest.replace("\\", "/")})

    # Save text content: {"path": "...", "content": "..."}. Overwrites the
    # given file — this is the explicit text-edit save endpoint.
    def handle_save(self):
        body = self.read_json_body()
        if not body or not body.get("path") or "content" not in body:
            self.send_error_json("path and content are required", 400)
            return
        local = safe_resolve(body["path"])
        if not local:
            self.send_error_json("Invalid path: " + str(body.get("path")), 400)
            return
        try:
            data = (body["content"] or "").encode("utf-8")
        except UnicodeEncodeError as e:
            self.send_error_json("Content is not valid UTF-8 text: " + str(e), 400)
            return
        try:
            with open(local, "w", encoding="utf-8", newline="") as f:
                f.write(body["content"] or "")
        except PermissionError:
            self.send_error_json("Permission denied: " + local, 403)
            return
        except OSError as e:
            self.send_error_json("Save failed: " + str(e), 500)
            return
        self.send_json({"ok": True})

    def do_GET(self):
        parsed = urlparse(self.path)
        route = parsed.path

        if route == "/api/drives":
            self.handle_drives()
        elif route == "/api/userhome":
            self.send_json({"path": os.path.expanduser("~").replace("\\", "/")})
        elif route == "/api/list":
            self.handle_list()
        elif route == "/api/file":
            self.handle_file()
        elif route == "/api/text":
            self.handle_text()
        else:
            # Everything else: static files from web/.
            super().do_GET()

    def handle_drives(self):
        drives = []
        if os.name == "nt":
            import string
            for letter in string.ascii_uppercase:
                drive = letter + ":\\"
                if os.path.exists(drive):
                    try:
                        free = shutil_disk_free(drive)
                        drives.append({"path": letter + ":/", "name": letter + ":",
                                       "free": free, "total": shutil_disk_total(drive)})
                    except OSError:
                        pass
        else:
            drives.append({"path": "/", "name": "/", "free": 0, "total": 0})
        self.send_json({"drives": drives})

    def handle_list(self):
        local = safe_resolve(self.query_path())
        if not local or not os.path.exists(local):
            self.send_error_json("Path not found: " + str(self.query_path()), 404)
            return
        if not os.path.isdir(local):
            self.send_error_json("Not a folder: " + local, 400)
            return
        try:
            entries = []
            with os.scandir(local) as it:
                for entry in it:
                    try:
                        is_dir = entry.is_dir()
                        size = 0 if is_dir else entry.stat().st_size
                        mtime = int(entry.stat().st_mtime * 1000)
                    except OSError:
                        continue  # locked or unreadable entry; skip it
                    entries.append({
                        "name": entry.name,
                        "path": (local.replace("\\", "/").rstrip("/") + "/" + entry.name),
                        "kind": "directory" if is_dir else "file",
                        "size": size,
                        "mtime": mtime,
                    })
            entries.sort(key=lambda e: (e["kind"] != "directory", e["name"].lower()))
            self.send_json({"path": local.replace("\\", "/"), "entries": entries})
        except PermissionError:
            self.send_error_json("Permission denied: " + local, 403)
        except OSError as e:
            self.send_error_json(str(e), 500)

    def handle_file(self):
        local = safe_resolve(self.query_path())
        if not local or not os.path.isfile(local):
            self.send_error_json("File not found: " + str(self.query_path()), 404)
            return
        ext = os.path.splitext(local)[1].lower()
        if ext in TEXT_PREVIEW_EXT:
            ctype = "text/plain; charset=utf-8"
        else:
            ctype = mimetypes.guess_type(local)[0] or "application/octet-stream"
        try:
            f = open(local, "rb")
        except PermissionError:
            self.send_error_json("Permission denied: " + local, 403)
            return
        with f:
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(os.fstat(f.fileno()).st_size))
            # Chrome names the tab after the filename here — without this
            # header it shows "file (xx)" (the URL path, not the file).
            self.send_header(
                "Content-Disposition",
                'inline; filename="%s"' % os.path.basename(local).replace('"', "'"))
            self.end_headers()
            try:
                while True:
                    chunk = f.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            except (ConnectionAbortedError, BrokenPipeError):
                pass  # client navigated away mid-stream

    def handle_text(self):
        # Like /api/file but capped and always text/plain; used for previewing
        # unknown-but-possibly-text files the client doesn't want to iframe.
        local = safe_resolve(self.query_path())
        if not local or not os.path.isfile(local):
            self.send_error_json("File not found: " + str(self.query_path()), 404)
            return
        try:
            with open(local, "rb") as f:
                data = f.read(2 * 1024 * 1024)
        except PermissionError:
            self.send_error_json("Permission denied: " + local, 403)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (ConnectionAbortedError, BrokenPipeError):
            pass


def shutil_disk_free(path):
    import shutil
    return shutil.disk_usage(path).free


def shutil_disk_total(path):
    import shutil
    return shutil.disk_usage(path).total


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    port = int(args[0]) if args else 8737
    open_browser = "--no-browser" not in flags
    # Threaded so a slow/stuck connection (e.g. an aborted file stream) can
    # never block the UI or other requests.
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    url = f"http://localhost:{port}"
    print(f"LazyFileExplorer running at {url} (Ctrl+C to stop)", flush=True)
    # Open the browser once the server is accepting requests.
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nBye")


if __name__ == "__main__":
    main()
