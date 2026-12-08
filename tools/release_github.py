#!/usr/bin/env python3
"""一键规范化版本发布脚本（SemVer 校验 + 全量严格门禁 + Tag + GitHub Release 制品挂载）。

标准发版流程：
1. 读取（或通过 `--bump <X.Y.Z>` 更新）`package.json` 版本号，强制校验 `CHANGELOG.md` 存在 `## [<version>]` 章节并提取本版更新说明；
2. 执行 `python3 tools/verify.py fast --strict` 全量七重门禁（同步产出最新 `dist/web/dsh-web-audit-<version>.tgz`）；
3. 为 Web 标准一体包与同源可打印 Word 手册生成 `SHA256SUMS.txt` 完整性校验清单；
4. 校验本地 Git 工作区干净后，创建或校验注解标签 `v<version>`、推送 `main` 与标签至远端，并通过 `gh release` 发布带成品附件的正式版（含 `-rc/-beta/-alpha` 后缀时自动标为 `Pre-release`）。

用法示例：
  python3 tools/release_github.py --dry-run
  python3 tools/release_github.py
  python3 tools/release_github.py --bump 0.7.2
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$")


def _run(cmd: list[str], *, check: bool = True, capture: bool = False, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=str(REPO_ROOT),
        check=check,
        text=True,
        capture_output=capture,
        env=env,
    )


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def extract_changelog_section(changelog_text: str, version: str) -> tuple[str, str]:
    pattern = re.compile(
        rf"^##\s+\[{re.escape(version)}\]\s*(?:-\s*(\S+))?\s*$",
        re.MULTILINE,
    )
    match = pattern.search(changelog_text)
    if not match:
        raise ValueError(f"CHANGELOG.md 中未找到 `## [{version}]` 章节，请先补充本版更新日志后再发版。")
    release_date = (match.group(1) or "").strip()
    start = match.end()
    next_heading = re.search(r"^##\s+\[", changelog_text[start:], re.MULTILINE)
    raw_body = changelog_text[start : start + next_heading.start()] if next_heading else changelog_text[start:]
    cleaned = re.sub(r"\n---\s*\Z", "", raw_body.strip()).strip()
    if not cleaned:
        raise ValueError(f"CHANGELOG.md 中 `## [{version}]` 章节内容为空。")
    return release_date, cleaned


def build_release_notes(version: str, release_date: str, changelog_body: str, assets: list[tuple[Path, str]]) -> str:
    header = f"项目全过程智能审计（Web `dsh-web-audit` + 桌面 `@dsh-audit/desktop-plugin` 双端同源）**v{version}**"
    if release_date:
        header += f"（发布日期：{release_date}）"

    asset_rows = []
    for asset, label in assets:
        if asset.name == "SHA256SUMS.txt":
            continue
        size_kb = asset.stat().st_size / 1024.0
        size_str = f"{size_kb / 1024.0:.2f} MB" if size_kb >= 1024 else f"{size_kb:.1f} KB"
        disp = f"`{asset.name}`（{label}）" if label else f"`{asset.name}`"
        asset_rows.append(f"| {disp} | {size_str} | `{_sha256(asset)}` |")

    table = "\n".join(
        [
            "| 成品附件 | 体积 | SHA-256 校验摘要 |",
            "| --- | --- | --- |",
            *asset_rows,
        ]
    )

    install_guide = (
        "### 安装与升级说明\n"
        "- **DSH 内网多用户平台（「渝电小信」）**：下载本 Release 附件中的 "
        f"`dsh-web-audit-{version}.tgz`，进入平台运营管理台（`/ops`）导入标准包并配置授权范围即可升级（历史项目成果与公共参考库数据自动保留）。\n"
        "- **离线完整性核验**：下载同目录 `SHA256SUMS.txt` 后执行 `shasum -a 256 -c SHA256SUMS.txt`（或 `sha256sum -c SHA256SUMS.txt`）。"
    )
    return f"{header}\n\n{changelog_body}\n\n---\n\n{install_guide}\n\n### 制品校验清单\n\n{table}\n"


def bump_package_version(pkg_path: Path, new_version: str) -> None:
    raw = json.loads(pkg_path.read_text(encoding="utf-8"))
    raw["version"] = new_version
    pkg_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验并发布 dsh-audit-plugin GitHub Release")
    parser.add_argument("--bump", default="", help="可选：先将 package.json 版本号更新为指定 SemVer 并自动提交")
    parser.add_argument("--remote", default="origin", help="远端名称（默认 origin）")
    parser.add_argument("--branch", default="main", help="允许发版的主分支名（默认 main）")
    parser.add_argument("--skip-verify", action="store_true", help="跳过重复执行 verify.py（仅限刚在同提交跑完严格门禁后使用）")
    parser.add_argument("--dry-run", action="store_true", help="仅预演校验并打印生成的 Release Notes 与制品摘要，不推送不发版")
    args = parser.parse_args(argv)

    pkg_path = REPO_ROOT / "package.json"
    changelog_path = REPO_ROOT / "CHANGELOG.md"
    if not pkg_path.is_file() or not changelog_path.is_file():
        print("[ERROR] 缺少 package.json 或 CHANGELOG.md", file=sys.stderr)
        return 2

    if args.bump:
        if not SEMVER_RE.match(args.bump):
            print(f"[ERROR] 非法 SemVer 版本号: {args.bump}", file=sys.stderr)
            return 2
        bump_package_version(pkg_path, args.bump)
        print(f"[release] 已更新 package.json version -> {args.bump}")

    pkg_data = json.loads(pkg_path.read_text(encoding="utf-8"))
    version = str(pkg_data.get("version") or "").strip()
    if not SEMVER_RE.match(version):
        print(f"[ERROR] package.json version 非法: {version}", file=sys.stderr)
        return 2

    try:
        release_date, changelog_body = extract_changelog_section(
            changelog_path.read_text(encoding="utf-8"),
            version,
        )
    except ValueError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 2

    if not args.skip_verify:
        env = os.environ.copy()
        env["NO_PROXY"] = "127.0.0.1,localhost"
        env["no_proxy"] = "127.0.0.1,localhost"
        print("[release] 正在运行全量严格门禁 python3 tools/verify.py fast --strict ...")
        _run([sys.executable, "tools/verify.py", "fast", "--strict"], env=env)
    else:
        tgz_check = REPO_ROOT / "dist" / "web" / f"dsh-web-audit-{version}.tgz"
        if not tgz_check.is_file():
            _run(["npm", "run", "pack:web"])

    web_dir = REPO_ROOT / "dist" / "web"
    web_tgz = web_dir / f"dsh-web-audit-{version}.tgz"
    manual_src = REPO_ROOT / "docs" / "审计智能体操作手册.docx"
    quickstart_src = REPO_ROOT / "docs" / "审计智能体分角色快速上手指南.docx"
    for src_file in (web_tgz, manual_src, quickstart_src):
        if not src_file.is_file():
            print(f"[ERROR] 缺少发版必需制品文件: {src_file}", file=sys.stderr)
            return 2

    # GitHub Releases uploads API 要求附件物理文件名为纯 ASCII，通过 `#中文标签` 呈现友好说明
    manual_ascii = web_dir / f"dsh-audit-manual-{version}.docx"
    quickstart_ascii = web_dir / f"dsh-audit-quickstart-{version}.docx"
    shutil.copy2(manual_src, manual_ascii)
    shutil.copy2(quickstart_src, quickstart_ascii)

    staged_assets: list[tuple[Path, str]] = [
        (web_tgz, "Web 全栈标准一体包"),
        (manual_ascii, "审计智能体操作手册"),
        (quickstart_ascii, "审计智能体分角色快速上手指南"),
    ]
    sums_path = web_dir / "SHA256SUMS.txt"
    sums_lines = [f"{_sha256(p)}  {p.name}" for p, _ in staged_assets]
    sums_path.write_text("\n".join(sums_lines) + "\n", encoding="utf-8")
    all_assets: list[tuple[Path, str]] = [*staged_assets, (sums_path, "SHA-256 校验清单")]

    tag_name = f"v{version}"
    is_prerelease = "-" in version
    notes = build_release_notes(version, release_date, changelog_body, all_assets)

    if args.dry_run:
        print(f"\n=== DRY RUN: {tag_name} ({'Pre-release' if is_prerelease else 'Latest Release'}) ===")
        print(notes)
        return 0

    if not shutil.which("gh"):
        print("[ERROR] 未检测到 GitHub CLI (`gh`)，请先安装并执行 `gh auth login`", file=sys.stderr)
        return 2

    cur_branch = _run(["git", "rev-parse", "--abbrev-ref", "HEAD"], capture=True).stdout.strip()
    if cur_branch != args.branch:
        print(f"[ERROR] 当前分支为 `{cur_branch}`，请切换到 `{args.branch}` 主分支后再发版", file=sys.stderr)
        return 2

    dirty = _run(["git", "status", "--porcelain"], capture=True).stdout.strip()
    if dirty:
        if args.bump and dirty.splitlines() == [" M package.json"]:
            _run(["git", "add", "package.json"])
            _run(["git", "commit", "-m", f"chore(release): bump version to v{version}"])
        else:
            print(f"[ERROR] Git 工作区存在未提交改动，请先提交后再发版:\n{dirty}", file=sys.stderr)
            return 2

    existing_tags = set(_run(["git", "tag", "-l", tag_name], capture=True).stdout.split())
    head_sha = _run(["git", "rev-parse", "HEAD"], capture=True).stdout.strip()
    if tag_name in existing_tags:
        tag_sha = _run(["git", "rev-list", "-n", "1", tag_name], capture=True).stdout.strip()
        if tag_sha != head_sha:
            print(f"[ERROR] 标签 `{tag_name}` 已存在且指向旧提交 {tag_sha[:7]}（当前 HEAD 为 {head_sha[:7]}），请升级版本号发新版", file=sys.stderr)
            return 2
    else:
        _run(["git", "tag", "-a", tag_name, "-m", f"Release {tag_name} — 项目全过程智能审计"])

    print(f"[release] 推送分支 `{args.branch}` 与标签 `{tag_name}` 至 `{args.remote}` ...")
    _run(["git", "push", args.remote, args.branch])
    _run(["git", "push", args.remote, tag_name])

    title = f"{tag_name} — 项目全过程智能审计"
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".md", delete=False) as tmp:
        tmp.write(notes)
        notes_file = Path(tmp.name)

    try:
        view_res = _run(["gh", "release", "view", tag_name], check=False, capture=True)
        asset_specs = [f"{p}#{lbl}" if lbl else str(p) for p, lbl in all_assets]
        if view_res.returncode == 0:
            edit_cmd = ["gh", "release", "edit", tag_name, "--title", title, "--notes-file", str(notes_file)]
            edit_cmd.append("--prerelease" if is_prerelease else "--latest")
            _run(edit_cmd)
            _run(["gh", "release", "upload", tag_name, *asset_specs, "--clobber"])
        else:
            create_cmd = [
                "gh",
                "release",
                "create",
                tag_name,
                *asset_specs,
                "--verify-tag",
                "--title",
                title,
                "--notes-file",
                str(notes_file),
            ]
            create_cmd.append("--prerelease" if is_prerelease else "--latest")
            _run(create_cmd)
    finally:
        notes_file.unlink(missing_ok=True)

    url = _run(["gh", "release", "view", tag_name, "--json", "url", "-q", ".url"], capture=True).stdout.strip()
    print(f"[release] 发布完成: {url}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
