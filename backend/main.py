"""Cloud Run entrypoint for the IRT Emotion Cloud API (`uvicorn main:app`)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
_SRC_DIR = _BACKEND_DIR / "src"
_VENDOR_CLI_SRC = _BACKEND_DIR / "vendor" / "cli_src"
_REPO_CLI_SRC = _BACKEND_DIR.parent / "cli" / "src"

for _path in (_SRC_DIR, _VENDOR_CLI_SRC, _REPO_CLI_SRC):
    if _path.is_dir():
        _str = str(_path)
        if _str not in sys.path:
            sys.path.insert(0, _str)

from irt_cloud.app import create_app  # noqa: E402

app = create_app()

if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run(app, host="0.0.0.0", port=port)
