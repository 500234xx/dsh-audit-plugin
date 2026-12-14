"""DSH 审计场景轻量公共素材托管服务（dsh-app-audit）。

职责边界（见 docs/specs/audit.md）：
1. 仅托管全员共用的标准审计事项库模板（.xlsx/.xls）、公共政策依据库（policies.csv）与公共问题三级分类库（classifications.csv）；
2. 遵循场景内角色自管范式：底座平台管理员（X-DSH-Is-Admin == "1"）在场景内从底座 /api/idp/directory 选人指派「审计管理员」；
3. 审计管理员与平台管理员在真实浏览器会话（X-DSH-Source == "browser"）下维护公共素材；普通获权员工与个人实例容器只读消费并在开审时冻结快照；
4. 绝不接收或存储任何具体被审单位项目资料包、核查过程或审计成果文档。
"""

from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

import httpx
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.middleware.gzip import GZipMiddleware

_REAL_HTTPX_ASYNC_CLIENT = httpx.AsyncClient

CN_TZ = timezone(timedelta(hours=8))
DEFAULT_MAX_CHECKLIST_BYTES = 20 * 1024 * 1024
DEFAULT_MAX_JSON_BYTES = 20 * 1024 * 1024
MAX_CSV_CHARS = 10_000_000
OLE2_MAGIC = bytes.fromhex("d0cf11e0a1b11ae1")
ZIP_MAGIC = b"PK\x03\x04"
SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{1,120}$")
_SKIP_GZIP_EXTS = (
    ".xlsx",
    ".zip",
    ".rar",
    ".7z",
    ".gz",
    ".tgz",
    ".pdf",
    ".ofd",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".docx",
    ".pptx",
)
_EXTRA_GZIP_EXCLUDED_TYPES = (
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/pdf",
    "application/zip",
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
)


def _env_int(name: str, default: int, *, minimum: int = 1) -> int:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(minimum, value)


def _env_float(name: str, default: float, *, minimum: float = 0.5) -> float:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return max(minimum, value)


def _max_checklist_bytes() -> int:
    return _env_int("DSH_AUDIT_MAX_CHECKLIST_BYTES", DEFAULT_MAX_CHECKLIST_BYTES, minimum=1024)


def _max_json_bytes() -> int:
    return _env_int("DSH_AUDIT_MAX_JSON_BYTES", DEFAULT_MAX_JSON_BYTES, minimum=1024)


class _SafeGZipMiddleware:
    """Wrap Starlette GZipMiddleware while skipping already-compressed downloads (.xlsx/.zip/.pdf/.png)."""

    def __init__(self, app, minimum_size: int = 1024) -> None:
        self.app = app
        init_params = inspect.signature(GZipMiddleware.__init__).parameters
        if "exclude_content_types" in init_params:
            default_excluded = init_params["exclude_content_types"].default
            base = tuple(default_excluded) if isinstance(default_excluded, tuple) else ()
            merged = tuple(dict.fromkeys((*base, *_EXTRA_GZIP_EXCLUDED_TYPES)))
            self._gzip = GZipMiddleware(app, minimum_size=minimum_size, exclude_content_types=merged)
        else:
            self._gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        path_lower = str(scope.get("path") or "").lower()
        if path_lower.endswith("/bytes") or path_lower.endswith(_SKIP_GZIP_EXTS):
            await self.app(scope, receive, send)
            return
        await self._gzip(scope, receive, send)


async def _read_json_body(request: Request, *, max_bytes: int | None = None) -> dict:
    limit = _max_json_bytes() if max_bytes is None else max_bytes
    limit_label = _format_limit_mb(limit)
    raw_len = (request.headers.get("content-length") or "").strip()
    if raw_len:
        try:
            declared_len = int(raw_len)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="无效的 Content-Length 请求头") from exc
        if declared_len < 0:
            raise HTTPException(status_code=400, detail="无效的 Content-Length 请求头")
        if declared_len > limit:
            raise HTTPException(status_code=413, detail=f"请求体超过 {limit_label} 上限")
    buf = bytearray()
    async for chunk in request.stream():
        if not chunk:
            continue
        if len(buf) + len(chunk) > limit:
            raise HTTPException(status_code=413, detail=f"请求体超过 {limit_label} 上限")
        buf.extend(chunk)
    try:
        decoded = buf.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=400, detail="请求体不是有效的 UTF-8 编码") from exc
    try:
        parsed = json.loads(decoded)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="请求体不是合法的 JSON 格式") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="请求体须为JSON对象")
    return parsed


def _platform_url() -> str:
    explicit = (os.environ.get("DSH_PLATFORM_URL") or os.environ.get("DSH_PLATFORM_INTERNAL_URL") or "").strip()
    if explicit:
        return explicit.rstrip("/")
    host = (os.environ.get("DSH_PLATFORM_HOST") or "platform").strip() or "platform"
    port = (os.environ.get("DSH_PLATFORM_PORT") or "8000").strip() or "8000"
    return f"http://{host}:{port}"


def _instance_restart_url() -> str:
    return (os.environ.get("DSH_INSTANCE_RESTART_URL") or "/services/platform/api/instance/restart").strip()


def _hub_home_url() -> str:
    return (os.environ.get("DSH_HUB_HOME_URL") or "/hub/home").strip()


def _idp_timeout_seconds() -> float:
    return _env_float("DSH_IDP_TIMEOUT_SECONDS", 5.0, minimum=0.5)


def _idp_cache_ttl_seconds() -> float:
    return _env_float("DSH_IDP_CACHE_TTL_SECONDS", 15.0, minimum=1.0)


def _http_max_connections() -> int:
    return _env_int("DSH_AUDIT_HTTP_MAX_CONNECTIONS", 50, minimum=1)


