#!/usr/bin/env python3
"""dsh-audit-plugin 仓内文档防漂移、安全合规红线与同源手册一致性巡检门禁（纯 Python 标准库）。

检查规则：
  R1  无个人本机绝对路径残留（/Users/、~/.codex/、C:\\Users\\、D:\\）与禁用明文测试口令/内测账号
  R2  Markdown 仓内相对链接与图片目标全部存在（AGENTS.md / README.md / GLOSSARY.md / docs/**/*.md / desktop/*.md）
  R3  活文档与前端源码零退役平台接口（/hub/api/user、/api/me/vault、redirect: 'manual'）
  R4  AGENTS.md 行数 <= 80 且 docs/adr/00*.md 全部具备合法 YAML frontmatter（status、date）
  R5  P-CHECK-1 ~ P-CHECK-6 与十条红线静态结构契约核验（Web 打包声明、健康探针、浏览器写保护、子路径自适应）
  R6  手册 .md 与配套 .docx 存在性与提交时间同步比对（默认 Warning，--strict 升级为 Error）
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

REPO_ROOT = Path(__file__).resolve().parents[1]

PERSONAL_PATH_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("/Users/", re.compile(r"/Users/")),
    ("~/.codex/", re.compile(r"~/\.codex/")),
    (r"C:\Users\\", re.compile(r"(?<![A-Za-z0-9_])[Cc]:[\\/]Users[\\/]")),
    (r"D:\\", re.compile(r"(?<![A-Za-z0-9_])[Dd]:[\\/]")),
)

FORBIDDEN_SECRETS: tuple[str, ...] = (
    "Cqep." + "1234",
    "waibuce",
    "yikedeng",
    "lidehui",
)

FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
INLINE_CODE_RE = re.compile(r"(`+)(?:(?!\1).)*?\1")
MD_LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)]+)\)")

LIVE_DOCS: tuple[str, ...] = (
    "AGENTS.md",
    "README.md",
    "CHANGELOG.md",
    "GLOSSARY.md",
    "docs/scenario-overview.md",
    "docs/specs/audit.md",
    "docs/architecture.md",
    "docs/manual.md",
    "docs/审计智能体分角色快速上手指南.md",
)

RETIRED_TOKENS: tuple[str, ...] = (
    "/hub/api/user",
    "/api/me/vault",
    "redirect: 'manual'",
    'redirect: "manual"',
)

RETIREMENT_EXEMPT_WORDS: tuple[str, ...] = (
    "禁用",
    "零",
    "无外网",
    "无废弃",
    "下线",
    "清零",
    "废止",
    "退役",
    "移除",
)

ALLOWED_ADR_STATUSES: frozenset[str] = frozenset(
    {"Accepted", "Amended", "Superseded", "Proposed", "Deprecated"}
)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
YAML_KV_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$")

DOCX_PAIRS: tuple[tuple[str, str, str], ...] = (
    (
        "docs/manual.md",
        "docs/审计智能体操作手册.docx",
        "python tools/build_manual.py",
    ),
    (
        "docs/审计智能体分角色快速上手指南.md",
        "docs/审计智能体分角色快速上手指南.docx",
        "python tools/build_quickstart.py",
    ),
)


def _rel(path: Path, root: Path) -> str:
    return path.relative_to(root).as_posix()


def iter_markdown_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for name in ("AGENTS.md", "README.md", "CHANGELOG.md", "GLOSSARY.md", "THIRD_PARTY_NOTICES.md"):
        candidate = root / name
        if candidate.is_file():
            files.append(candidate)
    for sub in ("docs", "desktop"):
        sub_dir = root / sub
        if sub_dir.is_dir():
            files.extend(sorted(p for p in sub_dir.rglob("*.md") if p.is_file()))
    return files


def check_r1_paths_and_secrets(root: Path) -> list[str]:
    errors: list[str] = []
    for md_path in iter_markdown_files(root):
        rel = _rel(md_path, root)
        lines = md_path.read_text(encoding="utf-8").splitlines()
        for lineno, line in enumerate(lines, 1):
            for label, pattern in PERSONAL_PATH_PATTERNS:
                if pattern.search(line):
                    errors.append(f"{rel}:{lineno}: 禁止包含个人本机路径（命中 {label}）")
            for secret in FORBIDDEN_SECRETS:
                if secret in line:
                    errors.append(f"{rel}:{lineno}: 禁止在文档中包含测试口令或内测账号（命中 {secret}）")

    exempt_path_pattern_defs = {"tools/repo-check.py", "tools/doc_builder_common.py"}
    for src_dir_name in ("src", "service", "scripts", "tests", "tools"):
        src_dir = root / src_dir_name
        if not src_dir.is_dir():
            continue
        for file_path in sorted(src_dir.rglob("*")):
            if not file_path.is_file() or file_path.suffix not in {".py", ".ts", ".js", ".mjs", ".css"}:
                continue
            rel = _rel(file_path, root)
            if rel in exempt_path_pattern_defs:
                continue
            text = file_path.read_text(encoding="utf-8", errors="replace")
            for lineno, line in enumerate(text.splitlines(), 1):
                for label, pattern in PERSONAL_PATH_PATTERNS:
                    if pattern.search(line):
                        errors.append(f"{rel}:{lineno}: 禁止在源码/脚本/测试中包含个人本机路径（命中 {label}）")
            for secret in FORBIDDEN_SECRETS:
                if secret in text:
                    errors.append(f"{rel}: 禁止在源码/测试中硬编码测试口令或内测账号（命中 {secret}）")
    return errors


def _extract_link_target(raw_inside: str) -> str:
    text = raw_inside.strip()
    if not text:
        return ""
    if text.startswith("<"):
        end = text.find(">")
        if end != -1:
            return text[1:end].strip()
    return text.split()[0]


def check_r2_relative_links(root: Path) -> list[str]:
    errors: list[str] = []
    skip_prefixes = (
        "http://",
        "https://",
        "file://",
        "mailto:",
        "#",
        "data:",
        "javascript:",
    )

    for md_path in iter_markdown_files(root):
        rel = _rel(md_path, root)
        fence_char = ""
        fence_len = 0
        lines = md_path.read_text(encoding="utf-8").splitlines()

        for lineno, line in enumerate(lines, 1):
            fence_match = FENCE_RE.match(line)
            if fence_match:
                marker = fence_match.group(1)
                if not fence_char:
                    fence_char = marker[0]
                    fence_len = len(marker)
                elif marker[0] == fence_char and len(marker) >= fence_len:
                    trailing = line[fence_match.end() :].strip()
                    if not trailing:
                        fence_char = ""
                        fence_len = 0
                continue
            if fence_char:
                continue

            cleaned = INLINE_CODE_RE.sub("CODE", line)
            for match in MD_LINK_RE.finditer(cleaned):
                raw_target = _extract_link_target(match.group(1))
                if not raw_target or raw_target.startswith(skip_prefixes):
                    continue
                target_no_anchor = unquote(raw_target.split("#", 1)[0].split("?", 1)[0]).strip()
                if not target_no_anchor:
                    continue
                resolved = (md_path.parent / target_no_anchor).resolve()
                if not resolved.exists():
                    errors.append(f"{rel}:{lineno}: 相对链接目标不存在 -> {raw_target}")
                elif root not in resolved.parents and resolved != root:
                    errors.append(f"{rel}:{lineno}: 相对链接越出仓库根目录 -> {raw_target}")
    return errors


def _line_clause_is_retirement_statement(line: str, token: str) -> bool:
    for cell in line.split("|"):
        if token not in cell:
            continue
        for clause in re.split(r"[。；;！？]", cell):
            if token in clause and not any(word in clause for word in RETIREMENT_EXEMPT_WORDS):
                return False
    return True


def check_r3_retired_tokens(root: Path) -> list[str]:
    errors: list[str] = []
    for rel in LIVE_DOCS:
        doc_path = root / rel
        if not doc_path.is_file():
            errors.append(f"{rel}: 规范要求的核心文档缺失")
            continue

        skip_revision_section = False
        lines = doc_path.read_text(encoding="utf-8").splitlines()
        for lineno, line in enumerate(lines, 1):
            if rel == "docs/specs/audit.md":
                if re.match(r"^##\s+修订记录\b", line):
                    skip_revision_section = True
                    continue
                if skip_revision_section and re.match(r"^##\s+", line):
                    skip_revision_section = False
            if skip_revision_section:
                continue

            for token in RETIRED_TOKENS:
                if token in line and not _line_clause_is_retirement_statement(line, token):
                    errors.append(f"{rel}:{lineno}: 活文档残留已退役平台接口 `{token}`")

    client_dir = root / "src" / "client"
    if client_dir.is_dir():
        for js_file in sorted(client_dir.rglob("*.js")):
            rel = _rel(js_file, root)
            text = js_file.read_text(encoding="utf-8")
            for token in RETIRED_TOKENS:
                if token in text:
                    errors.append(f"{rel}: 前端源码包含已废弃接口或配置 `{token}`")
    return errors


def _parse_yaml_frontmatter(lines: list[str]) -> tuple[dict[str, str | None] | None, str | None]:
    if not lines or lines[0].strip() != "---":
        return None, "文件未以 YAML frontmatter `---` 开头"
    end_idx = -1
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx == -1:
        return None, "YAML frontmatter 缺少结束分隔线 `---`"

    data: dict[str, str | None] = {}
    for offset, raw in enumerate(lines[1:end_idx], 2):
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = YAML_KV_RE.match(stripped)
        if not match:
            return None, f"YAML frontmatter 第 {offset} 行语法非法: {stripped}"
        key, val = match.group(1), match.group(2).strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        data[key] = None if val in ("", "null", "Null", "NULL", "~") else val
    return data, None


def check_r4_agents_and_adr(root: Path) -> list[str]:
    errors: list[str] = []
    agents_path = root / "AGENTS.md"
    if not agents_path.is_file():
        errors.append("AGENTS.md 缺失")
    else:
        line_count = len(agents_path.read_text(encoding="utf-8").splitlines())
        if line_count > 80:
            errors.append(f"AGENTS.md 行数超限（当前 {line_count} 行 > 80 行上限）")

    spec_path = root / "docs" / "specs" / "audit.md"
    if spec_path.is_file():
        spec_text = spec_path.read_text(encoding="utf-8")
        if "## 修订记录" not in spec_text:
            errors.append("docs/specs/audit.md 缺少 `## 修订记录` 章节")

    pkg_path = root / "package.json"
    changelog_path = root / "CHANGELOG.md"
    if pkg_path.is_file() and changelog_path.is_file():
        pkg_ver = str(json.loads(pkg_path.read_text(encoding="utf-8")).get("version") or "").strip()
        cl_text = changelog_path.read_text(encoding="utf-8")
        if pkg_ver and not re.search(rf"^##\s+\[{re.escape(pkg_ver)}\]", cl_text, re.MULTILINE):
            errors.append(f"CHANGELOG.md 缺少当前 package.json 版本对应的章节 `## [{pkg_ver}]`")

    adr_dir = root / "docs" / "adr"
    adr_files = sorted(adr_dir.glob("00*.md")) if adr_dir.is_dir() else []
    if not adr_files:
        errors.append("docs/adr/: 未找到任何 00*.md ADR 文件")
        return errors

    for adr_path in adr_files:
        rel = _rel(adr_path, root)
        lines = adr_path.read_text(encoding="utf-8").splitlines()
        meta, err = _parse_yaml_frontmatter(lines)
        if err or meta is None:
            errors.append(f"{rel}: {err}")
            continue
        status = meta.get("status")
        date_val = meta.get("date")
        if not status or status not in ALLOWED_ADR_STATUSES:
            errors.append(f"{rel}: frontmatter `status={status}` 不在允许枚举 {sorted(ALLOWED_ADR_STATUSES)}")
        if not date_val or not DATE_RE.match(date_val):
            errors.append(f"{rel}: frontmatter 缺少合法 `date`（需 YYYY-MM-DD）")
    return errors


def check_r5_onboarding_compliance(root: Path) -> list[str]:
    errors: list[str] = []
    pack_web = root / "scripts" / "pack-web.mjs"
    if not pack_web.is_file():
        errors.append("scripts/pack-web.mjs 缺失（P-CHECK-1）")
    else:
        text = pack_web.read_text(encoding="utf-8")
        for token in ("dsh-web-audit", "business-app", "serviceName: 'audit'", "port: 8000", "bcprov.jar"):
            if token not in text:
                errors.append(f"scripts/pack-web.mjs 缺少标准一体包关键契约标识: {token}")
        if "digitalEmployee" in text:
            errors.append("scripts/pack-web.mjs 禁止包含已退役过渡字段 dsh.digitalEmployee（须改由原生 cordis.patch.yml 声明）")

    preset_yml = root / "presets" / "audit-desktop" / "cordis.patch.yml"
    if not preset_yml.is_file():
        errors.append("presets/audit-desktop/cordis.patch.yml 缺失")
    else:
        preset_text = preset_yml.read_text(encoding="utf-8")
        for token in ("@deepseek-ai/dsh-agent-preset", "id: audit-desktop", "name: 项目审计专员"):
            if token not in preset_text:
                errors.append(f"presets/audit-desktop/cordis.patch.yml 缺少原生数字员工关键声明: {token}")

    svc_app = root / "service" / "app.py"
    if not svc_app.is_file():
        errors.append("service/app.py 缺失（P-CHECK-1）")
    else:
        svc_text = svc_app.read_text(encoding="utf-8")
        for token in ('"/healthz"', '"x-dsh-user"', '"x-dsh-source"', '"browser"', "/api/idp/directory", "flush=True"):
            if token not in svc_text:
                errors.append(f"service/app.py 缺少平台安全红线关键实现标识: {token}")

    urls_js = root / "src" / "client" / "urls.js"
    if not urls_js.is_file():
        errors.append("src/client/urls.js 缺失（P-CHECK-3）")
    else:
        urls_text = urls_js.read_text(encoding="utf-8")
        for token in ("/api/audit-desktop/", "/services/platform/apps/audit/api/shared", "/services/platform/api/instance/restart"):
            if token not in urls_text:
                errors.append(f"src/client/urls.js 缺少同源路径解析标识: {token}")
    return errors


def _git_last_commit_ts(root: Path, rel_path: str) -> int | None:
    try:
        proc = subprocess.run(
            ["git", "log", "-1", "--format=%ct", "--", rel_path],
            cwd=str(root),
            capture_output=True,
            text=True,
            check=False,
        )
        raw = proc.stdout.strip()
        return int(raw) if proc.returncode == 0 and raw.isdigit() else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def check_r6_docx_freshness(root: Path) -> list[str]:
    warnings: list[str] = []
    for md_rel, docx_rel, rebuild_cmd in DOCX_PAIRS:
        md_path = root / md_rel
        docx_path = root / docx_rel
        if not md_path.is_file():
            warnings.append(f"{md_rel}: 源 Markdown 文件缺失，请运行 `{rebuild_cmd}`")
            continue
        if not docx_path.is_file():
            warnings.append(f"{docx_rel}: 配套 .docx 缺失，请运行 `{rebuild_cmd}`")
            continue
        if docx_path.stat().st_size < 5_000:
            warnings.append(f"{docx_rel}: 配套 .docx 体积异常偏小（{docx_path.stat().st_size}B）")

        if abs(md_path.stat().st_mtime - docx_path.stat().st_mtime) > 120 and md_path.stat().st_mtime > docx_path.stat().st_mtime:
            warnings.append(f"{md_rel} 本地修改时间晚于 {docx_rel}，请运行 `{rebuild_cmd}` 同步重建")

        md_ts = _git_last_commit_ts(root, md_rel)
        docx_ts = _git_last_commit_ts(root, docx_rel)
        if md_ts is not None and docx_ts is not None and md_ts > docx_ts:
            warnings.append(
                f"{md_rel} 最新提交时间晚于 {docx_rel}（{md_ts} > {docx_ts}），请运行 `{rebuild_cmd}` 同步重建"
            )
    return warnings


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="dsh-audit-plugin 仓内文档与安全合规一致性门禁")
    parser.add_argument("--strict", action="store_true", help="严格模式：将 R6 (.docx 同步提示) 也视为错误")
    parser.add_argument("--root", type=Path, default=REPO_ROOT, help="仓库根目录路径")
    args = parser.parse_args(argv)
    root = args.root.resolve()

    hard_checks = (
        ("R1", "无个人本机路径与明文敏感测试标记残留", check_r1_paths_and_secrets),
        ("R2", "Markdown 仓内相对链接全部有效", check_r2_relative_links),
        ("R3", "活文档与前端零废弃平台接口", check_r3_retired_tokens),
        ("R4", "AGENTS 行数上限与 ADR 元数据完备", check_r4_agents_and_adr),
        ("R5", "P-CHECK-1~6 与十条红线结构核验", check_r5_onboarding_compliance),
    )

    total_errors = 0
    for code, title, fn in hard_checks:
        issues = fn(root)
        if issues:
            total_errors += len(issues)
            print(f"[FAIL] {code} {title} ({len(issues)} 项)")
            for item in issues:
                print(f"       - {item}")
        else:
            print(f"[PASS] {code} {title}")

    r6_warnings = check_r6_docx_freshness(root)
    if r6_warnings:
        level = "FAIL" if args.strict else "WARN"
        print(f"[{level}] R6 .docx 同源手册同步校验 ({len(r6_warnings)} 项)")
        for item in r6_warnings:
            print(f"       - {item}")
        if args.strict:
            total_errors += len(r6_warnings)
    else:
        print("[PASS] R6 .docx 同源手册同步校验")

    warn_count = 0 if args.strict else len(r6_warnings)
    print(f"\nSummary: {total_errors} error(s), {warn_count} warning(s)")
    return 1 if total_errors > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
