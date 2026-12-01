# Anleitung zu Atomiq Studio

Atomiq Studio ist ein Client für MariaDB, MySQL, PostgreSQL, SQL Server, SQLite und DuckDB. Sie sehen und bearbeiten Tabellen in einem Raster, schreiben und starten SQL, ändern die Struktur und vergleichen Schemas und Daten. Jede Änderung im Raster wird erst vorgemerkt und dann in einer einzigen Transaktion gespeichert: alles oder nichts. Diese Anleitung geht zuerst durch das Fenster und dann durch das, was Sie am häufigsten tun.

Die Bedienoberfläche ist englisch; die Namen von Schaltflächen und Menüs stehen hier deshalb so, wie Sie sie im Programm sehen.

## Das Fenster

- **Die Leiste oben** zeigt die Verbindung des Tabs, in dem Sie sind, und bei Servern dessen Datenbank. Rechts sitzen der Umschalter für das Farbschema und die Einstellungen.
- **Der Explorer links** listet Ihre Verbindungen und unter jeder geöffneten deren Datenbanken, Schemas, Tabellen, Sichten und den Rest. `Strg+B` blendet ihn ein und aus; am Rand ziehen macht ihn breiter.
- **Die Mitte** enthält die Tabs: Tabellen, Abfragen, Diagramme, Vergleiche und Serverübersichten. `Strg+Tab` wechselt zum nächsten Tab, `Strg+W` schließt einen. Offene Tabs sind beim nächsten Start wieder da.
- **Die Befehlspalette** (`Strg+P`) findet jede Tabelle und Sicht, wenn Sie einen Teil des Namens tippen. Beginnen Sie mit `>` oder drücken Sie `Strg+Umschalt+P`, um stattdessen einen Befehl zu finden.

## Verbindungen

`Strg+N` oder **+** über dem Explorer legt eine neue Verbindung an. Wählen Sie das Datenbanksystem, dann Server, Port, Benutzer und Passwort – oder fügen Sie eine ganze Adresse wie `postgres://benutzer@host:5432/shop` in das Serverfeld ein. **Testen** probiert die Verbindung, ohne sie zu speichern.

- **Passwörter** liegen in der Windows-Anmeldeinformationsverwaltung, nicht in einer Datei. Lassen Sie das Passwort leer, wenn Sie jedes Mal gefragt werden wollen.
- **Verschlüsselung**: *Bevorzugt* nutzt TLS, wenn der Server es anbietet, *Erforderlich* besteht darauf, und *Prüfen* prüft zusätzlich das Zertifikat des Servers. Zertifikatsdateien (eine CA, oder Client-Zertifikat und Schlüssel) gehören in denselben Abschnitt.
- **SSH-Tunnel**: Erreichen Sie einen Server, der nur von einem anderen Rechner aus sichtbar ist. Anmelden mit Passwort, Schlüsseldatei oder den Schlüsseln in Ihrem **SSH-Agent** (OpenSSH Authentication Agent oder Pageant, je nachdem, was läuft). Ein **Jump-Host** (`benutzer@host:port`, wie `-J` bei OpenSSH) wird zuerst durchlaufen, mit derselben Anmeldung. Beim ersten Mal zeigt Atomiq Studio den Fingerabdruck jedes Hosts und merkt ihn sich in `known_hosts`.
- **SQL Server** kann Sie mit Ihrem Windows-Konto anmelden, **MariaDB** ebenso, wo der Server es erlaubt.
- **Benannte SQL-Server-Instanzen**: Schreiben Sie den Server als `Host\INSTANZ`, zum Beispiel `sql01\SQLEXPRESS`, und lassen Sie den Port leer. Atomiq Studio fragt bei jeder Verbindung den SQL Server Browser nach dem Port der Instanz, deshalb klappt es auch, wenn sich der Port ändert. Ein eingetragener Port hat Vorrang; über einen SSH-Tunnel müssen Sie ihn eintragen.
- **Schreibgeschützte** Verbindungen verweigern alles, was Daten oder Struktur ändern würde.
- **Farbe und Gruppe**: Eine Farbe markiert die Verbindung überall, wo sie erscheint – so verwechselt man einen Produktivserver nicht so leicht. Gruppen fassen Verbindungen im Explorer zu Ordnern zusammen.

