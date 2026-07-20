# TaskFlow

Eine einfache, hübsche Aufgabenverwaltung im Jira-Stil — läuft **100% lokal im Browser**, ganz ohne Server, Konto oder Internetverbindung.

## Features

- **Mehrere Boards** (z.B. pro Projekt oder Team) — anlegen, umbenennen, einfärben, umsortieren und löschen; jedes Board hat einen eigenen Workflow und eigene Aufgaben
- **Passwortgeschützte Boards**: einzelne Boards lassen sich mit einem Passwort sichern — Spalten und Aufgaben werden dann AES-256-verschlüsselt in IndexedDB abgelegt (siehe „Sicherheit der gesicherten Boards" unten)
- **Kanban-Board** mit frei konfigurierbarem Workflow (Spalten hinzufügen, umbenennen, einfärben, per Drag & Drop umsortieren oder löschen)
- **Aufgaben** mit Titel, Beschreibung, Status, Priorität, Zuständigkeit, Fälligkeitsdatum und Labels
- **Drag & Drop** der Karten zwischen Spalten
- **Suche & Filter** nach Text, Priorität und zuständiger Person
- **Hell-/Dunkelmodus**
- **JSON-Export/-Import** aller Boards für Backups oder den Umzug auf ein anderes Gerät — Import fügt Boards hinzu, bestehende bleiben erhalten
- Speicherung ausschließlich in **IndexedDB** im Browser — es verlassen keine Daten deinen Rechner

## Verwendung

**Zum Verteilen an andere:** `dist/taskflow.html` ist eine einzige, self-contained HTML-Datei (CSS und JS bereits inline) — einfach diese eine Datei weitergeben, kein Ordner, kein Server nötig. Doppelklick öffnet sie direkt im Browser.

**Zum Entwickeln:** Quelle bleibt in `index.html` + `css/` + `js/` aufgeteilt. Einfach `index.html` im Browser öffnen (Doppelklick genügt) oder lokal servieren, z. B.:

```bash
python3 -m http.server 8000
# dann http://localhost:8000 öffnen
```

Nach jeder Änderung an `index.html`, `css/style.css` oder `js/*.js` `dist/taskflow.html` neu erzeugen:

```bash
node build.js
```

Das Skript hat keine Abhängigkeiten (nur Node.js nötig) und bündelt die Quelldateien 1:1 in `dist/taskflow.html`.

Alle Daten (Boards, Aufgaben, Workflows, Theme) werden automatisch in der IndexedDB-Datenbank `taskflow-db` des Browsers gespeichert. Über den Pfeil neben dem Board-Namen wechselst du zwischen Boards oder legst neue an; über das Menü (⋮ oben rechts) lassen sich alle Boards jederzeit als JSON-Datei exportieren und wieder importieren.

Wer die App schon vor der Multi-Board-Unterstützung genutzt hat: Beim ersten Laden werden bestehende Aufgaben und Spalten automatisch verlustfrei in ein erstes Board migriert.

## Sicherheit der gesicherten Boards

Ein Board sicherst du über das Menü (⋮) → „Board mit Passwort sichern". Technisch passiert dabei:

- Aus deinem Passwort wird via **PBKDF2** (250.000 Iterationen, SHA-256) ein Schlüssel abgeleitet.
- Spalten und Aufgaben des Boards werden mit diesem Schlüssel per **AES-256-GCM** verschlüsselt und nur noch als Chiffretext in IndexedDB gespeichert — die einzelnen Aufgaben-Zeilen werden dabei aus dem normalen Task-Speicher gelöscht.
- Das Passwort selbst wird **nie gespeichert**; nur der abgeleitete Schlüssel liegt für die Dauer der Sitzung im Arbeitsspeicher (bei Reload oder „Board sperren" ist er weg, das Board zeigt dann einen Passwort-Eingabebildschirm).
- Export/Import geben ein gesichertes Board immer als Chiffretext weiter — auch beim Verschieben auf ein anderes Gerät bleibt es passwortgeschützt.

Das schützt zuverlässig vor beiläufigem Zugriff (z.B. jemand blättert durch die IndexedDB in den DevTools oder liest eine exportierte JSON-Datei), **nicht** aber vor Offline-Brute-Force gegen ein schwaches Passwort auf dem Chiffretext selbst — das ist eine grundsätzliche Grenze rein clientseitiger Verschlüsselung ohne Server. Wähle ein ausreichend starkes Passwort, und beachte: **Ein vergessenes Passwort lässt sich nicht zurücksetzen** — ohne Server, der es prüfen könnte, gibt es bewusst keine Hintertür.

## Projektstruktur

```
index.html          Struktur & Modals (Quelle)
css/style.css        Design (hell/dunkel, responsive) (Quelle)
js/db.js             IndexedDB-Wrapper (Quelle)
js/app.js            App-Logik (State, Rendering, Drag & Drop, Import/Export) (Quelle)
build.js             Bündelt die Quelldateien zu dist/taskflow.html
dist/taskflow.html   Generiert — die self-contained Datei zum Verteilen
```

Keine Abhängigkeiten, kein Framework — `build.js` ist ein einfaches Node-Skript ganz ohne npm-Pakete.
