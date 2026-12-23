"""Config Studio: file API and static web UI for Home Assistant ingress."""

from __future__ import annotations

import asyncio
import errno
import fnmatch
import json
import logging
import mimetypes
import os
import shutil
import stat
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import quote

from aiohttp import ClientError, ClientSession, ClientTimeout, web

LOG = logging.getLogger("config_studio")

INGRESS_PROXY = "172.30.32.2"
MAX_TEXT_SIZE = 10 * 1024 * 1024
MAX_SEARCH_FILE = 2 * 1024 * 1024
MAX_SEARCH_HITS = 2000
MAX_LISTED_FILES = 20000
TMP_PREFIX = ".config-studio-"

# Folders that are skipped by "search" and "quick open" only. They stay
# visible and editable in the explorer.
SEARCH_SKIP = {".storage", ".cloud", ".git", "deps", "node_modules", "tts", "__pycache__"}

# Only these types are ever shown inline. Everything else is sent as a download,
# because the UI shares its origin with Home Assistant itself.
INLINE_TYPES = {
    "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp",
    "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon", "image/avif",
}

ROOTS = {
    "config": ("/homeassistant", "Home Assistant"),
    "addon_configs": ("/addon_configs", "App-Konfigurationen"),
    "share": ("/share", "share"),
    "ssl": ("/ssl", "ssl"),
    "media": ("/media", "media"),
    "backup": ("/backup", "backup"),
}


class ApiError(Exception):
    def __init__(self, status: int, code: str, **extra):
        super().__init__(code)
        self.status = status
        self.body = {"error": code, **extra}


