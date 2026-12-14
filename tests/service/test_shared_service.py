from __future__ import annotations

import io
import re
import sys
import zipfile
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from service.app import create_app


def _make_fake_xlsx(label: str = "审计事项") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("xl/workbook.xml", f"<workbook>{label}</workbook>")
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path: Path) -> TestClient:
    app = create_app(data_dir=tmp_path / "data", seed_dir=ROOT / "assets" / "reference")
    return TestClient(app)


def test_healthz_and_unauthenticated_guard(client: TestClient) -> None:
    r_root = client.get("/")
    assert r_root.status_code == 200
    assert "text/html" in r_root.headers["content-type"]
    assert "项目全过程智能审计已开通授权" in r_root.text
    assert "立即重启工作台启用" in r_root.text
    assert "审计智能体" not in r_root.text
    assert "宿主核查工具集" not in r_root.text
    assert "工作台实例" not in r_root.text
    assert "var(--q-bg" in r_root.text
    assert "var(--q-brand" in r_root.text
    assert not re.search(r"#[0-9a-fA-F]{3,8}\b", r_root.text)
    assert "rgba(" not in r_root.text and "rgb(" not in r_root.text

    r = client.get("/healthz")
    assert r.status_code == 200
    assert r.json()["ok"] is True

    r_unauth = client.get("/api/shared/bootstrap")
    assert r_unauth.status_code == 401


def test_role_hierarchy_and_non_browser_write_guard(client: TestClient) -> None:
    # 普通员工只读可看预置种子参考库，不可修改
    r_boot = client.get(
        "/api/shared/bootstrap",
        headers={"X-DSH-User": "auditor1", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "0"},
    )
    assert r_boot.status_code == 200
    data = r_boot.json()
    assert data["user"]["canManage"] is False
    assert data["references"]["policy"]["count"] > 0
    assert data["references"]["classification"]["count"] > 0
    digest = data["references"]["digest"]

    # 普通员工尝试任命管理员或改参考库 -> 403
    assert (
        client.put(
            "/api/shared/admins",
            headers={"X-DSH-User": "auditor1", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "0"},
            json={"usernames": ["curator1"]},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/shared/references/upsert",
            headers={"X-DSH-User": "auditor1", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "0"},
            json={
                "kind": "policy",
                "digest": digest,
                "entry": {
                    "documentNumber": "国网审〔2026〕1号",
                    "name": "测试制度",
                    "article": "第一条",
                    "text": "测试条文",
                },
            },
        ).status_code
        == 403
    )

    # 平台管理员非浏览器来源（instance）写操作 -> 403（红线 04）
    assert (
        client.put(
            "/api/shared/admins",
            headers={"X-DSH-User": "plat_adm", "X-DSH-Source": "instance", "X-DSH-Is-Admin": "1"},
            json={"usernames": ["curator1"]},
        ).status_code
        == 403
    )

    # 平台管理员在真实浏览器会话下任命 curator1 为审计管理员
    r_set = client.put(
        "/api/shared/admins",
        headers={"X-DSH-User": "plat_adm", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "1"},
        json={"usernames": ["curator1"]},
    )
    assert r_set.status_code == 200
    assert r_set.json()["admins"] == ["curator1"]

    # curator1 获得公共素材维护权限，但不能越权修改审计管理员名单
    r_cur_boot = client.get(
        "/api/shared/bootstrap",
        headers={"X-DSH-User": "curator1", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "0"},
    )
    assert r_cur_boot.json()["user"]["isAuditAdmin"] is True
    assert r_cur_boot.json()["user"]["canManage"] is True

    assert (
        client.put(
            "/api/shared/admins",
            headers={"X-DSH-User": "curator1", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "0"},
            json={"usernames": ["curator1", "other"]},
        ).status_code
        == 403
    )


