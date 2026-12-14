#!/usr/bin/env python3
"""跨平台统一工程验证门禁（纯 Python 标准库调度）。

用法：
    python tools/verify.py fast [--strict] [--only py-lint,ui-lint,repo-check,service-pytest,full-verify,pack-web]
"""

from __future__ import annotations

import argparse
import ast
import contextlib
import importlib.util
import os
import shutil
import subprocess
import sys
import tarfile
import time
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]


@dataclass
class StepResult:
    name: str
    status: str  # PASS | FAIL | SKIP
    elapsed: float
    detail: str = ""


def _configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            with contextlib.suppress(OSError, ValueError):
                reconfigure(encoding="utf-8", errors="replace")


def _build_env() -> dict[str, str]:
    env = dict(os.environ)
    env.setdefault("NO_PROXY", "127.0.0.1,localhost")
    env.setdefault("no_proxy", "127.0.0.1,localhost")
    if not env.get("JAVA_HOME"):
        for candidate in (
            "/opt/homebrew/opt/openjdk",
            "/usr/local/opt/openjdk",
        ):
            if (Path(candidate) / "bin" / "java").is_file():
                env["JAVA_HOME"] = candidate
                env["PATH"] = f"{candidate}/bin:{env.get('PATH', '')}"
                break
    return env


