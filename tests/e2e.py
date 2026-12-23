"""Browser test against tests/dev.py, through a proxy that adds an ingress-like path.

CHROME=/path/to/chrome python tests/e2e.py [screenshot folder]
"""
import asyncio
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from aiohttp import ClientSession, web
from playwright.async_api import async_playwright, expect

HERE = Path(__file__).parent
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
URL = "http://127.0.0.1:8098/api/hassio_ingress/abc/"
failures = []


async def proxy():
    session = ClientSession(auto_decompress=False)

    async def handler(request):
        async with session.request(
            request.method, "http://127.0.0.1:8099/" + request.match_info["p"],
            params=request.query, data=await request.read(),
            headers={k: v for k, v in request.headers.items() if k.lower() not in ("host", "content-length")},
        ) as r:
            return web.Response(status=r.status, body=await r.read(), headers={
                k: v for k, v in r.headers.items() if k.lower() not in ("content-length", "transfer-encoding")})
    app = web.Application(client_max_size=1 << 30)
    app.router.add_route("*", "/api/hassio_ingress/abc/{p:.*}", handler)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 8098).start()
    return session, runner


DROP = """([files, selector]) => {
  const data = new DataTransfer();
  for (const [name, text] of files) data.items.add(new File([text], name));
  const node = document.querySelector(selector);
  for (const type of ['dragenter', 'dragover', 'drop'])
    node.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
}"""