**Verbindungen importieren** (in der Palette oder über die Schaltfläche über dem Explorer) liest DBeaver, HeidiSQL und `pgpass` ein, mit Ordnern, Tunneln und gespeicherten Passwörtern.

Bricht das Netz ab, verbindet sich die nächste Anweisung von selbst neu. Hatte ein Abfrage-Tab eine Transaktion offen, sagt er es Ihnen, denn diese Transaktion ist verloren.

## SQLite- und DuckDB-Dateien

Eine SQLite- oder DuckDB-Verbindung ist eine Datei. Wählen Sie eine vorhandene oder einen neuen Namen, um sie anzulegen. Klicken Sie im Explorer von Windows mit der rechten Maustaste auf eine `.db`-, `.sqlite`-, `.sqlite3`-, `.db3`-, `.duckdb`- oder `.ddb`-Datei und wählen Sie **Open with Atomiq Studio** (unter Windows 11 unter *Weitere Optionen anzeigen*). Die Art der Datei wird an ihren ersten Bytes erkannt; eine DuckDB-Datei namens `.db` öffnet also trotzdem als DuckDB. Eine Datei, für die es schon eine Verbindung gibt, öffnet mit ihr; sonst wird eine Verbindung mit dem Dateinamen angelegt. Läuft Atomiq Studio schon, öffnet die Datei in diesem Fenster.

## Der Explorer

Ein Klick auf eine Verbindung verbindet; ein Klick auf den Pfeil klappt sie wieder zu. Unter einer Datenbank oder einem Schema finden Sie die Tabellen und Sichten, dann Funktionen, Prozeduren, Trigger, Sequenzen, Typen und Ereignisse. Öffnen Sie eines davon, sehen Sie seine Definition als SQL, das Sie ändern und ausführen können.

Tippen Sie in **Tabellen filtern**, um den Baum einzugrenzen; `↓` springt vom Filter in den Baum, `Esc` leert ihn. Ein Rechtsklick zeigt, was Sie mit etwas tun können: Daten, Struktur oder DDL öffnen, eine Abfrage beginnen, den Namen kopieren, umbenennen, duplizieren, leeren oder löschen, Wartung ausführen, vergleichen oder ein ER-Diagramm zeichnen.

## Eine Tabelle ansehen

Eine geöffnete Tabelle zeigt ihre Zeilen seitenweise; die Statusleiste sagt, welche Zeilen Sie sehen, wie viele es sind und wie lange es gedauert hat. **Struktur** zeigt Spalten, Indizes und Fremdschlüssel, **DDL** die Anweisung, die die Tabelle anlegt.

- **Sortieren**: auf eine Spaltenüberschrift klicken; `Umschalt`+Klick nimmt eine zweite Spalte dazu.
- **Filtern**: eine Bedingung ins **WHERE**-Feld schreiben, etwa `total > 100 AND status = 'paid'`, und `Enter` drücken. Die Filter-Chips darunter bauen dasselbe, ohne zu tippen.
- **Seiten**: die Pfeile unten rechts. **Einstellungen → Zeilen pro Seite** legt fest, wie viele Zeilen eine Seite hat.
- **Einem Fremdschlüssel folgen**: Eine Zelle, die auf eine andere Tabelle zeigt, hat einen kleinen Pfeil; ein Klick öffnet die Zeile, auf die sie zeigt.
- **Einen Wert ansehen**: `Umschalt+Enter` öffnet das Wertefeld mit dem ganzen Text, aufbereitetem JSON, Binärdaten als Hex oder einem Datum.
- **Kopieren**: `Strg+C` kopiert die Zelle oder die markierten Zeilen als tabulatorgetrennten Text. Ein Rechtsklick auf eine Zeile kopiert sie als JSON, Markdown oder `INSERT`-Anweisungen.

## Daten bearbeiten

Änderungen werden vorgemerkt, nicht sofort gespeichert. Doppelklicken Sie eine Zelle, drücken Sie `F2` oder `Enter`, oder tippen Sie einfach los. `Enter` übernimmt den Wert und geht nach unten, `Tab` nach rechts, `Esc` verwirft die Eingabe. Geänderte Zellen werden orange; neue Zeilen haben ein `+` am Rand, zu löschende Zeilen sind durchgestrichen.