def _http_max_keepalive() -> int:
    return min(_http_max_connections(), _env_int("DSH_AUDIT_HTTP_MAX_KEEPALIVE", 20, minimum=1))


def _gzip_min_size() -> int:
    return _env_int("DSH_AUDIT_GZIP_MIN_SIZE", 1024, minimum=1)


def _format_limit_mb(max_bytes: int) -> str:
    mb = max_bytes / (1024 * 1024)
    return f"{int(mb)}MB" if mb >= 1 and mb.is_integer() else (f"{mb:.1f}MB" if mb >= 1 else f"{max_bytes}B")


def now_cn_iso() -> str:
    return datetime.now(CN_TZ).isoformat(timespec="seconds")


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def audit_log(actor: str, action: str, detail: str = "", *, real_name: str = "") -> None:
    stamp = now_cn_iso()
    name_part = f" 姓名={real_name}" if real_name else f" 姓名={actor}"
    suffix = f" 详情={detail}" if detail else ""
    print(f"[审计公共素材] 时间={stamp} 操作人={actor}{name_part} 动作={action}{suffix}", flush=True)


def sanitize_filename(raw: str, fallback: str = "checklist.xlsx") -> str:
    cleaned = re.sub(r'[\x00-\x1f\x7f<>:"/\\|?*]+', "_", (raw or "").strip())
    cleaned = cleaned.strip(". ")
    return cleaned[:160] if cleaned else fallback


def csv_rows(raw: str) -> list[list[str]]:
    """与宿主 src/core/references.ts 完全一致的 RFC-4180 CSV 解析器。"""
    rows: list[list[str]] = []
    row: list[str] = []
    field: list[str] = []
    in_quote = False
    raw = raw.removeprefix("\ufeff")
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch == '"':
            if in_quote and i + 1 < n and raw[i + 1] == '"':
                field.append('"')
                i += 2
                continue
            if not field or in_quote:
                in_quote = not in_quote
            else:
                field.append(ch)
        elif ch == "," and not in_quote:
            row.append("".join(field))
            field = []
        elif ch in ("\n", "\r") and not in_quote:
            if ch == "\r" and i + 1 < n and raw[i + 1] == "\n":
                i += 1
            row.append("".join(field))
            if any(cell.strip() for cell in row):
                rows.append(row)
            row = []
            field = []
        else:
            field.append(ch)
        i += 1
    if in_quote:
        raise ValueError("CSV引号未闭合")
    row.append("".join(field))
    if any(cell.strip() for cell in row):
        rows.append(row)
    return rows


def _slices(raw: str) -> list[str]:
    out: list[str] = []
    for r in csv_rows(raw):
        val = ",".join(r[1:]) if len(r) > 1 else (r[0] if r else "")
        if val and val.strip() != "切片" and "ARG0-ARG11" not in val:
            out.append(val)
    return out


def _structured_rows(raw: str, header: list[str]) -> list[list[str]] | None:
    rows = csv_rows(raw)
    if not rows or not rows[0] or rows[0][0] != "id":
        return None
    if rows[0] != header or any(len(r) != len(header) for r in rows[1:]):
        raise ValueError("结构化参考CSV的表头或字段数不正确")
    return rows[1:]


def _req_str(val: object, label: str) -> str:
    if not isinstance(val, str) or not val.strip():
        raise ValueError(f"{label}不能为空")
    return val.strip()


def _policy_entry(raw: dict) -> dict:
    return {
        "id": _req_str(raw.get("id"), "ID"),
        "documentNumber": _req_str(raw.get("documentNumber"), "文号"),
        "name": _req_str(raw.get("name"), "政策名称"),
        "article": _req_str(raw.get("article"), "条号"),
        "text": _req_str(raw.get("text"), "条文"),
    }


def _classification_entry(raw: dict) -> dict:
    levels = raw.get("levels")
    if not isinstance(levels, list) or len(levels) != 3:
        raise ValueError("分类必须具有三级路径")
    examples_raw = raw.get("examples", [])
    if not isinstance(examples_raw, list) or any(not isinstance(x, str) for x in examples_raw):
        raise ValueError("分类examples须为字符串数组")
    dedup_examples: list[str] = []
    for ex in examples_raw:
        t = ex.strip()
        if t and t not in dedup_examples:
            dedup_examples.append(t)
    return {
        "id": _req_str(raw.get("id"), "ID"),
        "levels": [_req_str(lv, "分类名称") for lv in levels],
        "examples": dedup_examples,
    }


def _ensure_unique(entries: list[dict]) -> list[dict]:
    ids = [e["id"] for e in entries]
    if len(set(ids)) != len(ids):
        raise ValueError("CSV中参考ID重复")
    return entries


def parse_policies(raw: str) -> list[dict]:
    header = ["id", "documentNumber", "name", "article", "text"]
    structured = _structured_rows(raw, header)
    if structured is not None:
        return _ensure_unique([_policy_entry(dict(zip(header, r))) for r in structured])
    entries = _slices(raw)
    if not entries:
        raise ValueError("政策文件没有有效内容；清空政策请使用结构化CSV表头")
    parsed: list[dict] = []
    pattern = re.compile(r"^([\s\S]*?)-\s*第[^-]+章[^-]*-\s*(第[^-]+条)\s*-([\s\S]+)$")
    for sl in entries:
        m = pattern.match(sl)
        boundary = m.group(1).rfind("-") if m else -1
        if not m or boundary < 1:
            raise ValueError(f"制度切片无法识别文号、名称、条号：{sl[:90]}")
        parsed.append(
            {
                "id": "policy_" + sha256_text(sl)[:20],
                "documentNumber": m.group(1)[:boundary].strip(),
                "name": m.group(1)[boundary + 1 :].strip(),
                "article": m.group(2).strip(),
                "text": m.group(3).strip(),
            }
        )
    return _ensure_unique(parsed)