async def main():
    root = Path(tempfile.mkdtemp())
    config = root / "config"
    server = subprocess.Popen([sys.executable, HERE / "dev.py", root], stdout=subprocess.PIPE)
    server.stdout.readline()
    session, runner = await proxy()
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=os.environ.get("CHROME"))
        context = await browser.new_context(viewport={"width": 1280, "height": 760}, locale="de-DE", color_scheme="dark")
        page = await context.new_page()
        page.set_default_timeout(5000)
        expect.set_options(timeout=5000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "409" not in m.text else None)

        async def shot(name):
            if SHOTS:
                await page.screenshot(path=SHOTS / f"{name}.png")

        def row(path):
            return page.locator(f'.tree .row[data-path="{path}"]')

        async def step(name, work):
            try:
                await work()
                print("ok  ", name)
            except Exception as err:  # keep going, report all
                failures.append(name)
                print("FAIL", name, str(err)[:700])
                if SHOTS:
                    await page.screenshot(path=SHOTS / f"fail-{len(failures)}.png")
                for _ in range(2):
                    await page.keyboard.press("Escape")

        async def poll(check):
            for _ in range(50):
                if check():
                    return
                await asyncio.sleep(0.1)
            raise AssertionError("condition not met")

        async def edit():
            await page.goto(URL)
            await row("config/configuration.yaml").click()
            await expect(page.locator("#editor .view-lines")).to_contain_text("default_config")
            await page.locator("#editor .view-lines").click()
            await page.keyboard.press("Control+End")
            await page.keyboard.type("neu: 1")
            await expect(page.locator(".tab.dirty")).to_have_count(1)
            await page.keyboard.press("Control+s")
            await expect(page.locator(".tab.dirty")).to_have_count(0)
            assert (config / "configuration.yaml").read_text().endswith("neu: 1")

        async def lint():
            await page.keyboard.press("Enter")
            await page.keyboard.type("neu: 2")
            await expect(page.locator("#status")).to_contain_text("01")  # 0 errors, 1 warning
            await page.keyboard.press("Enter")
            await page.keyboard.type("a: b: c")
            await expect(page.locator("#status .bad")).to_have_count(1)
            await shot("fehler")
            for _ in range(3):
                await page.keyboard.press("Control+z")

        async def complete():
            await page.keyboard.press("Control+End")
            await page.keyboard.press("Enter")
            await page.keyboard.type("entity_id: fl")
            await expect(page.locator(".suggest-widget.visible")).to_contain_text("light.flur")
            await shot("vorschlaege")
            await page.keyboard.press("Escape")
            await page.keyboard.press("Enter")
            await page.keyboard.type("key: !secret wl")
            await expect(page.locator(".suggest-widget.visible")).to_contain_text("wlan_passwort")
            await page.keyboard.press("Enter")
            await expect(page.locator("#editor .view-lines")).to_contain_text("wlan_passwort")
            await expect(page.locator("#status .bad")).to_have_count(0)

        async def conflict():
            (config / "configuration.yaml").write_text("fremd: 1\n")
            await page.keyboard.press("Control+s")
            await expect(page.locator("dialog.ask")).to_contain_text("inzwischen")
            await page.get_by_role("button", name="Vergleichen").click()
            await expect(page.locator(".diffhost")).to_contain_text("fremd")
            await shot("vergleich")
            assert (config / "configuration.yaml").read_text() == "fremd: 1\n"
            await page.get_by_role("button", name="Meinen Stand speichern").click()
            await expect(page.locator(".tab.dirty")).to_have_count(0)
            assert "wlan_passwort" in (config / "configuration.yaml").read_text()

        async def external():
            (config / "configuration.yaml").write_text("von_aussen: 1\n")
            await page.evaluate("dispatchEvent(new Event('focus'))")
            await expect(page.locator("#editor .view-lines")).to_contain_text("von_aussen")
            await expect(page.locator(".tab.dirty")).to_have_count(0)

        async def create():
            await row("config").click(button="right")
            await page.get_by_role("menuitem", name="Neue Datei").click()
            await page.locator(".tree input").fill("pakete/licht.yaml")
            await page.keyboard.press("Enter")
            await expect(page.locator(".tab.on")).to_contain_text("licht.yaml")
            await page.locator("#editor .view-lines").click()
            await page.keyboard.type("licht: 1")
            await row("config/pakete/licht.yaml").click(button="right")
            await page.get_by_role("menuitem", name="Umbenennen").click()
            await page.locator(".tree input").fill("lampen.yaml")
            await page.keyboard.press("Enter")
            await expect(page.locator(".tab.on")).to_contain_text("lampen.yaml")
            await expect(page.locator(".tab.dirty")).to_have_count(1)
            await page.locator("#editor .view-lines").click()
            await page.keyboard.press("Control+s")
            await poll(lambda: (config / "pakete/lampen.yaml").read_text() == "licht: 1")
            assert not (config / "pakete/licht.yaml").exists()

        async def upload():
            await page.evaluate(DROP, [[["bild.svg", "<svg xmlns='http://www.w3.org/2000/svg' width='90' height='90'><rect width='90' height='90' fill='red'/></svg>"], ["b.txt", "zwei"]], '.row[data-path="config/www"]'])
            await poll(lambda: (config / "www/b.txt").exists())
            assert (config / "www/b.txt").read_text() == "zwei"
            await expect(row("config/www/bild.svg")).to_be_visible()
            # replace, dropped on the editor while a file in www is selected
            await row("config/www/b.txt").click()
            await expect(page.locator(".tab.on")).to_contain_text("b.txt")
            await page.evaluate(DROP, [[["b.txt", "drei"]], "#editor .view-lines"])
            await expect(page.locator("dialog.ask")).to_contain_text("schon vorhanden")
            await page.get_by_role("button", name="Ersetzen").click()
            await expect(page.locator("#editor .view-lines")).to_contain_text("drei")

        async def veil():
            await page.evaluate(DROP.replace(", 'drop'", ""), [[["x", "x"]], '.row[data-path="config/themes"]'])
            await expect(page.locator("#drop")).to_contain_text("Home Assistant/themes")
            await shot("hochladen")
            await page.evaluate("dispatchEvent(new DragEvent('dragleave'))")
            await expect(page.locator("#drop")).to_be_hidden()

        async def move():
            await row("config/www/b.txt").drag_to(row("config/themes"))
            await page.get_by_role("button", name="Verschieben").click()
            await poll(lambda: (config / "themes/b.txt").exists())
            await expect(page.locator(".tab.on")).to_contain_text("b.txt")

        async def delete():
            await row("config/themes/b.txt").click(button="right")
            await page.get_by_role("menuitem", name="Löschen").click()
            await page.locator("dialog.ask").get_by_role("button", name="Löschen").click()
            await poll(lambda: not (config / "themes/b.txt").exists())
            await expect(page.locator(".tab", has_text="b.txt")).to_have_count(0)

        async def storage():
            await row("config/.storage").click()
            await row("config/.storage/core.config").click()
            await expect(page.locator("#status")).to_contain_text("JSON")
            await page.locator("#editor .view-lines").click()
            await page.keyboard.press("Control+End")
            await page.keyboard.press("Enter")
            await page.keyboard.press("Control+s")
            await expect(page.locator("dialog.ask")).to_contain_text("Interne Datei")
            await page.get_by_role("button", name="Abbrechen").click()
            await page.locator(".tab.on").get_by_role("button").click()
            await page.get_by_role("button", name="Nicht speichern").click()

        async def search():
            await page.keyboard.press("Control+Shift+f")
            await page.locator(".search input[type=search]").fill("flur")
            await expect(page.locator(".hits")).to_contain_text("3 Treffer in 1")
            await shot("suche")
            await page.locator(".hit").first.click()
            await expect(page.locator(".tab.on")).to_contain_text("automations.yaml")

        async def quick():
            await page.keyboard.press("Control+p")
            await page.keyboard.type("scri")
            await expect(page.locator(".palette .item").first).to_contain_text("scripts.yaml")
            await shot("palette")
            await page.keyboard.press("Enter")
            await expect(page.locator(".tab.on")).to_contain_text("scripts.yaml")
            await page.keyboard.press("F1")
            await page.keyboard.type("vergleich")
            await expect(page.locator(".palette .item").first).to_contain_text("vergleichen")
            await page.keyboard.press("Escape")

        async def assistant():
            await page.locator("#status").get_by_role("button", name="Prüfen").click()
            await expect(page.locator(".result")).to_contain_text("fehlerhaft")
            await expect(page.locator(".entities")).to_contain_text("light.flur")
            await shot("home-assistant")
            await page.locator(".result a").first.click()
            await expect(page.locator(".tab.on")).to_contain_text("automations.yaml")
            await expect(page.locator("#status")).to_contain_text("Z. 3")

        async def session_restore():
            before = await page.locator(".tab .name").all_inner_texts()
            await page.reload()
            await expect(page.locator(".tab .name")).to_have_text(before)

        async def light():
            await page.emulate_media(color_scheme="light")
            await row("config/automations.yaml").click()
            await page.wait_for_timeout(400)
            await shot("hell")

        async def phone():
            await page.set_viewport_size({"width": 390, "height": 760})
            await page.emulate_media(color_scheme="dark")
            await page.locator("#activity button").first.click()
            await expect(page.locator("#side")).to_be_visible()
            await shot("handy-dateien")
            await row("config/automations.yaml").click()
            await expect(page.locator("#side")).to_be_hidden()
            await page.wait_for_timeout(300)
            await shot("handy-editor")

        for work in (edit, lint, complete, conflict, external, create, upload, veil, move, delete, storage,
                     search, quick, assistant, session_restore, light, phone):
            await step(work.__name__, work)
        if errors:
            failures.append("console")
            print("FAIL console", errors[:5])
        await browser.close()
    await session.close()
    await runner.cleanup()
    server.kill()
    sys.exit(bool(failures))


asyncio.run(main())