def _run_cmd(
    cmd: list[str],
    *,
    cwd: Path = REPO_ROOT,
    env: dict[str, str] | None = None,
    timeout: int | None = None,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=str(cwd),
        env=env or _build_env(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def _tail_output(proc: subprocess.CompletedProcess[str], max_lines: int = 35) -> str:
    combined = "\n".join(part for part in (proc.stdout.strip(), proc.stderr.strip()) if part)
    if not combined:
        return ""
    lines = combined.splitlines()
    return "\n".join(lines[-max_lines:])


def _last_nonempty_line(text: str) -> str:
    for line in reversed(text.splitlines()):
        stripped = line.strip()
        if stripped:
            return stripped
    return ""


def _find_python_with_mod(mod_name: str) -> str | None:
    if importlib.util.find_spec(mod_name) is not None:
        return sys.executable
    for venv_py in (
        REPO_ROOT / ".venv" / "bin" / "python",
        REPO_ROOT.parent / "dsh-web-intranet" / ".venv" / "bin" / "python",
    ):
        if venv_py.is_file():
            chk = subprocess.run([str(venv_py), "-c", f"import {mod_name}"], capture_output=True, check=False)
            if chk.returncode == 0:
                return str(venv_py)
    return None


def _find_ruff_cmd() -> list[str] | None:
    ruff_bin = shutil.which("ruff")
    if ruff_bin:
        return [ruff_bin]
    py_with_ruff = _find_python_with_mod("ruff")
    if py_with_ruff:
        return [py_with_ruff, "-m", "ruff"]
    return None


def _stdlib_python_hygiene(targets: tuple[str, ...]) -> list[str]:
    issues: list[str] = []
    for rel_dir in targets:
        base = REPO_ROOT / rel_dir
        if not base.is_dir():
            continue
        for py_file in sorted(base.rglob("*.py")):
            rel = py_file.relative_to(REPO_ROOT).as_posix()
            src = py_file.read_text(encoding="utf-8")
            try:
                tree = ast.parse(src, filename=rel)
            except SyntaxError as exc:
                issues.append(f"{rel}:{exc.lineno}: SyntaxError: {exc.msg}")
                continue

            imported: dict[str, int] = {}
            used: set[str] = set()
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        imported[alias.asname or alias.name.split(".")[0]] = node.lineno
                elif isinstance(node, ast.ImportFrom) and node.module != "__future__":
                    for alias in node.names:
                        imported[alias.asname or alias.name] = node.lineno
                elif isinstance(node, ast.Name):
                    used.add(node.id)
                if isinstance(node, ast.ExceptHandler) and node.type is None:
                    issues.append(f"{rel}:{node.lineno}: 禁止裸 `except:` 吞异常（违反 Fail-Loud 规则）")
                if (
                    isinstance(node, ast.ExceptHandler)
                    and len(node.body) == 1
                    and isinstance(node.body[0], ast.Pass)
                    and rel.startswith("service/")
                ):
                    issues.append(f"{rel}:{node.lineno}: service/ 内禁止 `except ...: pass` 静默吞错")
            for sym, lineno in imported.items():
                if sym not in used:
                    issues.append(f"{rel}:{lineno}: 未使用的导入 `{sym}`")
    return issues


def step_py_lint(_strict: bool) -> StepResult:
    t0 = time.monotonic()
    targets = ("service", "tests", "tools")
    ruff_cmd = _find_ruff_cmd()
    if ruff_cmd:
        proc = _run_cmd([*ruff_cmd, "check", *targets])
        elapsed = time.monotonic() - t0
        if proc.returncode == 0:
            return StepResult("py-lint", "PASS", elapsed, f"ruff: {_last_nonempty_line(proc.stdout) or '0 errors'}")
        print(_tail_output(proc))
        return StepResult("py-lint", "FAIL", elapsed, f"ruff exit {proc.returncode}")

    issues = _stdlib_python_hygiene(targets)
    elapsed = time.monotonic() - t0
    if issues:
        for item in issues:
            print(f"  - {item}")
        return StepResult("py-lint", "FAIL", elapsed, f"{len(issues)} AST hygiene violations")
    py_count = sum(len(list((REPO_ROOT / d).rglob("*.py"))) for d in targets if (REPO_ROOT / d).is_dir())
    return StepResult("py-lint", "PASS", elapsed, f"AST & Fail-Loud check clean ({py_count} files)")


def step_js_check(strict: bool) -> StepResult:
    t0 = time.monotonic()
    node_bin = shutil.which("node")
    if not node_bin:
        return StepResult("js-check", "FAIL" if strict else "SKIP", time.monotonic() - t0, "node not installed")
    cmd = [node_bin, "--no-warnings", "tools/js-check.mjs"]
    if strict:
        cmd.append("--strict")
    proc = _run_cmd(cmd, timeout=60)
    elapsed = time.monotonic() - t0
    if proc.returncode == 0:
        return StepResult("js-check", "PASS", elapsed, _last_nonempty_line(proc.stdout))
    print(_tail_output(proc))
    return StepResult("js-check", "FAIL", elapsed, f"exit {proc.returncode}")


def step_ui_lint(strict: bool) -> StepResult:
    t0 = time.monotonic()
    node_bin = shutil.which("node")
    if not node_bin:
        return StepResult("ui-lint", "FAIL" if strict else "SKIP", time.monotonic() - t0, "node not installed")
    proc = _run_cmd([node_bin, "tools/ui-lint.mjs", "src/client"])
    elapsed = time.monotonic() - t0
    if proc.returncode == 0:
        return StepResult("ui-lint", "PASS", elapsed, _last_nonempty_line(proc.stdout))
    print(_tail_output(proc))
    return StepResult("ui-lint", "FAIL", elapsed, f"exit {proc.returncode}")


def step_repo_check(strict: bool) -> StepResult:
    t0 = time.monotonic()
    cmd = [sys.executable, "tools/repo-check.py", *(["--strict"] if strict else [])]
    proc = _run_cmd(cmd)
    elapsed = time.monotonic() - t0
    if proc.returncode == 0:
        return StepResult("repo-check", "PASS", elapsed, _last_nonempty_line(proc.stdout))
    print(_tail_output(proc))
    return StepResult("repo-check", "FAIL", elapsed, f"exit {proc.returncode}")


def step_service_pytest(strict: bool) -> StepResult:
    t0 = time.monotonic()
    py_pytest = _find_python_with_mod("pytest")
    if not py_pytest:
        return StepResult("service-pytest", "FAIL" if strict else "SKIP", time.monotonic() - t0, "pytest not installed")
    proc = _run_cmd([py_pytest, "-m", "pytest", "tests/service", "-q"])
    elapsed = time.monotonic() - t0
    if proc.returncode == 0:
        return StepResult("service-pytest", "PASS", elapsed, _last_nonempty_line(proc.stdout))
    print(_tail_output(proc))
    return StepResult("service-pytest", "FAIL", elapsed, f"exit {proc.returncode}")


def step_full_verify(strict: bool) -> StepResult:
    t0 = time.monotonic()
    npm_bin = shutil.which("npm")
    if not npm_bin:
        return StepResult("full-verify", "FAIL" if strict else "SKIP", time.monotonic() - t0, "npm not installed")
    proc = _run_cmd([npm_bin, "run", "verify"], timeout=600)
    elapsed = time.monotonic() - t0
    if proc.returncode == 0:
        return StepResult("full-verify", "PASS", elapsed, _last_nonempty_line(proc.stdout))
    print(_tail_output(proc, max_lines=50))
    return StepResult("full-verify", "FAIL", elapsed, f"exit {proc.returncode}")


def step_pack_web(strict: bool) -> StepResult:
    t0 = time.monotonic()
    npm_bin = shutil.which("npm")
    if not npm_bin:
        return StepResult("pack-web", "FAIL" if strict else "SKIP", time.monotonic() - t0, "npm not installed")
    proc = _run_cmd([npm_bin, "run", "pack:web"], timeout=300)
    elapsed = time.monotonic() - t0
    if proc.returncode != 0:
        print(_tail_output(proc))
        return StepResult("pack-web", "FAIL", elapsed, f"exit {proc.returncode}")

    tgz_files = sorted((REPO_ROOT / "dist" / "web").glob("dsh-web-audit-*.tgz"))
    if not tgz_files:
        return StepResult("pack-web", "FAIL", elapsed, "dist/web/dsh-web-audit-*.tgz 未产出")
    tgz_path = tgz_files[-1]
    tgz_mb = tgz_path.stat().st_size / (1024 * 1024)
    if tgz_mb >= 50.0:
        return StepResult("pack-web", "FAIL", elapsed, f"整包体积超 50MB 上限 ({tgz_mb:.2f} MB)")

    max_member_mb = 0.0
    max_member_name = ""
    with tarfile.open(tgz_path, "r:gz") as tf:
        for member in tf.getmembers():
            m_mb = member.size / (1024 * 1024)
            if m_mb > max_member_mb:
                max_member_mb = m_mb
                max_member_name = member.name
            if m_mb >= 20.0:
                return StepResult(
                    "pack-web",
                    "FAIL",
                    elapsed,
                    f"包内单文件超 20MB 上限: {member.name} ({m_mb:.2f} MB)",
                )
    return StepResult(
        "pack-web",
        "PASS",
        elapsed,
        f"{tgz_path.name} ({tgz_mb:.1f} MB < 50MB, max entry {max_member_name.split('/')[-1]} {max_member_mb:.1f} MB < 20MB)",
    )


ALL_FAST_STEPS = (
    ("py-lint", step_py_lint),
    ("js-check", step_js_check),
    ("ui-lint", step_ui_lint),
    ("repo-check", step_repo_check),
    ("service-pytest", step_service_pytest),
    ("full-verify", step_full_verify),
    ("pack-web", step_pack_web),
)


def main(argv: list[str] | None = None) -> int:
    _configure_stdio()
    parser = argparse.ArgumentParser(description="dsh-audit-plugin 统一门禁执行器")
    parser.add_argument("suite", choices=("fast",), help="门禁套件名称")
    parser.add_argument("--strict", action="store_true", help="严格模式（禁止 SKIP 且 R6 升级为硬错误）")
    parser.add_argument("--only", default="", help="仅执行逗号分隔的指定步骤")
    args = parser.parse_args(argv)

    selected_names = {s.strip() for s in args.only.split(",") if s.strip()}
    steps = [pair for pair in ALL_FAST_STEPS if not selected_names or pair[0] in selected_names]
    if not steps:
        print(f"[ERROR] 未匹配任何步骤: {args.only}", file=sys.stderr)
        return 2

    print(f"=== dsh-audit-plugin verify ({args.suite}{', strict' if args.strict else ''}) ===")
    results: list[StepResult] = []
    for name, fn in steps:
        res = fn(args.strict)
        results.append(res)
        print(f"[{res.status:<4}] {res.name:<16} ({res.elapsed:5.1f}s)  {res.detail}")

    passed = sum(1 for r in results if r.status == "PASS")
    skipped = sum(1 for r in results if r.status == "SKIP")
    failed = sum(1 for r in results if r.status == "FAIL")
    print("-" * 72)
    print(f"SUMMARY: {passed} passed, {skipped} skipped, {failed} FAILED")
    return 1 if failed > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