class Files:
    """All file access. Paths are virtual: "<root id>/<relative path>"."""

    def __init__(self, roots: dict[str, tuple[str, str]], exclude: list[str]):
        self.roots = {
            key: (Path(os.path.realpath(path)), label)
            for key, (path, label) in roots.items()
            if os.path.isdir(path)
        }
        self.exclude = exclude

    # -- paths ------------------------------------------------------------

    def _inside(self, real: str) -> bool:
        return any(
            real == str(base) or real.startswith(str(base) + os.sep)
            for base, _ in self.roots.values()
        )

    def resolve(self, virtual: str, *, follow: bool = True) -> Path:
        """Map a virtual path to a real one that is inside one of the roots.

        With follow=False only the parent is resolved, so that renaming or
        deleting a symlink acts on the link and not on its target.
        """
        if not isinstance(virtual, str) or "\0" in virtual:
            raise ApiError(400, "bad_path")
        parts = [part for part in virtual.split("/") if part]
        if not parts or parts[0] not in self.roots or any(p in (".", "..") for p in parts):
            raise ApiError(400, "bad_path")
        base = self.roots[parts[0]][0]
        raw = base.joinpath(*parts[1:])
        if follow or len(parts) == 1:
            real = os.path.realpath(raw)
        else:
            real = os.path.join(os.path.realpath(raw.parent), raw.name)
        if not self._inside(real):
            raise ApiError(403, "outside")
        return Path(real)

    def is_root(self, path: Path) -> bool:
        return any(path == base for base, _ in self.roots.values())

    def hidden(self, name: str) -> bool:
        return name.startswith(TMP_PREFIX) or any(
            fnmatch.fnmatch(name, pattern) for pattern in self.exclude
        )

    # -- reading ----------------------------------------------------------

    def tree(self, virtual: str) -> list[dict]:
        path = self.resolve(virtual)
        entries = []
        with os.scandir(path) as scan:
            for item in scan:
                if self.hidden(item.name):
                    continue
                try:
                    is_dir = item.is_dir()
                    info = item.stat()
                    size, mtime = info.st_size, int(info.st_mtime)
                except OSError:  # dangling symlink
                    is_dir, size, mtime = False, 0, 0
                entries.append({
                    "name": item.name, "dir": is_dir, "size": size,
                    "mtime": mtime, "link": item.is_symlink(),
                })
        entries.sort(key=lambda e: (not e["dir"], e["name"].casefold(), e["name"]))
        return entries

    @staticmethod
    def etag(path: Path) -> str | None:
        try:
            info = path.stat()
        except FileNotFoundError:
            return None
        return f"{info.st_mtime_ns:x}-{info.st_size:x}-{info.st_ino:x}"

    def read(self, virtual: str) -> dict:
        path = self.resolve(virtual)
        info = path.stat()
        if not stat.S_ISREG(info.st_mode):
            raise ApiError(400, "not_a_file")
        meta = {"etag": self.etag(path), "size": info.st_size,
                "mime": mimetypes.guess_type(path.name)[0] or ""}
        if info.st_size > MAX_TEXT_SIZE:
            return {**meta, "kind": "large"}
        data = path.read_bytes()
        if b"\0" in data:
            return {**meta, "kind": "binary"}
        try:
            return {**meta, "kind": "text", "content": data.decode("utf-8")}
        except UnicodeDecodeError:
            return {**meta, "kind": "binary"}

    def etags(self, paths: list[str]) -> dict[str, str | None]:
        result = {}
        for virtual in paths:
            try:
                result[virtual] = self.etag(self.resolve(virtual))
            except (ApiError, OSError):
                result[virtual] = None
        return result

    def _walk(self, virtual: str):
        base = self.resolve(virtual)
        root_id = virtual.strip("/")
        for folder, dirs, names in os.walk(base):
            dirs[:] = sorted(
                d for d in dirs if d not in SEARCH_SKIP and not self.hidden(d)
            )
            rel = os.path.relpath(folder, base)
            prefix = root_id if rel == "." else f"{root_id}/{rel}"
            for name in sorted(names):
                if not self.hidden(name):
                    yield f"{prefix}/{name}", os.path.join(folder, name)

    def list_files(self) -> list[str]:
        found = []
        for root in ("config", "addon_configs"):
            if root not in self.roots:
                continue
            for virtual, _ in self._walk(root):
                found.append(virtual)
                if len(found) >= MAX_LISTED_FILES:
                    return found
        return found

    def search(self, query: str, virtual: str, case: bool, include: str) -> dict:
        needle = query if case else query.lower()
        patterns = [p.strip() for p in include.split(",") if p.strip()]
        results, hits = [], 0
        for name, real in self._walk(virtual):
            if patterns and not any(
                fnmatch.fnmatch(name.rsplit("/", 1)[-1], p) or fnmatch.fnmatch(name, p)
                for p in patterns
            ):
                continue
            try:
                info = os.stat(real)
                if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SEARCH_FILE:
                    continue
                if not self._inside(os.path.realpath(real)):
                    continue
                data = Path(real).read_bytes()
            except OSError:
                continue
            if b"\0" in data:
                continue
            matches = []
            for number, line in enumerate(data.decode("utf-8", "replace").splitlines(), 1):
                column = (line if case else line.lower()).find(needle)
                if column < 0:
                    continue
                start = max(0, column - 40)
                matches.append({
                    "line": number, "column": column + 1,
                    "text": line[start:start + 240], "offset": column - start,
                })
                hits += 1
                if hits >= MAX_SEARCH_HITS:
                    break
            if matches:
                results.append({"path": name, "matches": matches})
            if hits >= MAX_SEARCH_HITS:
                return {"results": results, "hits": hits, "limited": True}
        return {"results": results, "hits": hits, "limited": False}

    # -- writing ----------------------------------------------------------

    @staticmethod
    def temp_beside(path: Path):
        return tempfile.NamedTemporaryFile(dir=path.parent, prefix=TMP_PREFIX, delete=False)

    @staticmethod
    def commit(temp: str, path: Path) -> None:
        """Atomically put temp in place of path, keeping mode and owner."""
        try:
            old = path.stat()
            os.chmod(temp, stat.S_IMODE(old.st_mode))
            try:
                os.chown(temp, old.st_uid, old.st_gid)
            except PermissionError:
                pass
        except FileNotFoundError:
            os.chmod(temp, 0o644)
        os.replace(temp, path)

    def write(self, virtual: str, content: str, etag: str | None, force: bool) -> str:
        path = self.resolve(virtual)
        if path.is_dir():
            raise ApiError(400, "not_a_file")
        current = self.etag(path)
        if not force and current != etag:
            raise ApiError(409, "exists" if etag is None else "changed", etag=current)
        temp = self.temp_beside(path)
        try:
            with temp:
                temp.write(content.encode("utf-8"))
                temp.flush()
                os.fsync(temp.fileno())
            self.commit(temp.name, path)
        except BaseException:
            Path(temp.name).unlink(missing_ok=True)
            raise
        return self.etag(path)

    def mkdir(self, virtual: str) -> None:
        self.resolve(virtual, follow=False).mkdir()

    def _pair(self, source: str, target: str) -> tuple[Path, Path]:
        src = self.resolve(source, follow=False)
        dst = self.resolve(target, follow=False)
        if self.is_root(src) or self.is_root(dst):
            raise ApiError(400, "is_root")
        if not os.path.lexists(src):
            raise FileNotFoundError
        if str(dst).startswith(str(src) + os.sep):
            raise ApiError(400, "into_itself")
        if os.path.lexists(dst):
            # Allow changing only upper/lower case on case-insensitive disks.
            same = src != dst and src.parent == dst.parent \
                and src.name.casefold() == dst.name.casefold() \
                and os.path.samefile(src, dst)
            if not same:
                raise ApiError(409, "exists")
        return src, dst

    def move(self, source: str, target: str) -> None:
        src, dst = self._pair(source, target)
        shutil.move(str(src), str(dst))

    def copy(self, source: str, target: str) -> None:
        src, dst = self._pair(source, target)
        if src.is_dir() and not src.is_symlink():
            shutil.copytree(src, dst, symlinks=True)
        else:
            shutil.copy2(src, dst, follow_symlinks=False)

    def delete(self, virtual: str) -> None:
        path = self.resolve(virtual, follow=False)
        if self.is_root(path):
            raise ApiError(400, "is_root")
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
        else:
            path.unlink()

    def zip_folder(self, path: Path) -> str:
        handle, name = tempfile.mkstemp(suffix=".zip")
        os.close(handle)
        try:
            with zipfile.ZipFile(name, "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as archive:
                for folder, _, names in os.walk(path):
                    for item in names:
                        full = Path(folder, item)
                        if full.is_file() and self._inside(os.path.realpath(full)):
                            archive.write(full, full.relative_to(path.parent))
        except BaseException:
            os.unlink(name)
            raise
        return name


FILES = web.AppKey("files", Files)
HTTP = web.AppKey("http", ClientSession)
SETTINGS = web.AppKey("settings", dict)

routes = web.RouteTableDef()


async def call(func, *args, **kwargs):
    return await asyncio.to_thread(func, *args, **kwargs)


@web.middleware
async def guard(request: web.Request, handler):
    settings = request.app[SETTINGS]
    if request.path != "/health" and settings["only_ingress"] and request.remote != INGRESS_PROXY:
        raise web.HTTPForbidden(text="Only reachable through Home Assistant ingress")
    # A foreign page cannot add this header without a CORS preflight.
    if request.method not in ("GET", "HEAD") and "X-Config-Studio" not in request.headers:
        raise web.HTTPForbidden(text="Missing header")
    try:
        response = await handler(request)
    except ApiError as err:
        response = web.json_response(err.body, status=err.status)
    except FileNotFoundError:
        response = web.json_response({"error": "not_found"}, status=404)
    except FileExistsError:
        response = web.json_response({"error": "exists"}, status=409)
    except (NotADirectoryError, IsADirectoryError):
        response = web.json_response({"error": "bad_path"}, status=400)
    except OSError as err:
        LOG.warning("%s %s: %s", request.method, request.path, err)
        code = {errno.EROFS: "read_only", errno.EACCES: "read_only", errno.EPERM: "read_only",
                errno.ENOSPC: "disk_full"}.get(err.errno, "io")
        response = web.json_response(
            {"error": code, "message": err.strerror or str(err)}, status=500)
    if not response.prepared:
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        if request.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
    return response


async def body(request: web.Request, **types) -> list:
    try:
        data = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise ApiError(400, "bad_request") from None
    if not isinstance(data, dict) or any(
        not isinstance(data.get(key), kind) for key, kind in types.items()
    ):
        raise ApiError(400, "bad_request")
    return [data.get(key) for key in types]


@routes.get("/health")
async def health(_):
    return web.Response(text="ok")


@routes.get("/api/info")
async def info(request):
    files = request.app[FILES]
    return web.json_response({
        "version": request.app[SETTINGS]["version"],
        "ha": bool(request.app[SETTINGS]["token"]),
        "roots": [{"id": key, "label": label} for key, (_, label) in files.roots.items()],
    })


@routes.get("/api/tree")
async def tree(request):
    return web.json_response(await call(request.app[FILES].tree, request.query.get("path", "")))


@routes.get("/api/files")
async def all_files(request):
    return web.json_response(await call(request.app[FILES].list_files))


@routes.get("/api/file")
async def read_file(request):
    return web.json_response(await call(request.app[FILES].read, request.query.get("path", "")))


@routes.post("/api/file")
async def write_file(request):
    path, content, etag, force = await body(
        request, path=str, content=str, etag=(str, type(None)), force=(bool, type(None)))
    new = await call(request.app[FILES].write, path, content, etag, bool(force))
    LOG.info("Saved %s", path)
    return web.json_response({"etag": new})


@routes.post("/api/stat")
async def stat_files(request):
    (paths,) = await body(request, paths=list)
    return web.json_response(await call(request.app[FILES].etags, paths))


@routes.post("/api/mkdir")
async def mkdir(request):
    (path,) = await body(request, path=str)
    await call(request.app[FILES].mkdir, path)
    return web.json_response({})


@routes.post("/api/move")
async def move(request):
    source, target = await body(request, source=str, target=str)
    await call(request.app[FILES].move, source, target)
    LOG.info("Moved %s to %s", source, target)
    return web.json_response({})


@routes.post("/api/copy")
async def copy(request):
    source, target = await body(request, source=str, target=str)
    await call(request.app[FILES].copy, source, target)
    return web.json_response({})


@routes.post("/api/delete")
async def delete(request):
    (path,) = await body(request, path=str)
    await call(request.app[FILES].delete, path)
    LOG.info("Deleted %s", path)
    return web.json_response({})


# Supervisor streams request bodies for POST only, so uploads must be POST.
@routes.post("/api/upload")
async def upload(request):
    """Raw body to file. Missing parent folders are created (folder drops)."""
    files = request.app[FILES]
    virtual = request.query.get("path", "")
    path = files.resolve(virtual)
    if files.is_root(path) or path.is_dir():
        raise ApiError(400, "not_a_file")
    if path.exists() and request.query.get("overwrite") != "1":
        raise ApiError(409, "exists")
    await call(path.parent.mkdir, parents=True, exist_ok=True)
    temp = files.temp_beside(path)
    try:
        with temp:
            async for chunk in request.content.iter_chunked(1 << 20):
                await call(temp.write, chunk)
        await call(files.commit, temp.name, path)
    except BaseException:
        Path(temp.name).unlink(missing_ok=True)
        raise
    LOG.info("Uploaded %s", virtual)
    return web.json_response({"etag": files.etag(path)})


@routes.get("/api/download")
async def download(request):
    files = request.app[FILES]
    path = files.resolve(request.query.get("path", ""))
    if path.is_dir():
        name = await call(files.zip_folder, path)
        try:
            response = web.StreamResponse(headers={
                "Content-Type": "application/zip",
                "Content-Disposition": disposition("attachment", path.name + ".zip"),
            })
            response.content_length = os.path.getsize(name)
            await response.prepare(request)
            with open(name, "rb") as handle:
                while chunk := await call(handle.read, 1 << 20):
                    await response.write(chunk)
            await response.write_eof()
            return response
        finally:
            os.unlink(name)
    if not path.is_file():
        raise FileNotFoundError
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    inline = request.query.get("inline") == "1" and mime in INLINE_TYPES
    return web.FileResponse(path, headers={
        "Content-Type": mime if inline else "application/octet-stream",
        "Content-Disposition": disposition("inline" if inline else "attachment", path.name),
        "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        "Cache-Control": "no-store",
    })


def disposition(kind: str, name: str) -> str:
    return f"{kind}; filename*=UTF-8''{quote(name, safe='')}"


@routes.get("/api/search")
async def search(request):
    query = request.query.get("q", "")
    if not query:
        raise ApiError(400, "bad_request")
    return web.json_response(await call(
        request.app[FILES].search, query, request.query.get("root", "config"),
        request.query.get("case") == "1", request.query.get("include", "")))


# -- Home Assistant ----------------------------------------------------------

async def core(request, method: str, path: str, timeout: int = 60):
    settings = request.app[SETTINGS]
    if not settings["token"]:
        raise ApiError(503, "no_ha")
    try:
        async with request.app[HTTP].request(
            method, f"{settings['ha_url']}/{path}",
            headers={"Authorization": f"Bearer {settings['token']}"},
            json={} if method == "POST" else None,
            timeout=ClientTimeout(total=timeout),
        ) as response:
            if response.status >= 400:
                raise ApiError(502, "ha_error", message=f"HTTP {response.status}")
            return await response.json(content_type=None)
    except (ClientError, TimeoutError, ValueError) as err:
        raise ApiError(502, "ha_error", message=str(err) or type(err).__name__) from err


@routes.get("/api/ha/catalog")
async def catalog(request):
    """Entity ids and actions for completion and hover."""
    states, services = await asyncio.gather(
        core(request, "GET", "states"), core(request, "GET", "services"))
    return web.json_response({
        "entities": [{
            "id": item["entity_id"],
            "name": item.get("attributes", {}).get("friendly_name", ""),
            "state": item["state"],
            "unit": item.get("attributes", {}).get("unit_of_measurement", ""),
        } for item in states],
        "actions": sorted(
            f"{entry['domain']}.{name}" for entry in services for name in entry["services"]),
    })


@routes.post("/api/ha/check")
async def ha_check(request):
    return web.json_response(await core(request, "POST", "config/core/check_config", 180))


@routes.post("/api/ha/reload")
async def ha_reload(request):
    await core(request, "POST", "services/homeassistant/reload_all", 180)
    return web.json_response({})


@routes.post("/api/ha/restart")
async def ha_restart(request):
    try:
        await core(request, "POST", "services/homeassistant/restart", 30)
    except ApiError as err:
        # Core refuses with 4xx/5xx when the config is invalid. A dropped
        # connection only means that it is already going down.
        if str(err.body.get("message", "")).startswith("HTTP") \
                and not err.body["message"].endswith(("502", "504")):
            raise
    return web.json_response({})


# -- app -----------------------------------------------------------------------

def make_app(roots, *, exclude=(), www=None, token="", ha_url="http://supervisor/core/api",
             only_ingress=True, version="dev") -> web.Application:
    app = web.Application(middlewares=[guard], client_max_size=4 * MAX_TEXT_SIZE)
    app[FILES] = Files(roots, list(exclude))
    app[SETTINGS] = {"token": token, "ha_url": ha_url, "only_ingress": only_ingress,
                     "version": version}

    async def session(running):
        running[HTTP] = ClientSession()
        yield
        await running[HTTP].close()

    app.cleanup_ctx.append(session)
    app.add_routes(routes)
    if www:
        async def index(_):
            return web.FileResponse(Path(www, "index.html"),
                                    headers={"Cache-Control": "no-cache"})
        app.router.add_get("/", index)
        app.router.add_static("/static/", Path(www, "static"))
    return app


def main() -> None:
    try:
        options = json.loads(Path("/data/options.json").read_text("utf-8"))
    except FileNotFoundError:
        options = {}
    logging.basicConfig(
        level=options.get("log_level", "info").upper(),
        format="%(asctime)s %(levelname)s %(message)s")
    mimetypes.add_type("font/ttf", ".ttf")
    app = make_app(
        ROOTS,
        exclude=options.get("exclude", []),
        www=Path(__file__).parent / "www",
        token=os.environ.get("SUPERVISOR_TOKEN", ""),
        version=os.environ.get("BUILD_VERSION", "dev"),
    )
    LOG.info("Folders: %s", ", ".join(app[FILES].roots))
    web.run_app(app, port=8099, access_log=None, print=None)


if __name__ == "__main__":
    main()
