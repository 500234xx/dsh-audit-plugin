#!/usr/bin/env python3
"""通过平台标准管理目录 API（/services/platform/api/admin/catalog）一键预检并发布 Web 标准一体包。

严守纯底座红线（红线 01 / 红线 02）：
- 先执行 7 项无副作用离线兼容性预检（/preflight），再上传 .tgz 并可选配置人员授权（public / assigned）；
- 绝不在脚本中硬编码任何账号或密码，认证凭据仅从环境变量或命令行参数传入。

用法示例：
  DSH_ADMIN_COOKIE="dsh-platform-session=..." python tools/publish_web_tgz.py \
      --origin http://127.0.0.1:31081 \
      --tgz dist/web/dsh-web-audit-0.7.3.tgz \
      --allow-user user1 --allow-user user2
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]


def _default_tgz() -> Path | None:
    web_dir = REPO_ROOT / "dist" / "web"
    if not web_dir.is_dir():
        return None
    candidates = sorted(web_dir.glob("dsh-web-audit-*.tgz"))
    return candidates[-1] if candidates else None


def _encode_multipart_file(field_name: str, file_path: Path) -> tuple[bytes, str]:
    boundary = f"----dshAuditBoundary{uuid.uuid4().hex}"
    file_bytes = file_path.read_bytes()
    head = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{field_name}"; filename="{file_path.name}"\r\n'
        "Content-Type: application/gzip\r\n\r\n"
    ).encode()
    tail = f"\r\n--{boundary}--\r\n".encode()
    return head + file_bytes + tail, f"multipart/form-data; boundary={boundary}"


def _build_headers(*, origin: str, cookie: str, bearer: str, content_type: str | None = None) -> dict[str, str]:
    headers: dict[str, str] = {
        "X-DSH-Source": "browser",
        "Origin": origin,
        "Referer": f"{origin}/services/platform/ops",
        "Accept": "application/json",
    }
    if content_type:
        headers["Content-Type"] = content_type
    if cookie:
        headers["Cookie"] = cookie
    if bearer:
        headers["Authorization"] = bearer if " " in bearer else f"token {bearer}"
    return headers


def _request_json(url: str, *, method: str, headers: dict[str, str], body: bytes | None = None) -> dict:
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code} {method} {url}: {detail}") from exc


def _extract_running_instances(payload: object) -> list[str]:
    if isinstance(payload, dict):
        rows = payload.get("instances")
        if rows is None:
            rows = payload.get("items") or []
    elif isinstance(payload, list):
        rows = payload
    else:
        rows = []
    out: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        username = str(row.get("username") or "").strip()
        if username and row.get("running") is True:
            out.append(username)
    return sorted(set(out))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="发布 dsh-web-audit 标准一体包至 DSH 平台目录")
    parser.add_argument("--origin", required=True, help="DSH 平台同源访问根地址，例如 http://127.0.0.1:31081")
    parser.add_argument("--tgz", type=Path, default=_default_tgz(), help="待上传的 .tgz 文件路径")
    parser.add_argument("--cookie", default=os.environ.get("DSH_ADMIN_COOKIE", ""), help="平台管理员浏览器 Cookie")
    parser.add_argument("--token", default=os.environ.get("DSH_ADMIN_TOKEN", ""), help="可选管理 API Token")
    parser.add_argument("--allow-user", action="append", default=[], help="按人员授权（assigned）的实名账号（可重复指定）")
    parser.add_argument("--public", action="store_true", help="设为全员公开可用（visibility_mode=public）")
    parser.add_argument("--keep-running", action="store_true", help="跳过在线用户容器 reset-plugins 刷新")
    parser.add_argument("--health-timeout", type=int, default=60, help="等待托管后端 /healthz 就绪超时秒数（默认 60）")
    args = parser.parse_args(argv)

    if not args.tgz or not args.tgz.is_file():
        print("[ERROR] 未找到待上传的 .tgz，请先执行 `npm run pack:web` 或显式指定 --tgz", file=sys.stderr)
        return 2
    if not args.cookie and not args.token:
        print("[ERROR] 请通过环境变量 DSH_ADMIN_COOKIE / DSH_ADMIN_TOKEN 或参数提供管理员凭据", file=sys.stderr)
        return 2

    origin = args.origin.rstrip("/")
    raw_bytes = args.tgz.read_bytes()
    body, content_type = _encode_multipart_file("file", args.tgz)

    preflight_url = f"{origin}/services/platform/api/admin/catalog/preflight"
    pf = _request_json(
        preflight_url,
        method="POST",
        headers=_build_headers(origin=origin, cookie=args.cookie, bearer=args.token, content_type=content_type),
        body=body,
    )
    if not (pf.get("passed") is True or pf.get("ok") is True):
        raise RuntimeError(f"离线兼容性预检未通过: {json.dumps(pf, ensure_ascii=False)}")
    checks_n = len(pf.get("checks") or [])
    print(f"[preflight] 离线兼容性预检通过 ({checks_n} checks)")

    upload_url = f"{origin}/services/platform/api/admin/catalog"
    print(f"[publish] 上传标准包 {args.tgz.name} ({len(raw_bytes) / (1024 * 1024):.2f} MB) -> {upload_url}")
    result = _request_json(
        upload_url,
        method="POST",
        headers=_build_headers(origin=origin, cookie=args.cookie, bearer=args.token, content_type="application/gzip"),
        body=raw_bytes,
    )
    print(f"[publish] 上架响应: {json.dumps(result, ensure_ascii=False)}")

    allowed_users = [u.strip() for u in args.allow_user if u.strip()]
    if args.public or allowed_users:
        patch_url = f"{origin}/services/platform/api/admin/catalog/dsh-web-audit"
        patch_dict: dict[str, object] = {"default_enabled": True}
        if args.public:
            patch_dict["visibility_mode"] = "public"
        else:
            patch_dict["visibility_mode"] = "assigned"
            patch_dict["usernames"] = allowed_users
        patched = _request_json(
            patch_url,
            method="PATCH",
            headers=_build_headers(origin=origin, cookie=args.cookie, bearer=args.token, content_type="application/json"),
            body=json.dumps(patch_dict).encode("utf-8"),
        )
        print(f"[publish] 人员授权更新完成: {json.dumps(patched, ensure_ascii=False)}")

    deadline = time.monotonic() + max(10, args.health_timeout)
    health_url = f"{origin}/services/platform/apps/audit/healthz"
    while time.monotonic() < deadline:
        try:
            _request_json(
                health_url,
                method="GET",
                headers=_build_headers(origin=origin, cookie=args.cookie, bearer=args.token),
            )
            print(f"[healthz] 托管审计服务已就绪: {health_url}")
            break
        except (RuntimeError, OSError, ValueError):
            time.sleep(1.5)
    else:
        raise RuntimeError(f"等待托管审计服务就绪超时 ({args.health_timeout}s): {health_url}")

    if not args.keep_running:
        inst_resp = _request_json(
            f"{origin}/services/platform/api/admin/instances",
            method="GET",
            headers=_build_headers(origin=origin, cookie=args.cookie, bearer=args.token),
        )
        running_users = _extract_running_instances(inst_resp)
        for user in running_users:
            q_user = urllib.parse.quote(user, safe="")
            _request_json(
                f"{origin}/services/platform/api/admin/instances/{q_user}/reset-plugins",
                method="POST",
                headers=_build_headers(origin=origin, cookie=args.cookie, bearer=args.token, content_type="application/json"),
                body=b"{}",
            )
        print(f"[rollout] 已自动刷新 {len(running_users)} 个在线运行中的用户容器插件环境")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
