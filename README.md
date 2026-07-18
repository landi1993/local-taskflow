# TaskFlow

Eine einfache, hübsche Aufgabenverwaltung im Jira-Stil — läuft **100% lokal im Browser**, ganz ohne Server, Konto oder Internetverbindung.

## Features

- **Kanban-Board** mit frei konfigurierbarem Workflow (Spalten hinzufügen, umbenennen, einfärben, per Drag & Drop umsortieren oder löschen)
- **Aufgaben** mit Titel, Beschreibung, Status, Priorität, Zuständigkeit, Fälligkeitsdatum und Labels
- **Drag & Drop** der Karten zwischen Spalten
- **Suche & Filter** nach Text, Priorität und zuständiger Person
- **Hell-/Dunkelmodus**
- **JSON-Export/-Import** für Backups oder den Umzug auf ein anderes Gerät
- Speicherung ausschließlich in **IndexedDB** im Browser — es verlassen keine Daten deinen Rechner

## Verwendung

Einfach `index.html` im Browser öffnen (Doppelklick genügt) oder lokal servieren, z. B.:

```bash
python3 -m http.server 8000
# dann http://localhost:8000 öffnen
```

Alle Daten (Aufgaben, Spalten, Board-Titel, Theme) werden automatisch in der IndexedDB-Datenbank `taskflow-db` des Browsers gespeichert. Über das Menü (⋮ oben rechts) lässt sich das komplette Board jederzeit als JSON-Datei exportieren und wieder importieren.

## Projektstruktur

```
index.html      Struktur & Modals
css/style.css   Design (hell/dunkel, responsive)
js/db.js        IndexedDB-Wrapper
js/app.js       App-Logik (State, Rendering, Drag & Drop, Import/Export)
```

Kein Build-Schritt, keine Abhängigkeiten, kein Framework.
