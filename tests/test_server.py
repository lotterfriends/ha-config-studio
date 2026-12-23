import io
import os
import sys
import zipfile
from pathlib import Path

import pytest
from aiohttp import web

sys.path.insert(0, str(Path(__file__).parents[1] / "config_studio" / "app"))
import server  # noqa: E402

HEAD = {"X-Config-Studio": "1"}


@pytest.fixture
def config(tmp_path):
    root = tmp_path / "config"
    (root / ".storage").mkdir(parents=True)
    (root / "configuration.yaml").write_text("default_config:\n")
    (root / ".storage" / "core.config").write_text("{}")
    (tmp_path / "secret.txt").write_text("outside")
    return root


@pytest.fixture
async def client(aiohttp_client, config, tmp_path):
    share = tmp_path / "share"
    share.mkdir()
    app = server.make_app(
        {"config": (str(config), "C"), "share": (str(share), "S"), "ssl": ("/nope", "x")},
        exclude=["__pycache__"], only_ingress=False)
    return await aiohttp_client(app, headers=HEAD)


async def post(client, path, /, **data):
    response = await client.post("/api/" + path, json=data)
    return response.status, await response.json()


async def test_only_ingress(aiohttp_client, config):
    client = await aiohttp_client(server.make_app({"config": (str(config), "C")}))
    assert (await client.get("/api/info")).status == 403
    assert (await client.get("/health")).status == 200


async def test_write_needs_header(aiohttp_client, config):
    client = await aiohttp_client(
        server.make_app({"config": (str(config), "C")}, only_ingress=False))
    assert (await client.post("/api/delete", json={"path": "config/configuration.yaml"})).status == 403
    assert (config / "configuration.yaml").exists()


async def test_info_and_tree(client):
    info = await (await client.get("/api/info")).json()
    assert [r["id"] for r in info["roots"]] == ["config", "share"]
    names = [e["name"] for e in await (await client.get("/api/tree?path=config")).json()]
    assert names == [".storage", "configuration.yaml"]


@pytest.mark.parametrize("path", ["config/../secret.txt", "../secret.txt", "/etc/passwd", "", "config/link"])
async def test_escape(client, config, tmp_path, path):
    os.symlink(tmp_path / "secret.txt", config / "link")
    assert (await client.get("/api/file", params={"path": path})).status in (400, 403)
    assert (await client.get("/api/download", params={"path": path})).status in (400, 403)
    assert (await post(client, "file", path=path, content="x", force=True))[0] in (400, 403)
    assert (await client.post("/api/upload", params={"path": path, "overwrite": "1"}, data=b"x")).status in (400, 403)
    assert (tmp_path / "secret.txt").read_text() == "outside"


async def test_escape_through_linked_folder(client, config, tmp_path):
    os.symlink(tmp_path, config / "up")
    assert (await post(client, "delete", path="config/up/secret.txt"))[0] == 403
    assert (await post(client, "move", source="config/configuration.yaml", target="config/up/x"))[0] == 403
    # the link itself may go, its target must stay
    assert (await post(client, "delete", path="config/up"))[0] == 200
    assert (tmp_path / "secret.txt").exists()


async def test_save_and_conflict(client, config):
    path = "config/configuration.yaml"
    os.chmod(config / "configuration.yaml", 0o600)
    data = await (await client.get("/api/file", params={"path": path})).json()
    status, saved = await post(client, "file", path=path, content="a: ä\r\n", etag=data["etag"])
    assert status == 200
    assert (config / "configuration.yaml").read_bytes() == "a: ä\r\n".encode()
    assert (config / "configuration.yaml").stat().st_mode & 0o777 == 0o600
    assert (await post(client, "file", path=path, content="b", etag=data["etag"]))[0] == 409
    assert (await post(client, "file", path=path, content="b", etag=None))[1]["error"] == "exists"
    assert (await post(client, "file", path=path, content="b", etag=saved["etag"]))[0] == 200
    assert (await post(client, "file", path=path, content="c", etag="old", force=True))[0] == 200
    assert sorted(os.listdir(config)) == [".storage", "configuration.yaml"]


async def test_save_keeps_symlink(client, config):
    (config / "real.yaml").write_text("1")
    os.symlink(config / "real.yaml", config / "alias.yaml")
    assert (await post(client, "file", path="config/alias.yaml", content="2", force=True))[0] == 200
    assert (config / "alias.yaml").is_symlink()
    assert (config / "real.yaml").read_text() == "2"