def parse_classifications(raw: str) -> list[dict]:
    header = ["id", "level1", "level2", "level3", "examples"]
    structured = _structured_rows(raw, header)
    if structured is not None:
        items: list[dict] = []
        for r in structured:
            try:
                examples = json.loads(r[4])
            except Exception as exc:
                raise ValueError("分类examples必须是JSON字符串数组") from exc
            items.append(_classification_entry({"id": r[0], "levels": r[1:4], "examples": examples}))
        if not items:
            raise ValueError("分类文件没有有效内容")
        return _ensure_unique(items)
    groups: dict[str, dict] = {}
    for sl in _slices(raw):
        parts = [p.strip() for p in sl.split("-")]
        if len(parts) < 3:
            raise ValueError(f"分类必须具有三级路径：{sl[:80]}")
        levels = [parts[0], parts[1], parts[2]]
        key = json.dumps(levels, ensure_ascii=False, separators=(",", ":"))
        if key not in groups:
            groups[key] = {
                "id": "class_" + sha256_text(key)[:20],
                "levels": levels,
                "examples": [],
            }
        example = "-".join(parts[3:]).strip()
        if example and example not in groups[key]["examples"]:
            groups[key]["examples"].append(example)
    if not groups:
        raise ValueError("分类文件没有有效内容")
    return list(groups.values())


def serialize_references(kind: str, values: list[dict]) -> str:
    if kind == "policy":
        rows = [["id", "documentNumber", "name", "article", "text"]] + [
            [v["id"], v["documentNumber"], v["name"], v["article"], v["text"]] for v in values
        ]
    elif kind == "classification":
        rows = [["id", "level1", "level2", "level3", "examples"]] + [
            [v["id"], *v["levels"], json.dumps(v["examples"], ensure_ascii=False, separators=(",", ":"))]
            for v in values
        ]
    else:
        raise ValueError("参考库类型须为policy或classification")

    def quote_cell(cell: str) -> str:
        if any(ch in cell for ch in (',', '"', "\r", "\n")):
            return '"' + cell.replace('"', '""') + '"'
        return cell

    return "\r\n".join(",".join(quote_cell(c) for c in r) for r in rows) + "\r\n"


