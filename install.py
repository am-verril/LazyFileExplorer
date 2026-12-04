#!/usr/bin/env python3
"""LazyFileExplorer one-time setup.

Does everything a new user needs after cloning the repository:

1. Checks that Python 3 is available.
2. Writes native/com.lazyfileexplorer.host.json with this machine's
   absolute paths (the checked-in copy belongs to the original author).
3. Registers the native messaging host in the Windows registry
   (HKCU, no admin rights needed) so Chrome can start the local server.

Run once from the repository root:
    python install.py

After it finishes, load the extension in Chrome (chrome://extensions,
Developer mode, Load unpacked, select the extension/ folder).
"""

import json
import os
import sys

REPO = os.path.dirname(os.path.abspath(__file__))
HOST_NAME = "com.lazyfileexplorer.host"
HOST_JSON = os.path.join(REPO, "native", HOST_NAME + ".json")
# Pinned by the manifest's public key: every install gets this extension ID.
# The manifest key pins this ID... but an unpacked install may end up under
# a different ID if the folder was re-keyed; both are whitelisted.
EXTENSION_IDS = [
    "ngpjdlfhjfoekaegncdkpincaakaiibh",
    "ibajfjmpabeeaijaobofhifeghjocnac",
]

REG_PATH = "Software\\Google\\Chrome\\NativeMessagingHosts\\" + HOST_NAME


def main():
    if sys.version_info < (3,):
        print("Python 3 is required. Install it from https://python.org "
              "(check 'Add python to PATH' in the installer), then rerun.")
        sys.exit(1)

    # 1. Write the host manifest with this machine's paths.
    host_bat = os.path.join(REPO, "native", "host.bat")
    if not os.path.exists(host_bat):
        print("Setup must run from the repository root (native/ not found).")
        sys.exit(1)
    manifest = {
        "name": HOST_NAME,
        "description": "LazyFileExplorer local server launcher",
        "path": host_bat,
        "type": "stdio",
        "allowed_origins": ["chrome-extension://" + eid + "/" for eid in EXTENSION_IDS],
    }
    with open(HOST_JSON, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print("1/2  Native host manifest written: " + HOST_JSON)

    # 2. Register it so Chrome can find it (current user only, no admin).
    try:
        import winreg
    except ImportError:
        print("This script currently supports Windows only. On macOS/Linux,")
        print("register " + HOST_JSON + " in the appropriate native")
        print("messaging hosts directory manually.")
        sys.exit(1)

    try:
        key = winreg.CreateKey(winreg.HKEY_CURRENT_USER, REG_PATH)
        winreg.SetValueEx(key, None, 0, winreg.REG_SZ, HOST_JSON)
        winreg.CloseKey(key)
    except OSError as e:
        print("Could not write the registry entry: " + str(e))
        print("Run this script again from a regular terminal (no admin needed).")
        sys.exit(1)
    print("2/2  Registered in the Windows registry (current user).")

    print()
    print("Setup complete. Last step — load the extension in Chrome:")
    print("  1. Open chrome://extensions")
    print("  2. Turn on 'Developer mode' (top right)")
    print("  3. Click 'Load unpacked' and select:")
    print("     " + os.path.join(REPO, "extension"))
    print()
    print("Then press Ctrl+B on any page to open LazyFileExplorer.")


if __name__ == "__main__":
    main()