async def test_binary(client, config):
    (config / "db").write_bytes(b"a\0b")
    (config / "latin").write_bytes("ä".encode("latin-1"))
    for name in ("db", "latin"):
        data = await (await client.get("/api/file", params={"path": f"config/{name}"})).json()
        assert data["kind"] == "binary"


async def test_manage(client, config):
    assert (await post(client, "mkdir", path="config/sub"))[0] == 200
    assert (await post(client, "mkdir", path="config/sub"))[0] == 409
    assert (await post(client, "copy", source="config/configuration.yaml", target="config/sub/a.yaml"))[0] == 200
    assert (await post(client, "move", source="config/sub/a.yaml", target="config/configuration.yaml"))[0] == 409
    assert (await post(client, "move", source="config/sub", target="config/sub/x"))[1]["error"] == "into_itself"
    assert (await post(client, "move", source="config/sub", target="share/sub"))[0] == 200
    assert (config.parent / "share/sub/a.yaml").exists()
    assert (await post(client, "delete", path="share/sub"))[0] == 200
    assert (await post(client, "delete", path="share"))[1]["error"] == "is_root"
    assert (await post(client, "delete", path="config/none"))[0] == 404
    assert (await post(client, "delete", path=3))[0] == 400


async def test_upload(client, config):
    url = "/api/upload"
    blob = os.urandom(3 << 20)
    assert (await client.post(url, params={"path": "config/www/a b/ü.bin"}, data=blob)).status == 200
    assert (config / "www/a b/ü.bin").read_bytes() == blob
    assert (await client.post(url, params={"path": "config/www/a b/ü.bin"}, data=b"n")).status == 409
    assert (await client.post(url, params={"path": "config/www/a b/ü.bin", "overwrite": "1"}, data=b"n")).status == 200
    assert (config / "www/a b/ü.bin").read_bytes() == b"n"
    assert (await client.post(url, params={"path": "config/www"}, data=b"n")).status == 400


async def test_download(client, config):
    (config / "x.html").write_text("<script>alert(1)</script>")
    response = await client.get("/api/download", params={"path": "config/x.html", "inline": "1"})
    assert response.headers["Content-Type"] == "application/octet-stream"
    assert response.headers["Content-Disposition"].startswith("attachment")
    (config / "x.svg").write_text("<svg/>")
    response = await client.get("/api/download", params={"path": "config/x.svg", "inline": "1"})
    assert "sandbox" in response.headers["Content-Security-Policy"]
    data = await (await client.get("/api/download", params={"path": "config"})).read()
    assert "config/configuration.yaml" in zipfile.ZipFile(io.BytesIO(data)).namelist()


async def test_search_and_files(client, config):
    (config / "a.yaml").write_text("Licht: 1\nlicht: 2\n")
    data = await (await client.get("/api/search", params={"q": "licht"})).json()
    assert data["hits"] == 2
    data = await (await client.get("/api/search", params={"q": "licht", "case": "1"})).json()
    assert data["results"][0]["matches"][0]["line"] == 2
    data = await (await client.get("/api/search", params={"q": "licht", "include": "*.json"})).json()
    assert data["hits"] == 0
    assert await (await client.get("/api/files")).json() == ["config/a.yaml", "config/configuration.yaml"]


async def test_home_assistant(aiohttp_client, aiohttp_server, config):
    calls = []

    async def core(request):
        assert request.headers["Authorization"] == "Bearer t"
        calls.append(request.path)
        if request.path == "/states":
            return web.json_response([{"entity_id": "light.a", "state": "on", "attributes": {"friendly_name": "A"}}])
        if request.path == "/services":
            return web.json_response([{"domain": "light", "services": {"turn_on": {}}}])
        if request.path.endswith("restart"):
            return web.Response(status=500)
        return web.json_response({"result": "valid", "errors": None})

    ha = web.Application()
    ha.router.add_route("*", "/{x:.*}", core)
    upstream = await aiohttp_server(ha)
    client = await aiohttp_client(server.make_app(
        {"config": (str(config), "C")}, only_ingress=False, token="t",
        ha_url=str(upstream.make_url("")).rstrip("/")), headers=HEAD)
    data = await (await client.get("/api/ha/catalog")).json()
    assert data["entities"][0]["id"] == "light.a" and data["actions"] == ["light.turn_on"]
    assert (await post(client, "ha/check"))[1]["result"] == "valid"
    assert (await post(client, "ha/reload"))[0] == 200
    assert (await post(client, "ha/restart"))[0] == 502