- **Eine Zeile hinzufügen** mit **Zeile hinzufügen** über dem Raster.
- **Zeilen löschen**: am Rand markieren (`Umschalt` und `Strg` erweitern die Auswahl) und `Entf` drücken.
- **NULL**: Rechtsklick auf eine Zelle und *Auf NULL setzen*.

Wenn Sie fertig sind, speichert **Festschreiben** (`Strg+S`) alle Änderungen in einer Transaktion. Scheitert eine davon, wird keine gespeichert, und Sie sehen, welche und warum. **SQL prüfen** zeigt die Anweisungen, bevor sie laufen, **Verwerfen** vergisst die Änderungen. Eine Zeile wird über ihren Primärschlüssel gefunden oder über einen eindeutigen Schlüssel ohne NULLs. Fehlen beide, nehmen SQLite, PostgreSQL und DuckDB ihre interne Zeilen-ID, und MariaDB, MySQL und SQL Server erkennen die Zeile an all ihren Werten. Sichten und Tabellen auf schreibgeschützten Verbindungen lassen sich nicht bearbeiten.

## Abfragen ausführen

`Strg+T` öffnet einen Abfrage-Tab auf der aktuellen Verbindung und Datenbank. Der Editor färbt SQL im Dialekt Ihres Datenbanksystems und schlägt beim Tippen Tabellen, Spalten und Schlüsselwörter vor (`Strg+Leertaste` fragt nach Vorschlägen).

- `Strg+Enter` führt die Anweisung an der Schreibmarke aus, oder die Auswahl.
- `Strg+Umschalt+Enter` oder `F5` führt alles im Tab aus, eine Anweisung nach der anderen.
- `Umschalt+Alt+F` formatiert das SQL.
- **Erklären** (`Strg+Umschalt+E`) zeigt, wie der Server die Anweisung ausführen wird, als aufklappbaren Plan. **Analysieren** (`Strg+Umschalt+Alt+E`) führt sie aus, um zu messen; Anweisungen, die Daten ändern, laufen in einer Transaktion, die zurückgerollt wird.

Jede Anweisung, die Zeilen liefert, bekommt einen Ergebnis-Tab; **Meldungen** listet, was jede Anweisung getan hat und wie lange sie gebraucht hat. Eine Abfrage liefert höchstens 1.000 Zeilen, außer Sie erhöhen das unter **Einstellungen → Daten**; ein abgeschnittenes Ergebnis sagt es, mit einem `+` hinter der Anzahl. **Stopp** bricht eine laufende Anweisung ab.

Anweisungen, die etwas löschen, leeren oder Zeilen ohne `WHERE` ändern, fragen vorher nach. `BEGIN` in einem Abfrage-Tab hält dessen Transaktion offen; die Werkzeugleiste zeigt dann **Festschreiben** und **Zurücknehmen**.

Ergebnisse lassen sich kopieren, exportieren oder als **Diagramm** zeigen (Balken, Linie oder Punktwolke), das sich als SVG oder PNG speichern lässt. `Strg+O` öffnet eine `.sql`-Datei, `Strg+S` speichert den Tab in eine. **Verlauf** (`Strg+H`) listet die Anweisungen, die Sie ausgeführt haben, um sie erneut zu starten.

## Struktur ändern

**Struktur** an einer Tabelle, oder **Neue Tabelle** in der Palette oder im Menü des Explorers, öffnet den Tabellen-Designer: Spalten mit Typen, Standardwerten und NULL, Indizes und Fremdschlüssel. **Prüfen** zeigt das SQL, das ausgeführt wird; Speichern führt es in einer Transaktion aus, wo das Datenbanksystem es zulässt. Die Menüs des Explorers legen außerdem Datenbanken, Schemas, Tabellen und Sichten an, benennen sie um und löschen sie, duplizieren eine Tabelle (mit oder ohne Zeilen), leeren eine, und führen Wartung wie `ANALYZE` oder `VACUUM` aus.

**Serverübersicht** (im Menü einer Serververbindung) zeigt die Datenbanken mit ihrer Größe, die gerade laufenden Sitzungen (und kann eine beenden), Benutzer und Rollen mit ihren Rechten sowie die Einstellungen des Servers.

## Schemas und Daten vergleichen

