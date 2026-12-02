#!/usr/bin/env python3
"""LazyFileExplorer native messaging host.

Chrome launches this when the extension needs the local file server. It
starts server.py (detached, --no-browser) and immediately reports back,
then exits. Chrome kills the pipe on exit, which is fine: server.py runs
detached with its own console-less process group.

Message protocol (native messaging: 4-byte little-endian length + JSON):
  request:  {"start": true}
  response: {"ok": true, "port": 8737} | {"ok": false, "error": "..."}
"""

import json
import os
import struct
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 8737
URL = f"http://127.0.0.1:{PORT}/api/drives"


def server_alive():
    try:
        urllib.request.urlopen(URL, timeout=1).read()
        return True
    except Exception:
        return False


def start_server():
    if server_alive():
        return {"ok": True, "port": PORT, "already": True}

    launch = os.path.join(HERE, "launch-server.bat")
    # Detached: own process group, no console window, survives this host and
    # Chrome exiting.
    subprocess.Popen(
        ["cmd", "/c", launch],
        cwd=HERE,
        creationflags=subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
    )
    # Wait briefly so the extension gets a truthful answer.
    for _ in range(20):
        if server_alive():
            return {"ok": True, "port": PORT, "already": False}
        time.sleep(0.25)
    return {"ok": False, "error": "server did not start"}


def read_message():
    raw = sys.stdin.buffer.read(4)
    if not raw or len(raw) < 4:
        return None
    (length,) = struct.unpack("<I", raw)
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))


def write_message(obj):
    data = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def main():
    msg = read_message()
    if not msg or not msg.get("start"):
        write_message({"ok": False, "error": "bad request"})
        return
    write_message(start_server())


if __name__ == "__main__":
    main()
