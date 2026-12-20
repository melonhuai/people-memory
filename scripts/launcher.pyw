"""launcher.pyw - what the "People Memory" shortcut runs.

The .pyw ending means Windows runs it with pythonw.exe: no black console window.

1. Is the server already running? (asks http://127.0.0.1:5000/health)
2. If not, start it hidden in the background, and turn on `tailscale serve`.
3. Open the app in its own window (Edge/Chrome "app mode": no tabs or address bar).

With --background it only does steps 1-2. The login shortcut uses that, so your
phone can reach the app as soon as the PC is on, without a window popping up.
"""

import os
import shutil
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = os.environ.get("PM_PORT", "5000")
URL = f"http://127.0.0.1:{PORT}"

# Windows flags: run the server with no window, detached from this launcher.
NO_WINDOW = 0x08000000
DETACHED = 0x00000008


def server_is_up():
    try:
        with urllib.request.urlopen(URL + "/health", timeout=1) as r:
            return r.status == 200
    except OSError:
        return False


def start_server():
    log_dir = os.path.join(ROOT, "data")
    os.makedirs(log_dir, exist_ok=True)
    log = open(os.path.join(log_dir, "server.log"), "a")
    pythonw = sys.executable  # pythonw.exe when launched from the shortcut
    subprocess.Popen(
        [pythonw, "-m", "people_memory.app"],
        cwd=ROOT, stdout=log, stderr=log, creationflags=NO_WINDOW | DETACHED,
    )
    for _ in range(40):              # wait up to ~20 s for it to answer
        if server_is_up():
            return True
        time.sleep(0.5)
    return False


def start_tailscale_serve():
    ts = shutil.which("tailscale") or r"C:\Program Files\Tailscale\tailscale.exe"
    if os.path.exists(ts):
        subprocess.run([ts, "serve", "--bg", PORT], creationflags=NO_WINDOW,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)


def open_app_window():
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    ]
    for browser in candidates:
        if os.path.exists(browser):
            subprocess.Popen([browser, f"--app={URL}", "--window-size=480,820"])
            return
    os.startfile(URL)  # fallback: a normal browser tab


def main():
    if not server_is_up():
        ok = start_server()
        try:
            start_tailscale_serve()
        except Exception:
            pass
        if not ok and "--background" not in sys.argv:
            import ctypes
            ctypes.windll.user32.MessageBoxW(
                0, "people-memory didn't start. See data\\server.log for the error.",
                "People Memory", 0x10)
            return
    if "--background" not in sys.argv:
        open_app_window()


if __name__ == "__main__":
    main()