**Schema vergleichen…** (an einer Datenbank oder einem Schema, oder in der Palette) vergleicht zwei Schemas oder Datenbanken, auf demselben Server oder auf zweien. Wählen Sie Quelle und Ziel, dann **Vergleichen**: Die Liste zeigt jede Tabelle, Sicht, Routine, jeden Trigger, jede Sequenz und jeden Typ, der angelegt, geändert oder gelöscht würde, dazu das Skript, das das Ziel der Quelle angleicht. Nehmen Sie den Haken weg bei allem, was bleiben soll. **In Abfrage-Tab öffnen** legt das Skript in einen Editor, zum Lesen und Ausführen. Lesen Sie es vorher: Eine gelöschte Tabelle oder Spalte nimmt ihre Daten mit.

**Daten vergleichen…** (an einer Tabelle) vergleicht die Zeilen zweier Tabellen, zugeordnet über den Primärschlüssel oder einen eindeutigen Schlüssel Ihrer Wahl. Zeilen werden als Daten verglichen: `1.50` und `1.5`, oder dasselbe JSON in anderer Reihenfolge, sind gleich. Das Skript fügt ein, ändert und löscht, was nötig ist, damit die Zeilen des Ziels übereinstimmen.

## ER-Diagramme

**ER-Diagramm** (an einem Schema, oder in der Palette) zeichnet die Tabellen eines Schemas und die Fremdschlüssel zwischen ihnen, automatisch angeordnet. Ziehen Sie Tabellen zurecht, scrollen Sie zum Zoomen, und speichern Sie das Diagramm als SVG oder PNG.

## Exportieren und importieren

**Exportieren** (an einer Tabelle oder einem Ergebnis) schreibt Zeilen als CSV, TSV, JSON oder SQL-`INSERT`-Anweisungen; bei einer Tabelle entweder alle oder nur die, die der Filter durchlässt. **Importieren** liest eine CSV- oder TSV-Datei in eine Tabelle: Trennzeichen wählen, ob die erste Zeile Spaltennamen enthält und ob leere Zellen NULL sind, dann für jede Spalte der Datei die Spalte der Tabelle.

## Einstellungen und Updates

`Strg+,` öffnet die Einstellungen: das Farbschema (Graphite, dunkel, oder Porcelain, hell), die Schriftgröße des Editors, ob das Formatieren Schlüsselwörter großschreibt, Zeilen pro Seite, die höchste Zeilenzahl einer Abfrage und ob Systemdatenbanken und -schemas im Explorer erscheinen.

Die Oberfläche gibt es auf Deutsch, Englisch, Spanisch und Französisch. Sie folgt der Anzeigesprache von Windows, außer Sie wählen unter **Einstellungen → Sprache** eine andere; die Änderung gilt nach dem nächsten Start, und **Jetzt neu starten** erledigt das sofort.

Installierte Kopien suchen bei jedem Start nach einer neuen Version. Gibt es eine, sagt ein Fenster das und zeigt, was neu ist: **Jetzt aktualisieren** installiert sie und startet das Programm neu, **Später** fragt beim nächsten Start wieder, und **Diese Version überspringen** fragt erst bei der Version danach wieder. Mit **Beim Start nicht fragen**, oder wenn Sie *Beim Start nach Updates fragen* in den Einstellungen ausschalten, kommt stattdessen nur ein kurzer Hinweis. **Einstellungen → Updates** sucht sofort und installiert ebenfalls. Installiert werden nur Versionen, die mit dem Schlüssel des Projekts signiert sind.

## Tastenkürzel

`Umschalt+F1` zeigt sie alle im Programm. Die, die Sie am häufigsten brauchen:

| Taste | Was sie tut |
| --- | --- |
| `Strg+P` | Zu einer Tabelle oder Sicht springen |
| `Strg+Umschalt+P` | Einen Befehl finden |
| `Strg+N` | Neue Verbindung |
| `Strg+T` | Neue Abfrage |
| `Strg+Enter` | Anweisung an der Schreibmarke ausführen |
| `Strg+Umschalt+Enter`, `F5` | Alles im Abfrage-Tab ausführen |
| `Strg+S` | Vorgemerkte Änderungen speichern, oder die Abfrage in eine Datei |
| `F5` | Tabelle neu laden |
| `F2`, `Enter` | Zelle bearbeiten |
| `Umschalt+Enter` | Den ganzen Wert zeigen |
| `Entf` | Markierte Zeilen zum Löschen vormerken |
| `Strg+W` | Tab schließen |
| `Strg+B` | Explorer ein- und ausblenden |
| `F1` | Diese Anleitung |
