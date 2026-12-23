# Config Studio für Home Assistant

Datei-Editor als Home-Assistant-App (früher Add-on) im Stil von VS Code.

![Editor](docs/editor.png)

- Alle Konfigurationsdateien bearbeiten, auch `.storage` und die Ordner anderer Apps
- Dateien und Ordner per Drag & Drop hochladen
- Tabs, Schnellsuche, Suche in allen Dateien, Vergleichsansicht, hell und dunkel, auch am Handy
- YAML-Prüfung beim Tippen, Vorschläge für Entitäten, Aktionen, `!secret` und `!include`
- Konfiguration prüfen, YAML neu laden und Home Assistant neu starten

## Installation

1. **Einstellungen > Apps > App installieren**, dann über das Menü oben rechts **Repositories** öffnen.
2. Adresse eintragen:
   - öffentliches Repository: `https://github.com/lotterfriends/ha-config-studio`
   - privates Repository: `https://BENUTZER:TOKEN@github.com/lotterfriends/ha-config-studio.git`
     mit einem Fine-grained Token, das nur dieses Repository lesen darf
3. **Config Studio** installieren, starten und in der Seitenleiste anzeigen.

Home Assistant baut das Image dabei selbst, das dauert ein paar Minuten.

## Entwicklung

```sh
pip install aiohttp pytest pytest-aiohttp playwright
python tests/dev.py                       # Demo auf http://127.0.0.1:8099
(cd frontend && npm ci && npm run build)  # schreibt config_studio/app/www
python -m pytest                          # Server
python tests/e2e.py                       # Browser
```

`config_studio/app/www` ist das gebaute Frontend und wird mit eingecheckt, damit Home
Assistant kein Node braucht. Für ein Update die `version` in `config_studio/config.yaml`
erhöhen, neu bauen und pushen.
