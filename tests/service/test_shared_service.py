from __future__ import annotations

import io
from pathlib import Path
import sys
import zipfile

from fastapi.testclient import TestClient
import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from service.app import create_app  # noqa: E402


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
    assert "立即重启工作台启用" in r_root.text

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

        async def __aenter__(self) -> FakeAsyncClient:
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