def atomic_write_bytes(target: Path, content: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.parent / f".{target.name}.{uuid.uuid4().hex}.tmp"
    try:
        tmp.write_bytes(content)
        os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def atomic_write_text(target: Path, content: str) -> None:
    atomic_write_bytes(target, content.encode("utf-8"))


class SharedAuditStore:
    """持久化于 /data 的公共素材存储（管理员名单 + 公共参考库 + 公共事项库模板）。"""

    def __init__(self, data_dir: Path, seed_dir: Path) -> None:
        self.data_dir = data_dir
        self.seed_dir = seed_dir
        self.lock = asyncio.Lock()
        self.admins_file = data_dir / "audit_admins.json"
        self.refs_dir = data_dir / "references"
        self.checklists_dir = data_dir / "checklists"
        self.checklists_index = self.checklists_dir / "index.json"
        self._ref_cache_key: tuple[tuple[int, int, int], tuple[int, int, int]] | None = None
        self._ref_cache: dict | None = None
        self._ensure_initialized()

    def _seed_file(self, filename: str) -> Path:
        for candidate in (
            self.seed_dir / filename,
            Path(__file__).resolve().parent.parent / "assets" / "reference" / filename,
        ):
            if candidate.is_file():
                return candidate
        raise FileNotFoundError(f"缺少预置参考种子文件: {filename}")

    def _ensure_initialized(self) -> None:
        self.refs_dir.mkdir(parents=True, exist_ok=True)
        self.checklists_dir.mkdir(parents=True, exist_ok=True)
        for fname in ("policies.csv", "classifications.csv"):
            dst = self.refs_dir / fname
            if not dst.is_file():
                src = self._seed_file(fname)
                atomic_write_bytes(dst, src.read_bytes())
        if not self.admins_file.is_file():
            default_admins = [
                u.strip()
                for u in (os.environ.get("DSH_AUDIT_ADMINS") or "").split(",")
                if u.strip()
            ]
            atomic_write_text(
                self.admins_file,
                json.dumps({"usernames": sorted(set(default_admins)), "updatedAt": now_cn_iso()}, ensure_ascii=False, indent=2)
                + "\n",
            )
        if not self.checklists_index.is_file():
            atomic_write_text(self.checklists_index, json.dumps({"items": []}, ensure_ascii=False, indent=2) + "\n")

    def list_admins(self) -> list[str]:
        if not self.admins_file.is_file():
            return []
        try:
            data = json.loads(self.admins_file.read_text("utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"[审计公共素材] 错误: 审计管理员配置读取失败: {exc}", flush=True)
            raise HTTPException(status_code=500, detail="审计管理员配置读取异常，请联系平台管理员检查存储状态") from exc
        raw = data.get("usernames") if isinstance(data, dict) else []
        return sorted({str(u).strip() for u in (raw or []) if str(u).strip()})

    def set_admins(self, usernames: list[str], actor: str) -> list[str]:
        cleaned = sorted({str(u).strip() for u in usernames if str(u).strip()})
        for u in cleaned:
            if not SAFE_ID_RE.match(u):
                raise HTTPException(status_code=400, detail=f"非法用户名格式: {u}")
        atomic_write_text(
            self.admins_file,
            json.dumps({"usernames": cleaned, "updatedBy": actor, "updatedAt": now_cn_iso()}, ensure_ascii=False, indent=2)
            + "\n",
        )
        return cleaned

    @staticmethod
    def _file_stat_key(path: Path) -> tuple[int, int, int]:
        st = path.stat()
        return (st.st_mtime_ns, st.st_size, st.st_ino)

    def _invalidate_ref_cache(self) -> None:
        self._ref_cache_key = None
        self._ref_cache = None

    def load_references(self) -> dict:
        p_path = self.refs_dir / "policies.csv"
        c_path = self.refs_dir / "classifications.csv"
        stat_key = (self._file_stat_key(p_path), self._file_stat_key(c_path))
        if self._ref_cache is not None and self._ref_cache_key == stat_key:
            return self._ref_cache
        p_raw = p_path.read_text("utf-8")
        c_raw = c_path.read_text("utf-8")
        c_items = parse_classifications(c_raw)
        p_error = ""
        try:
            p_items = parse_policies(p_raw)
        except (ValueError, HTTPException) as exc:
            p_items = []
            p_error = str(exc)
        digest = sha256_text(p_raw + "\0" + c_raw)
        status = {
            "digest": digest,
            "shared": True,
            "policy": {"count": len(p_items), "valid": not p_error, "error": p_error, "source": "shared"},
            "classification": {"count": len(c_items), "valid": True, "error": "", "source": "shared"},
        }
        snapshot = {
            "digest": digest,
            "policyRaw": p_raw,
            "classificationRaw": c_raw,
            "policies": p_items,
            "classifications": c_items,
            "policySearch": [json.dumps(e, ensure_ascii=False).lower() for e in p_items],
            "classificationSearch": [json.dumps(e, ensure_ascii=False).lower() for e in c_items],
            "status": status,
        }
        self._ref_cache_key = stat_key
        self._ref_cache = snapshot
        return snapshot

    def search_references(self, kind: str, query: str = "", offset: int = 0, limit: int = 12) -> dict:
        if kind not in ("policy", "classification"):
            raise HTTPException(status_code=400, detail="参考库类型须为policy或classification")
        snap = self.load_references()
        entries = snap["policies"] if kind == "policy" else snap["classifications"]
        haystacks = snap["policySearch"] if kind == "policy" else snap["classificationSearch"]
        words = [w for w in query.strip().lower().split() if w]
        if not words:
            matched = entries
        else:
            matched = [
                entry
                for entry, hay in zip(entries, haystacks, strict=True)
                if all(w in hay for w in words)
            ]
            if not matched and len(words) == 1 and re.search(r"[\u4e00-\u9fff]{3,}", words[0]):
                han_seq = "".join(re.findall(r"[\u4e00-\u9fff]+", words[0]))
                bigrams = [han_seq[i : i + 2] for i in range(len(han_seq) - 1)]
                if bigrams:
                    min_hits = max(1, (len(bigrams) + 1) // 2)
                    scored = [
                        (sum(1 for bg in bigrams if bg in hay), idx, entry)
                        for idx, (entry, hay) in enumerate(zip(entries, haystacks, strict=True))
                    ]
                    matched = [
                        entry
                        for score, _idx, entry in sorted(
                            (item for item in scored if item[0] >= min_hits),
                            key=lambda x: (-x[0], x[1]),
                        )
                    ]
        page = matched[offset : offset + limit]
        next_offset = offset + limit if offset + limit < len(matched) else None
        return {
            "digest": snap["digest"],
            "total": len(matched),
            "offset": offset,
            "results": page,
            "nextOffset": next_offset,
            "status": snap["status"],
        }

    def export_csv(self, kind: str) -> tuple[str, str]:
        if kind not in ("policy", "classification"):
            raise HTTPException(status_code=400, detail="参考库类型须为policy或classification")
        snap = self.load_references()
        st = snap["status"][kind]
        if not st["valid"]:
            raise HTTPException(status_code=400, detail=st["error"])
        entries = snap["policies"] if kind == "policy" else snap["classifications"]
        return serialize_references(kind, entries), snap["digest"]

    def _check_digest(self, snap: dict, expected_digest: str) -> None:
        if not expected_digest or expected_digest != snap["digest"]:
            raise HTTPException(
                status_code=409,
                detail="公共参考库已更新，请重新读取后保存；本次修改未覆盖",
            )

    def import_csv(self, kind: str, raw_csv: str, expected_digest: str) -> dict:
        if kind not in ("policy", "classification"):
            raise HTTPException(status_code=400, detail="参考库类型须为policy或classification")
        if not isinstance(raw_csv, str) or not raw_csv.strip() or len(raw_csv) > MAX_CSV_CHARS:
            raise HTTPException(status_code=400, detail="CSV内容为空或超出大小限制")
        snap = self.load_references()
        self._check_digest(snap, expected_digest)
        try:
            if kind == "policy":
                parse_policies(raw_csv)
                atomic_write_text(self.refs_dir / "policies.csv", raw_csv)
            else:
                parse_classifications(raw_csv)
                atomic_write_text(self.refs_dir / "classifications.csv", raw_csv)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        self._invalidate_ref_cache()
        return self.load_references()["status"]

    def upsert_reference(self, kind: str, raw_entry: dict, expected_digest: str) -> dict:
        if kind not in ("policy", "classification"):
            raise HTTPException(status_code=400, detail="参考库类型须为policy或classification")
        if not isinstance(raw_entry, dict):
            raise HTTPException(status_code=400, detail="参考条目须为对象")
        snap = self.load_references()
        self._check_digest(snap, expected_digest)
        st = snap["status"][kind]
        if not st["valid"]:
            raise HTTPException(status_code=400, detail=f"请先导入有效CSV修复参考库：{st['error']}")
        entries = list(snap["policies"] if kind == "policy" else snap["classifications"])
        raw_id = raw_entry.get("id")
        entry_id = str(raw_id).strip() if raw_id is not None and str(raw_id).strip() else ""
        idx = next((i for i, e in enumerate(entries) if e["id"] == entry_id), -1) if entry_id else -1
        if entry_id and idx < 0:
            raise HTTPException(status_code=404, detail=f"要修改的参考条目不存在：{entry_id}")
        assigned_id = entry_id or (f"{'policy' if kind == 'policy' else 'class'}_{uuid.uuid4()}")
        try:
            normalized = (
                _policy_entry({**raw_entry, "id": assigned_id})
                if kind == "policy"
                else _classification_entry({**raw_entry, "id": assigned_id})
            )
            if idx >= 0:
                entries[idx] = normalized
            else:
                entries.append(normalized)
            csv_text = serialize_references(kind, _ensure_unique(entries))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        target = self.refs_dir / ("policies.csv" if kind == "policy" else "classifications.csv")
        atomic_write_text(target, csv_text)
        self._invalidate_ref_cache()
        return {"entry": normalized, "status": self.load_references()["status"]}

    def remove_reference(self, kind: str, entry_id: str, expected_digest: str) -> dict:
        if kind not in ("policy", "classification"):
            raise HTTPException(status_code=400, detail="参考库类型须为policy或classification")
        snap = self.load_references()
        self._check_digest(snap, expected_digest)
        entries = list(snap["policies"] if kind == "policy" else snap["classifications"])
        kept = [e for e in entries if e["id"] != entry_id]
        if len(kept) == len(entries):
            raise HTTPException(status_code=404, detail=f"要删除的参考条目不存在：{entry_id}")
        try:
            csv_text = serialize_references(kind, kept)
            if kind == "classification":
                parse_classifications(csv_text)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        target = self.refs_dir / ("policies.csv" if kind == "policy" else "classifications.csv")
        atomic_write_text(target, csv_text)
        self._invalidate_ref_cache()
        return self.load_references()["status"]

    def list_checklists(self) -> list[dict]:
        if not self.checklists_index.is_file():
            return []
        try:
            data = json.loads(self.checklists_index.read_text("utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"[审计公共素材] 错误: 公共事项库索引读取失败: {exc}", flush=True)
            raise HTTPException(status_code=500, detail="公共事项库索引读取失败，请联系管理员核查服务日志") from exc
        items = data.get("items") if isinstance(data, dict) else []
        return [i for i in (items or []) if isinstance(i, dict) and (self.checklists_dir / f"{i.get('id')}.bin").is_file()]

    def save_checklist(
        self,
        *,
        file_name: str,
        title: str,
        description: str,
        content: bytes,
        actor: str,
        overwrite: bool = False,
    ) -> dict:
        max_bytes = _max_checklist_bytes()
        if not content:
            raise HTTPException(status_code=400, detail="事项库文件为空")
        if len(content) > max_bytes:
            raise HTTPException(status_code=413, detail=f"事项库文件超过 {_format_limit_mb(max_bytes)} 上限")
        clean_file = sanitize_filename(file_name, "标准事项库.xlsx")
        lower = clean_file.lower()
        if not lower.endswith((".xlsx", ".xls")):
            raise HTTPException(status_code=400, detail="公共事项库模板须为 .xlsx 或 .xls 文件")
        is_zip = content[:4] == ZIP_MAGIC
        is_ole = content[:8] == OLE2_MAGIC
        if not (is_zip or is_ole):
            raise HTTPException(status_code=400, detail="文件内容不是有效的 Excel 工作簿")
        digest = sha256_bytes(content)
        items = self.list_checklists()
        display_title = (title or "").strip() or Path(clean_file).stem
        desc = (description or "").strip()[:500]
        existing = next((x for x in items if x.get("name") == display_title or x.get("fileName") == clean_file), None)
        if existing and not overwrite:
            raise HTTPException(
                status_code=409,
                detail=f"已存在同名公共标准事项库「{existing.get('name')}」（{existing.get('fileName')}），确认替换请启用覆盖上传",
            )
        cid = str(existing["id"]) if existing else f"chk-{uuid.uuid4().hex[:12]}"
        bin_path = self.checklists_dir / f"{cid}.bin"
        atomic_write_bytes(bin_path, content)
        record = {
            "id": cid,
            "name": display_title[:200],
            "fileName": clean_file,
            "description": desc,
            "bytes": len(content),
            "digest": digest,
            "updatedBy": actor,
            "updatedAt": now_cn_iso(),
        }
        next_items = [record] + [x for x in items if x.get("id") != cid]
        atomic_write_text(self.checklists_index, json.dumps({"items": next_items}, ensure_ascii=False, indent=2) + "\n")
        return record

    def get_checklist(self, checklist_id: str) -> tuple[dict, bytes]:
        if not SAFE_ID_RE.match(checklist_id or ""):
            raise HTTPException(status_code=400, detail="无效的事项库标识")
        items = self.list_checklists()
        meta = next((x for x in items if x.get("id") == checklist_id), None)
        if not meta:
            raise HTTPException(status_code=404, detail="未找到该公共事项库模板")
        bin_path = self.checklists_dir / f"{checklist_id}.bin"
        if not bin_path.is_file():
            raise HTTPException(status_code=404, detail="公共事项库文件不存在")
        data = bin_path.read_bytes()
        if sha256_bytes(data) != meta.get("digest"):
            raise HTTPException(status_code=409, detail="公共事项库文件摘要校验异常，请由审计管理员重新上传")
        return meta, data

    def delete_checklist(self, checklist_id: str) -> None:
        if not SAFE_ID_RE.match(checklist_id or ""):
            raise HTTPException(status_code=400, detail="无效的事项库标识")
        items = self.list_checklists()
        kept = [x for x in items if x.get("id") != checklist_id]
        if len(kept) == len(items):
            raise HTTPException(status_code=404, detail="要删除的公共事项库不存在")
        atomic_write_text(self.checklists_index, json.dumps({"items": kept}, ensure_ascii=False, indent=2) + "\n")
        (self.checklists_dir / f"{checklist_id}.bin").unlink(missing_ok=True)


def create_app(data_dir: Path | None = None, seed_dir: Path | None = None) -> FastAPI:
    resolved_data = data_dir or Path(os.environ.get("DSH_APP_DATA_DIR", "/data"))
    resolved_seed = seed_dir or (Path(__file__).resolve().parent / "seed")
    store_holder: SharedAuditStore | None = None

    def get_store() -> SharedAuditStore:
        nonlocal store_holder
        if store_holder is None:
            store_holder = SharedAuditStore(resolved_data, resolved_seed)
        return store_holder

    http_client_holder: dict[str, httpx.AsyncClient | None] = {"client": None}

    def get_shared_http_client() -> httpx.AsyncClient:
        client = http_client_holder["client"]
        if client is None or client.is_closed:
            limits = httpx.Limits(
                max_connections=_http_max_connections(),
                max_keepalive_connections=_http_max_keepalive(),
            )
            client = _REAL_HTTPX_ASYNC_CLIENT(limits=limits)
            http_client_holder["client"] = client
        return client

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        try:
            yield
        finally:
            client = http_client_holder["client"]
            http_client_holder["client"] = None
            if client is not None and not client.is_closed:
                await client.aclose()

    app = FastAPI(title="dsh-audit-shared-service", lifespan=lifespan)
    app.add_middleware(_SafeGZipMiddleware, minimum_size=_gzip_min_size())

    def resolve_caller(request: Request, *, write: bool = False, platform_admin_only: bool = False) -> dict:
        store = get_store()
        username = (request.headers.get("x-dsh-user") or "").strip()
        if not username:
            raise HTTPException(status_code=401, detail="未检测到平台同源网关实名身份")
        source = (request.headers.get("x-dsh-source") or "").strip().lower()
        if write and source != "browser":
            raise HTTPException(status_code=403, detail="公共素材写接口仅允许真实浏览器会话调用")
        is_plat_admin = (request.headers.get("x-dsh-is-admin") or "").strip() == "1"
        admins = store.list_admins()
        is_audit_admin = username in admins
        can_manage = is_plat_admin or is_audit_admin
        if platform_admin_only and not is_plat_admin:
            raise HTTPException(status_code=403, detail="仅平台管理员可任免审计管理员")
        if write and not can_manage:
            raise HTTPException(status_code=403, detail="仅审计管理员或平台管理员可维护公共标准素材")
        return {
            "username": username,
            "source": source,
            "isPlatformAdmin": is_plat_admin,
            "isAuditAdmin": is_audit_admin,
            "canManage": can_manage,
        }

    dir_cache: dict[str, object] = {"expires": 0.0, "items": []}

    async def fetch_idp_directory(*, strict: bool = True) -> list[dict]:
        now_mono = time.monotonic()
        if float(dir_cache["expires"]) > now_mono:
            return list(dir_cache["items"])  # type: ignore[arg-type]
        platform_url = _platform_url()
        svc_token = (os.environ.get("DSH_SERVICE_TOKEN") or "").strip()
        if not svc_token:
            msg = "未配置平台服务访问令牌（DSH_SERVICE_TOKEN），无法读取组织人员名录，请联系平台管理员检查服务配置"
            print(f"[审计公共素材] 警告: {msg}", flush=True)
            if strict:
                raise HTTPException(status_code=503, detail=msg)
            return []
        try:
            req_url = f"{platform_url}/api/idp/directory"
            req_headers = {"Authorization": f"token {svc_token}"}
            req_timeout = _idp_timeout_seconds()
            if httpx.AsyncClient is not _REAL_HTTPX_ASYNC_CLIENT:
                async with httpx.AsyncClient(timeout=req_timeout) as cli:
                    resp = await cli.get(req_url, headers=req_headers)
            else:
                cli = get_shared_http_client()
                resp = await cli.get(req_url, headers=req_headers, timeout=req_timeout)
            if resp.status_code != 200:
                msg = f"平台人员名录服务暂不可用（HTTP {resp.status_code}），请稍后重试"
                print(f"[审计公共素材] 警告: {msg}", flush=True)
                if strict:
                    raise HTTPException(status_code=503, detail=msg)
                return []
            payload = resp.json()
            users = payload.get("users") if isinstance(payload, dict) else None
            if not isinstance(users, list):
                msg = "平台人员名录返回格式异常，请联系平台管理员核查"
                print(f"[审计公共素材] 警告: {msg}", flush=True)
                if strict:
                    raise HTTPException(status_code=503, detail=msg)
                return []
            items = [
                {
                    "username": str(u.get("username") or "").strip(),
                    "realName": str(u.get("real_name") or u.get("username") or "").strip(),
                    "deptPath": str(u.get("dept_path") or "").strip(),
                }
                for u in users
                if isinstance(u, dict) and u.get("username") and u.get("enabled", True) is not False
            ]
            dir_cache["items"] = items
            dir_cache["expires"] = now_mono + _idp_cache_ttl_seconds()
            return items
        except HTTPException:
            raise
        except (httpx.HTTPError, ValueError) as exc:
            print(f"[审计公共素材] 警告: 无法连接平台人员名录服务：{exc}", flush=True)
            if strict:
                raise HTTPException(status_code=503, detail="无法连接平台人员名录服务，请稍后重试") from exc
            return []

    async def resolve_real_name(username: str) -> str:
        for u in await fetch_idp_directory(strict=False):
            if u.get("username") == username:
                return str(u.get("realName") or username)
        return username

    @app.exception_handler(HTTPException)
    async def http_exception_json(_request: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": {"code": f"HTTP_{exc.status_code}", "message": str(exc.detail)}},
        )

    @app.get("/", response_class=HTMLResponse)
    async def gateway_root_notice() -> HTMLResponse:
        restart_url_js = json.dumps(_instance_restart_url())
        hub_home_url_js = json.dumps(_hub_home_url())
        tokens_css_url = (os.environ.get("DSH_QINGHENG_CSS_URL") or "").strip()
        tokens_link = f'<link rel="stylesheet" href="{quote(tokens_css_url, safe="/:?=&")}" />\n' if tokens_css_url else ""
        html_doc = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>项目全过程智能审计已开通授权</title>
{tokens_link}<style>
  :root {{
    color-scheme: light dark;
  }}
  body {{
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: var(--q-bg, Canvas); color: var(--q-text-1, CanvasText);
    font: 14px/1.6 var(--q-font, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif);
  }}
  .card {{
    max-width: 480px; width: calc(100% - 40px); background: var(--q-surface-1, Canvas);
    border: 1px solid var(--q-line-strong, ButtonBorder); border-radius: var(--q-r-lg, 12px);
    padding: 28px 32px; text-align: center;
  }}
  h1 {{ margin: 0 0 10px; font-size: 18px; font-weight: 600; color: var(--q-text-1, CanvasText); }}
  p {{ margin: 0 0 20px; color: var(--q-text-2, GrayText); font-size: 13.5px; }}
  .err {{ color: var(--q-danger, Mark); margin: 0 0 14px; font-size: 13px; }}
  button {{
    border: 0; border-radius: var(--q-r-md, 8px); padding: 9px 20px; cursor: pointer;
    background: var(--q-brand, AccentColor); color: var(--q-text-on-brand, AccentColorText);
    font: inherit; font-weight: 500;
  }}
  button:hover:not(:disabled) {{ background: var(--q-brand-hover, AccentColor); }}
  button:disabled {{ opacity: 0.65; cursor: default; }}
</style>
</head>
<body>
  <main class="card">
    <h1>项目全过程智能审计已开通授权</h1>
    <p>当前个人工作台尚未装载项目全过程智能审计宿主路由，点击下方按钮重启一次工作台即可完整启用（历史对话与资料库文件完整保留）。</p>
    <p id="err" class="err" role="alert" hidden></p>
    <button id="btn" type="button">立即重启工作台启用</button>
  </main>
  <script>
    const RESTART_URL = {restart_url_js};
    const HUB_HOME_URL = {hub_home_url_js};
    const btn = document.getElementById('btn');
    const errEl = document.getElementById('err');
    btn.addEventListener('click', async () => {{
      btn.disabled = true;
      btn.textContent = '正在重启工作台…';
      errEl.hidden = true;
      try {{
        const resp = await fetch(RESTART_URL, {{
          method: 'POST',
          credentials: 'same-origin',
          headers: {{ 'Content-Type': 'application/json', 'X-DSH-Source': 'browser' }},
          body: '{{}}'
        }});
        const data = await resp.json().catch(() => ({{}}));
        if (!resp.ok) throw new Error(data.detail || (data.error && data.error.message) || ('HTTP ' + resp.status));
        const topWin = window.top || window;
        topWin.location.href = data.spawn_url || HUB_HOME_URL;
      }} catch (e) {{
        btn.disabled = false;
        btn.textContent = '立即重启工作台启用';
        errEl.textContent = String(e && e.message ? e.message : e);
        errEl.hidden = false;
      }}
    }});
  </script>
</body>
</html>"""
        return HTMLResponse(content=html_doc, status_code=200)

    @app.get("/healthz")
    async def healthz() -> dict:
        get_store()
        return {"ok": True, "service": "audit"}

    @app.get("/api/shared/bootstrap")
    async def shared_bootstrap(request: Request) -> dict:
        store = get_store()
        caller = resolve_caller(request)
        snap = store.load_references()
        return {
            "user": caller,
            "references": snap["status"],
            "checklists": store.list_checklists(),
        }

    @app.get("/api/shared/admins")
    async def get_admins(request: Request) -> dict:
        store = get_store()
        caller = resolve_caller(request)
        if not caller["canManage"]:
            raise HTTPException(status_code=403, detail="无权查看管理员配置列表")
        directory = await fetch_idp_directory()
        return {
            "admins": store.list_admins(),
            "canAssign": caller["isPlatformAdmin"],
            "directory": directory,
        }

    @app.put("/api/shared/admins")
    async def put_admins(request: Request) -> dict:
        store = get_store()
        caller = resolve_caller(request, write=True, platform_admin_only=True)
        body = await _read_json_body(request)
        if not isinstance(body.get("usernames"), list):
            raise HTTPException(status_code=400, detail="请提交有效的 usernames 数组")
        async with store.lock:
            saved = store.set_admins([str(u) for u in body["usernames"]], caller["username"])
        audit_log(caller["username"], "更新审计管理员名单", ",".join(saved) or "(空)", real_name=await resolve_real_name(caller["username"]))
        return {"ok": True, "admins": saved}

    @app.get("/api/shared/references/bundle")
    async def get_reference_bundle(request: Request) -> dict:
        store = get_store()
        resolve_caller(request)
        snap = store.load_references()
        return {
            "digest": snap["digest"],
            "policyCsv": snap["policyRaw"],
            "classificationCsv": snap["classificationRaw"],
            "status": snap["status"],
        }

    @app.get("/api/shared/references")
    async def search_references(
        request: Request,
        kind: str = Query(...),
        q: str = Query(default=""),
        offset: int = Query(default=0, ge=0, le=1_000_000),
        limit: int = Query(default=12, ge=1, le=1000),
    ) -> dict:
        store = get_store()
        caller = resolve_caller(request)
        result = store.search_references(kind, q, offset, limit)
        return {**result, "canManage": caller["canManage"], "isPlatformAdmin": caller["isPlatformAdmin"]}

    @app.get("/api/shared/references/export")
    async def export_references(request: Request, kind: str = Query(...)) -> dict:
        store = get_store()
        resolve_caller(request)
        csv_text, digest = store.export_csv(kind)
        return {"csv": csv_text, "digest": digest}

    @app.post("/api/shared/references/import")
    async def import_references(request: Request) -> dict:
        store = get_store()
        caller = resolve_caller(request, write=True)
        body = await _read_json_body(request)
        kind = str(body.get("kind") or "")
        csv_text = str(body.get("csv") or "")
        digest = str(body.get("digest") or "")
        async with store.lock:
            status = store.import_csv(kind, csv_text, digest)
        audit_log(caller["username"], f"批量导入公共参考库({kind})", f"新摘要={status['digest'][:12]}", real_name=await resolve_real_name(caller["username"]))
        return {"status": status}

    @app.post("/api/shared/references/upsert")
    async def upsert_reference(request: Request) -> dict:
        store = get_store()
        caller = resolve_caller(request, write=True)
        body = await _read_json_body(request)
        kind = str(body.get("kind") or "")
        entry = body.get("entry")
        digest = str(body.get("digest") or "")
        async with store.lock:
            out = store.upsert_reference(kind, entry, digest)
        audit_log(caller["username"], f"保存公共参考条目({kind})", f"ID={out['entry']['id']}", real_name=await resolve_real_name(caller["username"]))
        return out

    @app.post("/api/shared/references/remove")
    async def remove_reference(request: Request) -> dict:
        store = get_store()
        caller = resolve_caller(request, write=True)
        body = await _read_json_body(request)
        kind = str(body.get("kind") or "")
        entry_id = str(body.get("id") or "").strip()
        digest = str(body.get("digest") or "")
        if not entry_id:
            raise HTTPException(status_code=400, detail="参考ID不能为空")
        async with store.lock:
            status = store.remove_reference(kind, entry_id, digest)
        audit_log(caller["username"], f"删除公共参考条目({kind})", f"ID={entry_id}", real_name=await resolve_real_name(caller["username"]))
        return {"status": status}

    @app.post("/api/shared/checklists")
    async def upload_checklist(
        request: Request,
        fileName: str = Query(...),
        name: str = Query(default=""),
        description: str = Query(default=""),
        overwrite: bool = Query(default=False),
    ) -> dict:
        store = get_store()
        caller = resolve_caller(request, write=True)
        max_bytes = _max_checklist_bytes()
        limit_label = _format_limit_mb(max_bytes)
        raw_len = (request.headers.get("content-length") or "").strip()
        if raw_len:
            try:
                declared_len = int(raw_len)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail="无效的 Content-Length 请求头") from exc
            if declared_len < 0:
                raise HTTPException(status_code=400, detail="无效的 Content-Length 请求头")
            if declared_len > max_bytes:
                raise HTTPException(status_code=413, detail=f"事项库文件超过 {limit_label} 上限")
        buf = bytearray()
        async for chunk in request.stream():
            if not chunk:
                continue
            if len(buf) + len(chunk) > max_bytes:
                raise HTTPException(status_code=413, detail=f"事项库文件超过 {limit_label} 上限")
            buf.extend(chunk)
        content = bytes(buf)
        async with store.lock:
            record = store.save_checklist(
                file_name=fileName,
                title=name,
                description=description,
                content=content,
                actor=caller["username"],
                overwrite=overwrite,
            )
        audit_log(caller["username"], "上传公共标准事项库", f"{record['name']} ({record['bytes']}B)", real_name=await resolve_real_name(caller["username"]))
        return {"checklist": record, "checklists": store.list_checklists()}

    @app.get("/api/shared/checklists/{checklist_id}/bytes")
    async def download_checklist(checklist_id: str, request: Request) -> Response:
        store = get_store()
        resolve_caller(request)
        meta, data = store.get_checklist(checklist_id)
        encoded_name = quote(meta["fileName"])
        media = (
            "application/vnd.ms-excel"
            if meta["fileName"].lower().endswith(".xls")
            else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        return Response(
            content=data,
            media_type=media,
            headers={
                "content-disposition": f"attachment; filename*=UTF-8''{encoded_name}",
                "cache-control": "no-store",
                "etag": f'"{meta["digest"]}"',
                "x-checklist-digest": meta["digest"],
                "x-checklist-filename": encoded_name,
            },
        )

    @app.delete("/api/shared/checklists/{checklist_id}")
    async def remove_checklist(checklist_id: str, request: Request) -> dict:
        store = get_store()
        caller = resolve_caller(request, write=True)
        async with store.lock:
            store.delete_checklist(checklist_id)
        audit_log(caller["username"], "删除公共标准事项库", f"ID={checklist_id}", real_name=await resolve_real_name(caller["username"]))
        return {"ok": True, "checklists": store.list_checklists()}

    return app


app = create_app()
