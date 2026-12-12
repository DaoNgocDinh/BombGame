"""One-command local launcher for the generated web application.

Builds the React frontend (when present and not yet built), mounts its static bundle
onto the generated FastAPI backend at '/', and runs uvicorn on 127.0.0.1.
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import shutil
import subprocess
import sys
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND_REL = 'app/backend/main.py'
FRONTEND_REL = 'app/frontend'
PROJECT_TITLE = 'BOMBANANA! — Game Co-op 3 Chú Khỉ Gỡ Bom (Online 1 Phòng)'


def ensure_frontend_built(skip_build: bool = False) -> Path | None:
    if not FRONTEND_REL:
        return None
    fe_dir = ROOT / FRONTEND_REL
    if not (fe_dir / "package.json").is_file():
        return None
    dist_dir = fe_dir / "dist"
    if (dist_dir / "index.html").is_file() or skip_build:
        return dist_dir if (dist_dir / "index.html").is_file() else None
    npm = shutil.which("npm")
    if not npm:
        print("[WARN] Không tìm thấy npm trong PATH; bỏ qua bước build frontend.", file=sys.stderr)
        return None
    install_cmd = [npm, "ci", "--no-audit", "--no-fund"] if (fe_dir / "package-lock.json").is_file() else [
        npm, "install", "--no-audit", "--no-fund",
    ]
    print(f"[1/2] Installing frontend dependencies in {fe_dir}...")
    subprocess.run(install_cmd, cwd=fe_dir, check=True)
    print(f"[2/2] Building React frontend in {fe_dir}...")
    subprocess.run([npm, "run", "build"], cwd=fe_dir, check=True)
    return dist_dir if (dist_dir / "index.html").is_file() else None


def load_fastapi_app(dist_dir: Path | None):
    from fastapi import FastAPI
    from fastapi.responses import FileResponse, HTMLResponse
    from fastapi.staticfiles import StaticFiles

    app = None
    if BACKEND_REL:
        backend_file = ROOT / BACKEND_REL
        if backend_file.is_file():
            for path_entry in (str(ROOT), str(backend_file.parent)):
                if path_entry not in sys.path:
                    sys.path.insert(0, path_entry)
            spec = importlib.util.spec_from_file_location("generated_backend_main", backend_file)
            if spec and spec.loader:
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                for attr in ("app", "api", "application"):
                    candidate = getattr(module, attr, None)
                    if candidate is not None and callable(candidate):
                        app = candidate
                        break
                if app is None:
                    for value in vars(module).values():
                        if isinstance(value, FastAPI):
                            app = value
                            break

    if app is None:
        app = FastAPI(title=PROJECT_TITLE)

    has_root = any(getattr(route, "path", None) == "/" for route in getattr(app, "routes", []))
    if dist_dir and (dist_dir / "index.html").is_file():
        assets_dir = dist_dir / "assets"
        has_assets = any(getattr(route, "path", None) == "/assets" for route in getattr(app, "routes", []))
        if assets_dir.is_dir() and not has_assets:
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="generated-frontend-assets")
        if not has_root:
            @app.get("/", include_in_schema=False)
            def _serve_spa_root():
                return FileResponse(dist_dir / "index.html")
    elif not has_root:
        @app.get("/", include_in_schema=False)
        def _serve_fallback_home():
            return HTMLResponse(
                f"<h1>{PROJECT_TITLE}</h1>"
                "<p>Backend FastAPI đang chạy. Mở <a href='/docs'>/docs</a> để kiểm thử API.</p>"
            )
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="Chạy ứng dụng web đã sinh trên máy cục bộ.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--no-build", action="store_true", help="Bỏ qua bước npm build frontend")
    parser.add_argument("--open", action="store_true", help="Tự mở trình duyệt sau khi khởi chạy")
    args = parser.parse_args()

    os.chdir(ROOT)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    dist_dir = ensure_frontend_built(skip_build=args.no_build)
    app = load_fastapi_app(dist_dir)
    url = f"http://{args.host}:{args.port}/"
    print(f"[APP] Web app running at: {url}", flush=True)
    if args.open:
        webbrowser.open(url)
    import uvicorn

    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
