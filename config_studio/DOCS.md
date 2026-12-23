# Config Studio

Nach dem Start **In Seitenleiste anzeigen** einschalten und das Panel öffnen.

## Ordner

| Im Editor | Pfad |
| --- | --- |
| Home Assistant | `/config` (auch versteckte Dateien und `.storage`) |
| App-Konfigurationen | `/addon_configs` |
| share, ssl, media, backup | gleichnamige Ordner |

## Hochladen

Dateien oder ganze Ordner auf einen Ordner im Explorer ziehen. Wird irgendwo anders
losgelassen, landet alles im gerade ausgewählten Ordner. Bei vorhandenen Dateien fragt
der Editor nach.

## Tasten

| Taste | Wirkung |
| --- | --- |
| Strg+S | Speichern |
| Strg+P | Datei suchen |
| F1 oder Strg+Umschalt+P | Alle Befehle |
| Strg+Umschalt+F | In Dateien suchen |
| Strg+B | Seitenleiste ein und aus |
| Strg+Leertaste | Vorschläge für Entitäten, Aktionen, `!secret` und `!include` |
| Strg+Klick auf `!include datei.yaml` | Datei öffnen |
| Alt+W | Tab schließen |

## Gut zu wissen

- Gelöschte Dateien sind weg, es gibt keinen Papierkorb.
- Home Assistant hält Dateien in `.storage` im Speicher und kann Änderungen daran
  überschreiben. Der Editor warnt vor dem ersten Speichern.
- Wurde eine Datei inzwischen woanders geändert, überschreibt der Editor sie nicht
  ungefragt, sondern bietet einen Vergleich an.
- Dateien über 10 MB und Binärdateien lassen sich nur herunterladen.
- Der Zugriff geht nur über Home Assistant, ein eigener Port wird nicht geöffnet.

## Optionen

- `exclude`: Namen oder Muster, die ausgeblendet werden, z. B. `__pycache__` oder `*.db`.
- `log_level`: `debug`, `info`, `warning` oder `error`.