def test_shared_references_optimistic_lock_and_checklists_lifecycle(client: TestClient) -> None:
    adm_headers = {"X-DSH-User": "plat_adm", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "1"}
    client.put("/api/shared/admins", headers=adm_headers, json={"usernames": ["curator1"]})
    cur_headers = {"X-DSH-User": "curator1", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "0"}
    inst_headers = {"X-DSH-User": "auditor1", "X-DSH-Source": "instance", "X-DSH-Is-Admin": "0"}

    bundle0 = client.get("/api/shared/references/bundle", headers=inst_headers).json()
    digest0 = bundle0["digest"]

    # 审计管理员新增一条政策依据
    up = client.post(
        "/api/shared/references/upsert",
        headers=cur_headers,
        json={
            "kind": "policy",
            "digest": digest0,
            "entry": {
                "documentNumber": "国网审〔2026〕88号",
                "name": "工程结算核查细则",
                "article": "第五条",
                "text": "竣工结算须核对工程量签证单原件。",
            },
        },
    )
    assert up.status_code == 200
    new_digest = up.json()["status"]["digest"]
    entry_id = up.json()["entry"]["id"]
    assert new_digest != digest0

    # 使用过期 digest 保存触发 409 乐观锁保护
    conflict = client.post(
        "/api/shared/references/remove",
        headers=cur_headers,
        json={"kind": "policy", "id": entry_id, "digest": digest0},
    )
    assert conflict.status_code == 409

    # 检索刚新增的政策
    found = client.get(
        "/api/shared/references",
        params={"kind": "policy", "q": "工程结算核查细则"},
        headers=inst_headers,
    ).json()
    assert found["total"] == 1
    assert found["results"][0]["id"] == entry_id

    # 审计管理员上传公共标准事项库 Excel，普通审计员实例只读拉取字节
    xlsx_bytes = _make_fake_xlsx("招投标合规事项")
    r_chk = client.post(
        "/api/shared/checklists",
        params={"fileName": "招投标合规标准事项库.xlsx", "name": "招投标合规事项库", "description": "适用于物资与服务招标核查"},
        headers=cur_headers,
        content=xlsx_bytes,
    )
    assert r_chk.status_code == 200
    chk_id = r_chk.json()["checklist"]["id"]

    r_dl = client.get(f"/api/shared/checklists/{chk_id}/bytes", headers=inst_headers)
    assert r_dl.status_code == 200
    assert r_dl.content == xlsx_bytes
    assert r_dl.headers["x-checklist-digest"] == r_chk.json()["checklist"]["digest"]

    # 同名事项库默认拒绝静默覆盖（409），显式传 overwrite=true 后原地更新同一 ID
    xlsx_bytes_v2 = _make_fake_xlsx("招投标合规事项V2")
    r_dup = client.post(
        "/api/shared/checklists",
        params={"fileName": "招投标合规标准事项库.xlsx", "name": "招投标合规事项库"},
        headers=cur_headers,
        content=xlsx_bytes_v2,
    )
    assert r_dup.status_code == 409

    r_over = client.post(
        "/api/shared/checklists",
        params={"fileName": "招投标合规标准事项库.xlsx", "name": "招投标合规事项库", "overwrite": "true"},
        headers=cur_headers,
        content=xlsx_bytes_v2,
    )
    assert r_over.status_code == 200
    assert r_over.json()["checklist"]["id"] == chk_id
    assert client.get(f"/api/shared/checklists/{chk_id}/bytes", headers=inst_headers).content == xlsx_bytes_v2

    # 中文长短语分词二元回退检索
    fuzzy = client.get(
        "/api/shared/references",
        params={"kind": "policy", "q": "工程结算核查制度细则"},
        headers=inst_headers,
    ).json()
    assert fuzzy["total"] >= 1

    # 删除公共事项库
    r_del = client.delete(f"/api/shared/checklists/{chk_id}", headers=cur_headers)
    assert r_del.status_code == 200
    assert r_del.json()["checklists"] == []


