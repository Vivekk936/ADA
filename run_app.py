import argparse
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = ROOT_DIR / "backend"
FRONTEND_DIR = ROOT_DIR / "frontend"

BACKEND_PORT = 8000
FRONTEND_PORT = 5173

processes: list[subprocess.Popen] = []


def is_port_active(port: int, path: str = "/", host: str = "127.0.0.1") -> bool:
    url = f"http://{host}:{port}{path}"
    try:
        with urllib.request.urlopen(url, timeout=1.0) as resp:
            return resp.status < 500
    except Exception:
        return False


def wait_for_port(port: int, path: str = "/", timeout: float = 25.0, host: str = "127.0.0.1") -> bool:
    start = time.time()
    while time.time() - start < timeout:
        if is_port_active(port, path, host=host):
            return True
        time.sleep(0.5)
    return False


def cleanup(*_):
    print("\n[Ada] Shutting down services cleanly...")
    for p in processes:
        if p.poll() is None:
            try:
                p.terminate()
                p.wait(timeout=3)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass
    print("[Ada] All services terminated.")
    sys.exit(0)


def resolve_python() -> str:
    py_sub = ("Scripts", "python.exe") if sys.platform == "win32" else ("bin", "python")
    for base in (ROOT_DIR / "venv", ROOT_DIR / ".venv", BACKEND_DIR / "venv"):
        candidate = base.joinpath(*py_sub)
        if candidate.exists():
            return str(candidate)
    return sys.executable


def resolve_npx() -> str:
    cmd = "npx.cmd" if sys.platform == "win32" else "npx"
    return shutil.which(cmd) or cmd


def main():
    parser = argparse.ArgumentParser(description="Ada Document Intelligence Agent Launcher")
    parser.add_argument("--web", action="store_true", help="Launch in web browser instead of Electron")
    parser.add_argument("--no-browser", action="store_true", help="Do not open any client window")
    args = parser.parse_args()

    signal.signal(signal.SIGINT, cleanup)
    signal.signal(signal.SIGTERM, cleanup)

    py_exe = resolve_python()
    npx_cmd = resolve_npx()

    # 1. Start FastAPI Backend if not already running
    if is_port_active(BACKEND_PORT, "/health"):
        print(f"[Ada Backend] Already active on port {BACKEND_PORT}. Reusing instance.")
    else:
        print(f"[Ada Backend] Starting FastAPI on 127.0.0.1:{BACKEND_PORT}...")
        backend_p = subprocess.Popen(
            [py_exe, "-m", "uvicorn", "server:app", "--host", "127.0.0.1", "--port", str(BACKEND_PORT)],
            cwd=str(BACKEND_DIR),
        )
        processes.append(backend_p)
        if not wait_for_port(BACKEND_PORT, "/health", timeout=25.0):
            print("[Ada Backend] Warning: backend did not report healthy within timeout.")

    # 2. Start Vite React Frontend if not already running
    if is_port_active(FRONTEND_PORT, "/", host="localhost") or is_port_active(FRONTEND_PORT, "/"):
        print(f"[Ada Frontend] Already active on port {FRONTEND_PORT}. Reusing instance.")
    else:
        print(f"[Ada Frontend] Starting Vite dev server on http://localhost:{FRONTEND_PORT}...")
        frontend_p = subprocess.Popen(
            [npx_cmd, "vite", "--port", str(FRONTEND_PORT)],
            cwd=str(FRONTEND_DIR),
        )
        processes.append(frontend_p)
        if not wait_for_port(FRONTEND_PORT, "/", timeout=25.0, host="localhost"):
            print("[Ada Frontend] Warning: Vite frontend did not respond within timeout.")

    url = f"http://localhost:{FRONTEND_PORT}"
    print("\n=======================================================")
    print("  Ada is running:")
    print(f"  - Frontend UI (Vite):  {url}")
    print(f"  - FastAPI Backend API: http://127.0.0.1:{BACKEND_PORT}")
    print("=======================================================\n")

    if args.no_browser:
        print("[Ada] Running in headless/service mode. Press Ctrl+C to terminate.")
    elif args.web:
        print(f"[Ada] Opening default browser at {url}...")
        webbrowser.open(url)
    else:
        electron_main = FRONTEND_DIR / "electron" / "main.cjs"
        electron_node_modules = FRONTEND_DIR / "node_modules" / "electron"
        if electron_main.exists() and electron_node_modules.exists():
            print("[Ada Desktop] Launching Electron desktop window...")
            try:
                env = os.environ.copy()
                env["NODE_ENV"] = "development"
                electron_p = subprocess.Popen(
                    [npx_cmd, "electron", "."],
                    cwd=str(FRONTEND_DIR),
                    env=env,
                )
                processes.append(electron_p)
                electron_p.wait()
                cleanup()
                return
            except Exception as e:
                print(f"[Ada Desktop] Could not start Electron ({e}). Falling back to browser.")
                webbrowser.open(url)
        else:
            print("[Ada] Opening browser UI...")
            webbrowser.open(url)

    try:
        while True:
            time.sleep(1)
            for p in processes:
                if p.poll() is not None:
                    print(f"[Ada] Warning: A child process exited unexpectedly (code {p.returncode}).")
    except KeyboardInterrupt:
        cleanup()


if __name__ == "__main__":
    main()
