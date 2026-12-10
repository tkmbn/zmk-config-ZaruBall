#!/usr/bin/env python3
"""ZaruBall Configurator — ローカル専用の設定編集サーバー。

    python3 tools/configurator/server.py          # http://127.0.0.1:8765 を開く
    python3 tools/configurator/server.py --no-open --port 9000

標準ライブラリのみ。git / gh (GitHub CLI) を呼び出してコミット・push・
ビルド状況の確認・ファームウェアの取得を行う。
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zmkfiles  # noqa: E402

ROOT = zmkfiles.ROOT
STATIC = Path(__file__).resolve().parent / "static"
DOWNLOAD_DIR = Path.home() / "Downloads" / "ZaruBall-firmware"
EDITABLE_PATHS = ["config/ZaruBall.keymap", "config/ZaruBall.conf", "config/ZaruBall_right.conf"]
CSRF_HEADER = "X-ZaruBall"


# ------------------------------------------------------------------ shell helpers

class CmdError(Exception):
    pass


def run(cmd: list[str], timeout: int = 60) -> str:
    try:
        p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        raise CmdError(f"{cmd[0]} が見つかりません")
    except subprocess.TimeoutExpired:
        raise CmdError(f"{' '.join(cmd[:3])} がタイムアウトしました")
    if p.returncode != 0:
        raise CmdError((p.stderr or p.stdout).strip() or f"{cmd[0]} failed")
    return p.stdout


def git_repo_slug() -> str:
    """origin の owner/repo。gh はフォーク元 (upstream) を既定にしてしまうので常に -R で渡す。"""
    url = run(["git", "remote", "get-url", "origin"]).strip()
    m = re.search(r"github\.com[:/]([^/]+/[^/]+?)(?:\.git)?$", url)
    if not m:
        raise CmdError(f"origin が GitHub ではありません: {url}")
    return m.group(1)


def git_info() -> dict:
    branch = run(["git", "rev-parse", "--abbrev-ref", "HEAD"]).strip()
    status = run(["git", "status", "--porcelain", "--", *EDITABLE_PATHS])
    other = [
        l for l in run(["git", "status", "--porcelain"]).splitlines()
        if l[3:] not in EDITABLE_PATHS
    ]
    try:
        ahead = run(["git", "rev-list", "--count", "@{u}..HEAD"]).strip()
    except CmdError:
        ahead = None  # upstream 未設定
    head = run(["git", "log", "-1", "--format=%h %s"]).strip()
    return {
        "branch": branch,
        "changed": [l[3:] for l in status.splitlines()],
        "otherChanges": len(other),
        "ahead": None if ahead is None else int(ahead),
        "head": head,
        "branches": [b for b in run(["git", "branch", "--format=%(refname:short)"]).split() if b],
    }


def git_commit(message: str, new_branch: str | None, push: bool) -> dict:
    if not message.strip():
        raise CmdError("コミットメッセージを入力してください")
    if new_branch:
        if not re.fullmatch(r"[\w./-]+", new_branch) or ".." in new_branch:
            raise CmdError("ブランチ名に使えない文字があります")
        run(["git", "checkout", "-b", new_branch])
    run(["git", "add", "--", *EDITABLE_PATHS])
    staged = run(["git", "diff", "--cached", "--name-only"]).split()
    if not staged:
        raise CmdError("コミットする変更がありません")
    run(["git", "commit", "-m", message])
    out = {"committed": True, "pushed": False}
    if push:
        run(["git", "push", "-u", "origin", "HEAD"], timeout=120)
        out["pushed"] = True
    return out


def builds(branch: str) -> list[dict]:
    raw = run([
        "gh", "run", "list", "-R", git_repo_slug(), "--branch", branch, "--limit", "5",
        "--json", "databaseId,displayTitle,status,conclusion,createdAt,headSha,url",
    ])
    return json.loads(raw)


def download_firmware(run_id: int) -> dict:
    slug = git_repo_slug()
    arts = json.loads(run(["gh", "api", f"repos/{slug}/actions/runs/{int(run_id)}/artifacts"]))
    names = [a["name"] for a in arts.get("artifacts", []) if not a.get("expired")]
    if not names:
        raise CmdError("このビルドにはダウンロードできるファームウェアがありません")
    name = names[0]
    dest = DOWNLOAD_DIR / name
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    run(["gh", "run", "download", str(int(run_id)), "-R", slug, "-n", name, "-D", str(dest)], timeout=180)
    files = sorted(p.name for p in dest.glob("*.uf2"))
    return {"dir": str(dest), "name": name, "files": files}


def uf2_volumes() -> list[str]:
    vols = Path("/Volumes")
    if not vols.exists():
        return []
    return sorted(str(v) for v in vols.iterdir() if (v / "INFO_UF2.TXT").exists())


def flash(file: str, volume: str) -> dict:
    src = Path(file).resolve()
    if DOWNLOAD_DIR.resolve() not in src.parents or src.suffix != ".uf2" or not src.exists():
        raise CmdError("ダウンロード済みの .uf2 ファイルを指定してください")
    if volume not in uf2_volumes():
        raise CmdError("書き込み先のボリュームが見つかりません (リセットボタンをダブルクリックしてください)")
    try:
        shutil.copyfile(src, Path(volume) / src.name)
    except OSError:
        # コピー完了直後にマイコンが再起動してボリュームが消えると OSError になることがある
        pass
    return {"flashed": src.name, "volume": volume}


# ------------------------------------------------------------------ HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "ZaruBallConfigurator/1"

    def log_message(self, fmt, *args):  # 静かに
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("%s\n" % (fmt % args))

    def _json(self, obj, status=HTTPStatus.OK):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _error(self, msg, status=HTTPStatus.BAD_REQUEST):
        self._json({"error": msg}, status)

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def do_GET(self):
        if not self._host_ok():
            return self._error("forbidden", HTTPStatus.FORBIDDEN)
        path = self.path.split("?")[0]
        try:
            if path == "/api/state":
                return self._json({**zmkfiles.load_state(), "git": git_info(), "volumes": uf2_volumes()})
            if path == "/api/diff":
                return self._json({"diff": run(["git", "diff", "--", *EDITABLE_PATHS])})
            if path == "/api/builds":
                return self._json({"runs": builds(git_info()["branch"])})
            if path == "/api/volumes":
                return self._json({"volumes": uf2_volumes()})
        except CmdError as e:
            return self._error(str(e))
        return self._static(path)

    def _static(self, path):
        if path == "/":
            path = "/index.html"
        f = (STATIC / path.lstrip("/")).resolve()
        if STATIC.resolve() not in f.parents or not f.is_file():
            return self._error("not found", HTTPStatus.NOT_FOUND)
        ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}.get(f.suffix, "application/octet-stream")
        body = f.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        # 他サイトからの書き込みを防ぐ: 独自ヘッダー必須 (CORS preflight には応答しない)
        if not self._host_ok() or self.headers.get(CSRF_HEADER) != "1":
            return self._error("forbidden", HTTPStatus.FORBIDDEN)
        try:
            n = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(n) or b"{}")
        except (ValueError, json.JSONDecodeError):
            return self._error("bad json")
        try:
            if self.path == "/api/save":
                zmkfiles.apply_changes(data)
                return self._json({"ok": True, "git": git_info()})
            if self.path == "/api/discard":
                run(["git", "checkout", "--", *EDITABLE_PATHS])
                return self._json({"ok": True})
            if self.path == "/api/commit":
                res = git_commit(data.get("message", ""), (data.get("newBranch") or "").strip() or None, bool(data.get("push")))
                return self._json({**res, "git": git_info()})
            if self.path == "/api/push":
                run(["git", "push", "-u", "origin", "HEAD"], timeout=120)
                return self._json({"ok": True, "git": git_info()})
            if self.path == "/api/checkout":
                b = data.get("branch", "")
                if b not in git_info()["branches"]:
                    raise CmdError("そのブランチはありません")
                run(["git", "checkout", b])
                return self._json({"ok": True})
            if self.path == "/api/download":
                return self._json(download_firmware(int(data["runId"])))
            if self.path == "/api/reveal":
                d = Path(data.get("dir", "")).resolve()
                if d == DOWNLOAD_DIR.resolve() or DOWNLOAD_DIR.resolve() in d.parents:
                    run(["open", str(d)])
                return self._json({"ok": True})
            if self.path == "/api/flash":
                return self._json(flash(data.get("file", ""), data.get("volume", "")))
        except (CmdError, KeyError, ValueError) as e:
            return self._error(str(e))
        return self._error("not found", HTTPStatus.NOT_FOUND)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-open", action="store_true")
    args = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"ZaruBall Configurator: {url}  (Ctrl+C で終了)")
    if not args.no_open:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
