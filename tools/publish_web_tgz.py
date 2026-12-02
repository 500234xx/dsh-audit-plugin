#!/usr/bin/env python3
"""通过平台标准管理目录 API（/services/platform/api/admin/catalog）一键发布 Web 标准一体包。

严守纯底座红线（红线 01 / 红线 02）：
- 仅通过标准 HTTP 管理接口上传 .tgz 并可选配置可见组织列表；
- 绝不在脚本中硬编码任何账号或密码，认证凭据仅从环境变量或命令行参数传入。

用法示例：
  DSH_ADMIN_COOKIE="jupyterhub-session-id=..." python tools/publish_web_tgz.py \
      --origin http://127.0.0.1:18080 \
      --tgz dist/web/dsh-web-audit-0.5.0-rc.3.tgz \
      --allow-org org_audit_dept
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request
import uuid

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
    ).encode("utf-8")
    tail = f"\r\n--{boundary}--\r\n".encode("utf-8")
    return head + file_bytes + tail, f"multipart/form-data; boundary={boundary}"


def _build_headers(*, cookie: str, bearer: str, content_type: str | None = None) -> dict[str, str]:
    headers: dict[str, str] = {
        "X-DSH-Source": "browser",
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="发布 dsh-web-audit 标准一体包至 DSH 平台目录")
    parser.add_argument("--origin", required=True, help="DSH 平台同源访问根地址，例如 http://127.0.0.1:18080")
    parser.add_argument("--tgz", type=Path, default=_default_tgz(), help="待上传的 .tgz 文件路径")
    parser.add_argument("--cookie", default=os.environ.get("DSH_ADMIN_COOKIE", ""), help="平台管理员浏览器 Cookie")
    parser.add_argument("--token", default=os.environ.get("DSH_ADMIN_TOKEN", ""), help="可选管理 API Token")
    parser.add_argument("--allow-org", action="append", default=[], help="授权可见的组织编码（可重复指定）")
    parser.add_argument("--enable-all-orgs", action="store_true", help="查询组织树并授权顶层组织可见")
    args = parser.parse_args(argv)

    if not args.tgz or not args.tgz.is_file():
        print("[ERROR] 未找到待上传的 .tgz，请先执行 `npm run pack:web` 或显式指定 --tgz", file=sys.stderr)
        return 2
    if not args.cookie and not args.token:
        print("[ERROR] 请通过环境变量 DSH_ADMIN_COOKIE / DSH_ADMIN_TOKEN 或参数提供管理员凭据", file=sys.stderr)
        return 2

    origin = args.origin.rstrip("/")
    body, content_type = _encode_multipart_file("file", args.tgz)
    upload_url = f"{origin}/services/platform/api/admin/catalog"
    print(f"[publish] 上传标准包 {args.tgz.name} ({args.tgz.stat().st_size / (1024 * 1024):.1f} MB) -> {upload_url}")
    result = _request_json(
        upload_url,
        method="POST",
        headers=_build_headers(cookie=args.cookie, bearer=args.token, content_type=content_type),
        body=body,
    )
    print(f"[publish] 上架响应: {json.dumps(result, ensure_ascii=False)}")

    allowed_orgs = list(args.allow_org)
    if args.enable_all_orgs and not allowed_orgs:
        orgs_resp = _request_json(
            f"{origin}/services/platform/api/admin/orgs",
            method="GET",
            headers=_build_headers(cookie=args.cookie, bearer=args.token),
        )
        roots = orgs_resp.get("orgs") or orgs_resp.get("items") or []
        for org in roots:
            code = org.get("org_code") or org.get("id") or org.get("code")
            if code:
                allowed_orgs.append(str(code))

    if allowed_orgs:
        patch_url = f"{origin}/services/platform/api/admin/catalog/dsh-web-audit"
        patch_payload = json.dumps({"enabled": True, "allowed_orgs": allowed_orgs}).encode("utf-8")
        patched = _request_json(
            patch_url,
            method="PATCH",
            headers=_build_headers(cookie=args.cookie, bearer=args.token, content_type="application/json"),
            body=patch_payload,
        )
        print(f"[publish] 部门授权更新完成: {json.dumps(patched, ensure_ascii=False)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
