#!/usr/bin/env bash
set -euo pipefail
PORT="${1:-8000}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="$REPO_ROOT/app"

if [ ! -f "$APP_DIR/current.json" ]; then
  if [ -f "$REPO_ROOT/data/models/funds_index.json" ]; then
    echo "Bootstrapping initial MFIndex snapshot from data/models..."
    node "$SCRIPT_DIR/build_web_snapshot.mjs" --source "$REPO_ROOT/data/models" --out-root "$APP_DIR" --publish-local
  elif [ -f "$APP_DIR/data/funds_index.json" ]; then
    echo "Bootstrapping initial MFIndex snapshot from fallback app/data..."
    node "$SCRIPT_DIR/build_web_snapshot.mjs" --source "$APP_DIR/data" --out-root "$APP_DIR" --publish-local
  else
    echo "Error: Neither app/current.json nor local model data was found." >&2
    exit 1
  fi
fi

echo "Serving MFIndex at http://127.0.0.1:${PORT}/"
echo "Press Ctrl+C to stop."
exec python3 - "$PORT" "$APP_DIR" <<'PY'
import functools
import http.server
import sys

port = int(sys.argv[1])
directory = sys.argv[2]

class MFIndexHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        if self.path.startswith("/releases/"):
            self.send_header("Cache-Control", "public, max-age=3600")
        else:
            # Always revalidate HTML, CSS, JS, MJS, and current.json locally
            self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

handler = functools.partial(MFIndexHandler, directory=directory)
http.server.ThreadingHTTPServer.allow_reuse_address = True
with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
    print(f"Serving HTTP on 127.0.0.1 port {port} (http://127.0.0.1:{port}/) ...", flush=True)
    httpd.serve_forever()
PY
