"""Run the editor on demo data with a fake Home Assistant: python tests/dev.py [folder]"""
import sys
import tempfile
from pathlib import Path

from aiohttp import web

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "config_studio" / "app"))
import server  # noqa: E402

DEMO = {
    "configuration.yaml": """# Grundkonfiguration
default_config:

frontend:
  themes: !include_dir_merge_named themes

automation: !include automations.yaml
script: !include scripts.yaml

rest:
  - resource: https://example.org/api
    scan_interval: 3600
    headers:
      Authorization: !secret api_token
    sensor:
      - name: "Außentemperatur"
        value_template: "{{ value_json.temperature | float }}"
        unit_of_measurement: "°C"
        device_class: temperature
""",
    "automations.yaml": """- id: "1"
  alias: Licht im Flur
  triggers:
    - trigger: state
      entity_id: binary_sensor.flur_bewegung
      to: "on"
  actions:
    - action: light.turn_on
      target:
        entity_id: light.flur
  mode: restart
""",
    "scripts.yaml": "{}\n",
    "secrets.yaml": "api_token: demo\nwlan_passwort: demo\n",
    "themes/dunkel.yaml": "dunkel:\n  primary-color: '#03a9f4'\n",
    "custom_components/demo/__init__.py": 'DOMAIN = "demo"\n',
    "www/karte.js": "class Karte extends HTMLElement {}\n",
    ".storage/core.config": '{\n  "version": 1,\n  "data": {}\n}\n',
}


async def core(request):
    path = request.path
    if path.endswith("/states"):
        rows = [("light.flur", "Flur Licht", "off", None), ("light.kueche", "Küche Licht", "on", None),
                ("binary_sensor.flur_bewegung", "Flur Bewegung", "off", None),
                ("sensor.aussentemperatur", "Außentemperatur", "4.2", "°C")]
        return web.json_response([
            {"entity_id": i, "state": s, "attributes": {"friendly_name": n, "unit_of_measurement": u or ""}}
            for i, n, s, u in rows])
    if path.endswith("/services"):
        return web.json_response([{"domain": "light", "services": {"turn_on": {}, "turn_off": {}}}])
    if path.endswith("/check_config"):
        return web.json_response({"result": "invalid", "errors":
            'Error loading /config/configuration.yaml: mapping values are not allowed here\n'
            '  in "/config/automations.yaml", line 3, column 11'})
    return web.json_response([])


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp())
    for name, text in DEMO.items():
        file = root / "config" / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, "utf-8")
    for name in ("share", "addon_configs"):
        (root / name).mkdir(exist_ok=True)
    app = server.make_app(
        {key: (str(root / key), label) for key, (_, label) in server.ROOTS.items()},
        exclude=["__pycache__"], www=server.Path(server.__file__).parent / "www",
        token="demo", ha_url="http://127.0.0.1:8097", only_ingress=False)

    async def fake_core(_):
        ha = web.Application()
        ha.router.add_route("*", "/{x:.*}", core)
        runner = web.AppRunner(ha)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", 8097).start()
        yield
        await runner.cleanup()

    app.cleanup_ctx.append(fake_core)
    print(f"http://127.0.0.1:8099  ({root})", flush=True)
    web.run_app(app, host="127.0.0.1", port=8099, print=None)


main()