def test_idp_directory_mapping_and_beijing_real_name_audit_log(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    class FakeResponse:
        status_code = 200

        @staticmethod
        def json() -> dict:
            return {
                "users": [
                    {"username": "plat_adm", "real_name": "王管理", "dept_path": "数字化部/平台运维室"},
                    {"username": "curator1", "real_name": "张审管", "dept_path": "审计部/综合管理室"},
                ]
            }

    class FakeAsyncClient:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def get(self, url: str, headers: dict | None = None) -> FakeResponse:
            assert url.endswith("/api/idp/directory")
            assert headers == {"Authorization": "token test-svc-token"}
            return FakeResponse()

    monkeypatch.setenv("DSH_SERVICE_TOKEN", "test-svc-token")
    monkeypatch.setattr("service.app.httpx.AsyncClient", FakeAsyncClient)
    app = create_app(data_dir=tmp_path / "data", seed_dir=ROOT / "assets" / "reference")
    local_client = TestClient(app)
    adm_headers = {"X-DSH-User": "plat_adm", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "1"}

    r_dir = local_client.get("/api/shared/admins", headers=adm_headers)
    assert r_dir.status_code == 200
    directory = r_dir.json()["directory"]
    assert directory == [
        {"username": "plat_adm", "realName": "王管理", "deptPath": "数字化部/平台运维室"},
        {"username": "curator1", "realName": "张审管", "deptPath": "审计部/综合管理室"},
    ]

    r_put = local_client.put("/api/shared/admins", headers=adm_headers, json={"usernames": ["curator1"]})
    assert r_put.status_code == 200
    captured = capsys.readouterr().out
    assert "+08:00" in captured
    assert "操作人=plat_adm" in captured
    assert "姓名=王管理" in captured
    assert "动作=更新审计管理员名单" in captured


def test_idp_directory_fail_loud_503_on_missing_token_or_upstream_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    adm_headers = {"X-DSH-User": "plat_adm", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "1"}

    # 1. Missing DSH_SERVICE_TOKEN -> 503 with explicit Chinese detail (never silent empty list)
    monkeypatch.delenv("DSH_SERVICE_TOKEN", raising=False)
    c1 = TestClient(create_app(data_dir=tmp_path / "d1", seed_dir=ROOT / "assets" / "reference"))
    r_missing = c1.get("/api/shared/admins", headers=adm_headers)
    assert r_missing.status_code == 503
    assert "DSH_SERVICE_TOKEN" in r_missing.json()["error"]["message"]

    # 2. Upstream returns HTTP 500 -> 503 Fail-Loud
    class ErrStatusClient:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def get(self, url: str, headers: dict | None = None):
            return type("Resp", (), {"status_code": 500})()

    monkeypatch.setenv("DSH_SERVICE_TOKEN", "tok-err")
    monkeypatch.setattr("service.app.httpx.AsyncClient", ErrStatusClient)
    c2 = TestClient(create_app(data_dir=tmp_path / "d2", seed_dir=ROOT / "assets" / "reference"))
    r_500 = c2.get("/api/shared/admins", headers=adm_headers)
    assert r_500.status_code == 503
    assert "HTTP 500" in r_500.json()["error"]["message"]

    # 3. Upstream raises httpx.ConnectError -> 503 Fail-Loud
    class ConnFailClient(ErrStatusClient):
        async def get(self, url: str, headers: dict | None = None):
            raise httpx.ConnectError("connection refused")

    monkeypatch.setattr("service.app.httpx.AsyncClient", ConnFailClient)
    c3 = TestClient(create_app(data_dir=tmp_path / "d3", seed_dir=ROOT / "assets" / "reference"))
    r_conn = c3.get("/api/shared/admins", headers=adm_headers)
    assert r_conn.status_code == 503
    assert "无法连接平台人员名录服务" in r_conn.json()["error"]["message"]


def test_checklist_upload_streaming_limit_and_env_urls(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DSH_AUDIT_MAX_CHECKLIST_BYTES", "2048")
    monkeypatch.setenv("DSH_INSTANCE_RESTART_URL", "/custom/restart")
    monkeypatch.setenv("DSH_HUB_HOME_URL", "/custom/home")
    app = create_app(data_dir=tmp_path / "d_lim", seed_dir=ROOT / "assets" / "reference")
    local_client = TestClient(app)

    r_root = local_client.get("/")
    assert r_root.status_code == 200
    assert '"/custom/restart"' in r_root.text
    assert '"/custom/home"' in r_root.text

    adm_headers = {"X-DSH-User": "plat_adm", "X-DSH-Source": "browser", "X-DSH-Is-Admin": "1"}

    # Oversized upload rejected with 413 via Content-Length upfront guard
    r_big_cl = local_client.post(
        "/api/shared/checklists",
        params={"fileName": "oversized.xlsx"},
        headers=adm_headers,
        content=b"PK\x03\x04" + b"0" * 3000,
    )
    assert r_big_cl.status_code == 413
    assert "上限" in r_big_cl.json()["error"]["message"]

    # Chunked streaming upload without Content-Length rejected with 413 mid-stream
    chunks_sent = 0

    def gen_chunks():
        nonlocal chunks_sent
        for _ in range(10):
            chunks_sent += 1
            yield b"PK\x03\x04" + b"x" * 1020

    r_big_stream = local_client.post(
        "/api/shared/checklists",
        params={"fileName": "streamed.xlsx"},
        headers=adm_headers,
        content=gen_chunks(),
    )
    assert r_big_stream.status_code == 413
    assert "上限" in r_big_stream.json()["error"]["message"]


def test_gzip_compression_and_pooled_http_lifespan(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DSH_AUDIT_HTTP_MAX_CONNECTIONS", "32")
    monkeypatch.setenv("DSH_AUDIT_HTTP_MAX_KEEPALIVE", "12")
    app = create_app(data_dir=tmp_path / "d_gzip", seed_dir=ROOT / "assets" / "reference")
    inst_headers = {
        "X-DSH-User": "auditor1",
        "X-DSH-Source": "instance",
        "X-DSH-Is-Admin": "0",
        "Accept-Encoding": "gzip",
    }
    adm_headers = {
        "X-DSH-User": "plat_adm",
        "X-DSH-Source": "browser",
        "X-DSH-Is-Admin": "1",
    }
    with TestClient(app) as local_client:
        resp = local_client.get("/api/shared/references/bundle", headers=inst_headers)
        assert resp.status_code == 200
        assert resp.headers.get("content-encoding") == "gzip"
        body = resp.json()
        assert body["status"]["classification"]["count"] > 0

        # _SafeGZipMiddleware must skip gzip on already-compressed .xlsx downloads (>1KB)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as zf:
            zf.writestr("[Content_Types].xml", "<Types/>")
            zf.writestr("xl/workbook.xml", "<workbook>" + ("X" * 3000) + "</workbook>")
        big_xlsx = buf.getvalue()
        assert len(big_xlsx) > 2000
        up = local_client.post(
            "/api/shared/checklists",
            params={"fileName": "大数据量标准事项库.xlsx", "name": "大数据量事项库"},
            headers=adm_headers,
            content=big_xlsx,
        )
        assert up.status_code == 200
        chk_id = up.json()["checklist"]["id"]
        dl = local_client.get(f"/api/shared/checklists/{chk_id}/bytes", headers=inst_headers)
        assert dl.status_code == 200
        assert "content-encoding" not in dl.headers
        assert dl.content == big_xlsx


def test_references_csv_mtime_cache_and_precomputed_search(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import service.app as svc_mod

    parse_calls = {"classifications": 0}
    orig_parse = svc_mod.parse_classifications

    def counting_parse(raw: str) -> list[dict]:
        parse_calls["classifications"] += 1
        return orig_parse(raw)

    monkeypatch.setattr(svc_mod, "parse_classifications", counting_parse)
    store = svc_mod.SharedAuditStore(tmp_path / "d_cache", ROOT / "assets" / "reference")

    snap1 = store.load_references()
    snap2 = store.load_references()
    assert snap1 is snap2
    assert parse_calls["classifications"] == 1
    assert len(snap1["classificationSearch"]) == len(snap1["classifications"])

    # Repeated search keystrokes reuse cached snapshot & precomputed lowercase text without re-parsing CSV
    res1 = store.search_references("classification", "合同")
    res2 = store.search_references("classification", "招标")
    assert res1["total"] >= 0 and res2["total"] >= 0
    assert parse_calls["classifications"] == 1

    # Mutating references invalidates cache and reloads cleanly
    updated = store.upsert_reference(
        "policy",
        {
            "documentNumber": "国网审〔2026〕99号",
            "name": "缓存失效校验制度",
            "article": "第一条",
            "text": "写入后缓存应立即刷新。",
        },
        snap1["digest"],
    )
    assert updated["status"]["digest"] != snap1["digest"]
    found = store.search_references("policy", "缓存失效校验制度")
    assert found["total"] == 1
    assert parse_calls["classifications"] == 2


def test_json_decode_error_returns_400_and_oversized_json_returns_413(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DSH_AUDIT_MAX_JSON_BYTES", "2048")
    app = create_app(data_dir=tmp_path / "d_json_guard", seed_dir=ROOT / "assets" / "reference")
    local_client = TestClient(app)
    adm_headers = {
        "X-DSH-User": "plat_adm",
        "X-DSH-Source": "browser",
        "X-DSH-Is-Admin": "1",
        "Content-Type": "application/json",
    }

    endpoints = [
        ("PUT", "/api/shared/admins"),
        ("POST", "/api/shared/references/import"),
        ("POST", "/api/shared/references/upsert"),
        ("POST", "/api/shared/references/remove"),
    ]
    for method, url in endpoints:
        r_bad = local_client.request(method, url, headers=adm_headers, content=b"{invalid-json")
        assert r_bad.status_code == 400, f"{method} {url} malformed JSON must return 400, got {r_bad.status_code}"
        assert "JSON" in r_bad.json()["error"]["message"]

        r_arr = local_client.request(method, url, headers=adm_headers, content=b"[1,2,3]")
        assert r_arr.status_code == 400

        r_big = local_client.request(
            method,
            url,
            headers=adm_headers,
            content=b'{"pad":"' + b"a" * 3000 + b'"}',
        )
        assert r_big.status_code == 413, f"{method} {url} oversized JSON must return 413, got {r_big.status_code}"
        assert "上限" in r_big.json()["error"]["message"]


