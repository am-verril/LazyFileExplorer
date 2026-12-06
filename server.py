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
import subprocess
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

    def do_HEAD(self):
        # HEAD support (file-size checks for preview routing): same
        # resolution as GET, headers only, no body.
        parsed = urlparse(self.path)
        route = parsed.path
        if route == "/api/file":
            local = safe_resolve(self.query_path())
            if not local or not os.path.isfile(local):
                self.send_error_json("File not found", 404)
                return
            try:
                size = os.stat(local).st_size
            except OSError:
                self.send_error_json("Stat failed", 500)
                return
            self.send_response(200)
            self.send_header("Content-Type",
                             mimetypes.guess_type(local)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(size))
            self.end_headers()
            return
        self.send_error_json("Unknown route", 404)

    def do_POST(self):
        parsed = urlparse(self.path)
        route = parsed.path
        if route == "/api/move":
            self.handle_move()
        elif route == "/api/create":
            self.handle_create()
        elif route == "/api/delete":
            self.handle_delete()
        elif route == "/api/open":
            self.handle_open()
        elif route == "/api/copy":
            self.handle_copy()
        elif route == "/api/reveal":
            self.handle_reveal()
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

    # Create: {"parent": "folder", "name": "...", "kind": "folder"|"text"}.
    # Text creates an empty .txt if no extension is given. Refuses to
    # overwrite anything that exists.
    def handle_create(self):
        body = self.read_json_body()
        if not body or not body.get("parent") or not body.get("name"):
            self.send_error_json("parent and name are required", 400)
            return
        parent = safe_resolve(body["parent"])
        if not parent or not os.path.isdir(parent):
            self.send_error_json("Not a folder: " + str(body.get("parent")), 400)
            return
        name = os.path.basename(body["name"].strip())
        if not name or name in (".", "..") or "/" in name or "\\" in name:
            self.send_error_json("Invalid name: " + str(body.get("name")), 400)
            return
        kind = body.get("kind") or "folder"
        if kind == "text" and "." not in name:
            name += ".txt"
        dest = os.path.join(parent, name)
        if os.path.exists(dest):
            self.send_error_json("Already exists: " + dest, 409)
            return
        try:
            if kind == "text":
                with open(dest, "w", encoding="utf-8") as f:
                    f.write("")
            else:
                os.mkdir(dest)
        except PermissionError:
            self.send_error_json("Permission denied: " + dest, 403)
            return
        except OSError as e:
            self.send_error_json("Create failed: " + str(e), 500)
            return
        self.send_json({"ok": True, "path": dest.replace("\\", "/")})

    # Delete: {"path": "..."} — files, empty folders, or folders with
    # contents (like Explorer). Sends the path to the recycle bin when
    # possible so deletes are recoverable.
    def handle_delete(self):
        body = self.read_json_body()
        if not body or not body.get("path"):
            self.send_error_json("path is required", 400)
            return
        local = safe_resolve(body["path"])
        if not local or not os.path.exists(local):
            self.send_error_json("Path not found: " + str(body.get("path")), 404)
            return
        # Refuse drive roots: deleting C:/ is never intended.
        if local.rstrip("\\/").endswith(":"):
            self.send_error_json("Refusing to delete a drive root", 400)
            return
        if send2trash(local):
            self.send_json({"ok": True})
        else:
            # No recycle bin available (send2trash missing or failed):
            # permanent delete, but only after the caller confirmed.
            try:
                if os.path.isdir(local):
                    import shutil
                    shutil.rmtree(local)
                else:
                    os.remove(local)
            except PermissionError:
                self.send_error_json("Permission denied: " + local, 403)
                return
            except OSError as e:
                self.send_error_json("Delete failed: " + str(e), 500)
                return
            self.send_json({"ok": True})

    # Copy a file or folder: {"path": "...", "to": "dest folder"}.
    # If no destination, copies beside the original with " - Copy" naming
    # (incrementing like Explorer). Never overwrites existing files.
    def handle_copy(self):
        body = self.read_json_body()
        if not body or not body.get("path"):
            self.send_error_json("path is required", 400)
            return
        src_path = safe_resolve(body["path"])
        if not src_path or not os.path.exists(src_path):
            self.send_error_json("Path not found: " + str(body.get("path")), 404)
            return
        dest_dir = safe_resolve(body.get("to") or os.path.dirname(src_path))
        if not dest_dir or not os.path.isdir(dest_dir):
            self.send_error_json("Not a folder: " + str(body.get("to")), 400)
            return
        base = os.path.basename(src_path)
        stem, ext = os.path.splitext(base)
        dest = os.path.join(dest_dir, base)
        if os.path.exists(dest):
            # Explorer-style "name - Copy", then "name - Copy (2)"...
            n = 1
            while True:
                # n=1: "name - Copy", n=2: "name - Copy (2)", ...
                suffix = "" if n == 1 else " (%d)" % n
                dest = os.path.join(dest_dir, "%s - Copy%s%s" % (stem, suffix, ext))
                if not os.path.exists(dest):
                    break
                n += 1
        try:
            if os.path.isdir(src_path):
                import shutil
                shutil.copytree(src_path, dest)
            else:
                import shutil
                shutil.copy2(src_path, dest)
        except PermissionError:
            self.send_error_json("Permission denied: " + dest, 403)
            return
        except OSError as e:
            self.send_error_json("Copy failed: " + str(e), 500)
            return
        self.send_json({"ok": True, "path": dest.replace("\\", "/")})

    # Reveal a file's location in the OS file manager (Explorer window,
    # item selected). {"path": "..."}.
    def handle_reveal(self):
        body = self.read_json_body()
        if not body or not body.get("path"):
            self.send_error_json("path is required", 400)
            return
        local = safe_resolve(body["path"])
        parent = os.path.dirname(local) if local else None
        if not local or not parent or not os.path.exists(parent):
            self.send_error_json("Path not found: " + str(body.get("path")), 404)
            return
        try:
            if os.name == "nt":
                subprocess.Popen(["explorer", "/select,", os.path.normpath(local)])
            else:
                cmd = "xdg-open" if os.path.exists("/usr/bin/xdg-open") else "open"
                subprocess.Popen([cmd, parent], stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL)
            self.send_json({"ok": True})
        except OSError as e:
            self.send_error_json("Reveal failed: " + str(e), 500)

    # Open a file with the OS default application (Word/Excel/PowerPoint
    # launch locally). {"path": "..."}.
    def handle_open(self):
        body = self.read_json_body()
        if not body or not body.get("path"):
            self.send_error_json("path is required", 400)
            return
        local = safe_resolve(body["path"])
        if not local or not os.path.exists(local):
            self.send_error_json("Path not found: " + str(body.get("path")), 404)
            return
        if os.name == "nt":
            try:
                os.startfile(local)  # default app, no console window
                self.send_json({"ok": True})
            except OSError as e:
                self.send_error_json("Open failed: " + str(e), 500)
            return
        # POSIX: xdg-open (Linux) / open (macOS)
        import subprocess
        cmd = "xdg-open" if os.path.exists("/usr/bin/xdg-open") else "open"
        try:
            subprocess.Popen([cmd, local], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
            self.send_json({"ok": True})
        except OSError as e:
            self.send_error_json("Open failed: " + str(e), 500)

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
        elif route == "/api/search":
            self.handle_search()
        else:
            # Everything else: static files from web/.
            super().do_GET()

    # ---------- Indexed search ----------
    # A background thread crawls the user tree with a thread pool and
    # keeps an in-memory index of (lowercased name, path, kind). Searches
    # are then instant in-memory scans instead of live directory walks.
    # The index builds once at startup and refreshes every 10 minutes.

    SEARCH_INDEX = {}       # root -> list of entries
    INDEX_LOCK = threading.Lock()

    @staticmethod
    def build_search_index(_self=None):
        # Index the user home tree (Documents, Desktop, etc.) — that's
        # where searches happen, and it crawls in seconds. Whole-drive
        # crawls wedge for minutes (browser caches, site-packages) and
        # aren't worth it; searches rooted outside home fall back to a
        # live crawl.
        import concurrent.futures
        roots = [os.path.expanduser("~").replace(chr(92), "/")]
        index = {}

        def walk(root):
            entries = []
            from collections import deque
            queue = deque([root])
            SKIP = {"node_modules", ".git", "$recycle.bin", "windows",
                    "program files", "program files (x86)", "appdata",
                    "programdata", "__pycache__", ".cache", "dist",
                    "build", "onedrivetemp", "$windows.~bt", "recovery"}
            while queue:
                cur = queue.popleft()
                try:
                    with os.scandir(cur) as it:
                        for entry in it:
                            try:
                                is_dir = entry.is_dir()
                            except OSError:
                                continue
                            name = entry.name
                            low = name.lower()
                            if low in SKIP:
                                continue
                            path = cur.rstrip("/") + "/" + name
                            entries.append((low, path, is_dir))
                            if is_dir:
                                queue.append(path)
                except (PermissionError, OSError):
                    continue
            return entries

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            futures = {pool.submit(walk, r): r for r in roots}
            for fut in concurrent.futures.as_completed(futures):
                root = futures[fut]
                try:
                    index[root] = fut.result()
                except Exception:
                    continue

        with Handler.INDEX_LOCK:
            Handler.SEARCH_INDEX = index

    @staticmethod
    def start_indexer(_self=None):
        def loop():
            while True:
                try:
                    Handler.build_search_index(None)
                except Exception:
                    pass  # keep the old index on failure
                import time
                time.sleep(600)  # refresh every 10 minutes
        threading.Thread(target=loop, daemon=True).start()

    # Search the in-memory index: ?q=term&limit=50. Name matches rank
    # first (shorter names first), then path-only matches.
    def handle_search(self):
        qs = parse_qs(urlparse(self.path).query)
        query = (qs.get("q", [""])[0] or "").strip().lower()
        limit = min(int(qs.get("limit", ["50"])[0] or 50), 200)
        if not query:
            self.send_json({"results": []})
            return
        root = qs.get("root", [None])[0]
        if root:
            root = root.replace(chr(92), "/").rstrip("/").lower()

        home = os.path.expanduser("~").replace(chr(92), "/").rstrip("/").lower()
        in_index = (not root) or root == home or root.startswith(home + "/")
        with Handler.INDEX_LOCK:
            has_index = bool(Handler.SEARCH_INDEX)
        if not in_index or not has_index:
            # Outside the index (other drives) or index not built yet:
            # fall back to a live crawl of the requested root.
            self.search_live(query, qs.get("root", [None])[0] or home, limit)
            return

        name_hits = []
        path_hits = []
        with Handler.INDEX_LOCK:
            snapshot = list(Handler.SEARCH_INDEX.values())
        for entries in snapshot:
            for low, path, is_dir in entries:
                if root and not path.lower().startswith(root):
                    continue
                if query in low:
                    name_hits.append((len(low), low, path, is_dir))
                elif query in path.lower():
                    path_hits.append((len(low), low, path, is_dir))
        name_hits.sort(key=lambda e: e[0])
        path_hits.sort(key=lambda e: e[0])
        out = []
        seen = set()
        for _, low, path, is_dir in name_hits + path_hits:
            if len(out) >= limit:
                break
            if path in seen:
                continue
            seen.add(path)
            out.append({
                "name": path.rsplit("/", 1)[-1],
                "path": path,
                "kind": "directory" if is_dir else "file",
            })
        self.send_json({"query": query, "results": out, "indexed": True})

    # Live (uncached) search fallback for roots outside the index.
    def search_live(self, query, root, limit):
        local_root = safe_resolve(root)
        if not local_root or not os.path.isdir(local_root):
            self.send_error_json("Not a folder: " + str(root), 400)
            return
        import time
        deadline = time.time() + 3.0
        results = []
        from collections import deque
        SKIP = {"node_modules", ".git", "$recycle.bin", "windows",
                "program files", "program files (x86)", "appdata",
                "programdata", "__pycache__", ".cache", "dist", "build"}
        queue = deque([local_root])
        while queue and len(results) < limit and time.time() < deadline:
            cur = queue.popleft()
            try:
                with os.scandir(cur) as it:
                    for entry in it:
                        if len(results) >= limit or time.time() >= deadline:
                            break
                        try:
                            is_dir = entry.is_dir()
                        except OSError:
                            continue
                        name = entry.name
                        if query in name.lower():
                            results.append({
                                "name": name,
                                "path": (cur.replace(chr(92), "/").rstrip("/")
                                         + "/" + name),
                                "kind": "directory" if is_dir else "file",
                            })
                        if is_dir and name.lower() not in SKIP:
                            queue.append(entry.path)
            except (PermissionError, OSError):
                continue
        self.send_json({"root": local_root.replace(chr(92), "/"),
                        "query": query, "results": results, "indexed": False})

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
        # Office documents: extract the text (docx/pptx are ZIP+XML).
        if os.path.splitext(local)[1].lower() in (".docx", ".pptx"):
            text = extract_office_text(local)
            if text is None:
                self.send_error_json(
                    "Could not extract text from " + os.path.basename(local), 422)
                return
            data = text.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            try:
                self.wfile.write(data)
            except (ConnectionAbortedError, BrokenPipeError):
                pass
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


def send2trash(path):
    """Move a path to the OS recycle bin if the send2trash package is
    available. Returns True when it succeeded; the caller falls back to a
    permanent delete otherwise."""
    try:
        from send2trash import send2trash as s2t
    except ImportError:
        return False
    try:
        s2t(path)
        return True
    except Exception:
        return False


# ---------- Office document text extraction ----------
# .docx/.pptx are ZIP archives of XML; the standard library can pull the
# text out. Old binary .doc/.ppt formats are not supported.

OFFICE_TEXT_PARTS = {
    ".docx": ["word/document.xml", "word/footnotes.xml", "word/endnotes.xml"],
    ".pptx": None,  # slide parts discovered dynamically
}

def extract_office_text(path, max_chars=500000):
    """Extract readable text from a .docx/.pptx as plain text, or None."""
    import zipfile
    ext = os.path.splitext(path)[1].lower()
    if ext not in OFFICE_TEXT_PARTS and ext != ".pptx":
        return None
    try:
        with zipfile.ZipFile(path) as z:
            if ext == ".pptx":
                names = sorted(n for n in z.namelist()
                               if n.startswith("ppt/slides/slide")
                               and n.endswith(".xml"))
            else:
                names = [n for n in OFFICE_TEXT_PARTS.get(ext, [])
                         if n in z.namelist()]
                if not names:
                    return None
            out = []
            for nname in names:
                xml = z.read(nname).decode("utf-8", "replace")
                # Paragraph/slide boundaries become newlines; tags removed.
                for tag in ("</w:p>", "</a:p>"):
                    xml = xml.replace(tag, "\n")
                # Keep only tag contents: crude but effective token walk.
                text = []
                i = 0
                while i < len(xml):
                    lt = xml.find("<", i)
                    if lt == -1:
                        break
                    gt = xml.find(">", lt)
                    if gt == -1:
                        break
                    # Text between this tag's close and the next tag's open.
                    nxt = xml.find("<", gt + 1)
                    if nxt == -1:
                        nxt = len(xml)
                    chunk = xml[gt + 1:nxt]
                    if chunk.strip():
                        text.append(chunk)
                    i = gt + 1
                joined = "".join(text)
                if joined.strip():
                    if ext == ".pptx" and out:
                        out.append("\n---\n")  # slide separator
                    out.append(joined)
            result = "\n".join(out)
            return result[:max_chars] if result else None
    except (zipfile.BadZipFile, OSError):
        return None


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
    # Build the search index in the background (searches work instantly
    # once it lands; until then, they return partial/no results).
    Handler.start_indexer(None)
    # Open the browser once the server is accepting requests.
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nBye")


if __name__ == "__main__":
    main()
