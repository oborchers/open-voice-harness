# Eigentümertest: Gespräch und lokaler Stopp

Dieser kurze Test prüft das echte Gespräch am Laptop. Die automatischen Tests und
die Browserprobe mit künstlichem Audio ersetzen den Lautsprechertest nicht.

Die koordinierende Session startet den Server über den vorhandenen Secret-Weg
und nennt die Loopback-Adresse. Bis zum Tippen auf Start öffnet der Server keine
kostenpflichtige Anbietersitzung. Der Test verwendet das deutsche Beispielprofil
mit `nuri` und eine feste Sitzungsgrenze. Ein Abbruch verlängert diese Grenze
nicht automatisch.

## Vorbereitung

- Chrome im Vordergrund lassen.
- Eingebautes Mikrofon und Laptop-Lautsprecher verwenden. Zunächst keine Kopfhörer.
- Normale Gesprächslautstärke einstellen.
- Die genannte Adresse öffnen und einmal auf **Start conversation** tippen.
- Die Mikrofonfreigabe bestätigen und auf das Bereitschaftssignal warten.

## Gespräch ohne Blick auf die Seite

1. Frage: „Wie viel ist zwei plus zwei?“
2. Prüfe, ob die Antwort hörbar und auf Deutsch kommt.
3. Sage: „Erkläre mir in mehreren Sätzen, wie ein Leuchtturm funktioniert.“
4. Sprich während der Antwort: „Stopp. Bitte nur einen Satz.“
5. Prüfe, ob die laufende Ausgabe aufhört und die neue kurze Antwort folgt.
6. Wiederhole eine Unterbrechung mit einer anderen Frage innerhalb derselben Sitzung.
7. Lass eine Antwort ohne Reinsprechen laufen. Sie darf nicht grundlos abbrechen.
8. Beende mit **End conversation**. Die Seite muss danach unten rechts wieder den Anrufknopf zeigen.

Das Mikrofon muss während der Assistentenantwort offen bleiben. Zum Unterbrechen
ist kein Tippen nötig. Wenn der automatische Stopp ausfällt, einmal **Stop
playback** als Gegenprobe nutzen und den automatischen Stopp als fehlgeschlagen
melden. Ein Tastendruck ersetzt den geforderten automatischen Nachweis nicht.

Nach dem Ende prüft die koordinierende Session geschlossenen Socket, beendeten
Mikrofon-Track, geschlossenen AudioContext und die Anbieterquittung mit Verbrauch.
Sie beendet anschließend den Testserver. Keine automatische neue Sitzung starten.

## Rückmeldung

| Prüfpunkt                                | Beobachtung                                  |
| ---------------------------------------- | -------------------------------------------- |
| Bereitschaftssignal hörbar               | Ja oder nein                                 |
| Deutsche Antwort mit `nuri` hörbar       | Ja oder nein, auffällige Stimme beschreiben  |
| Erste automatische Unterbrechung         | Gestoppt oder nicht, danach passende Antwort |
| Zweite automatische Unterbrechung        | Gestoppt oder nicht, danach passende Antwort |
| Unbeabsichtigter Stopp ohne Reinsprechen | Anzahl und Situation                         |
| Ende ohne weiterlaufende Ausgabe         | Ja oder nein                                 |

Ein unzuverlässiger Lautsprecher-Stopp geht zurück an die koordinierende Session.
Dann wird kein erfolgreicher Lautsprechertest behauptet.

## Bewusst offen

Dieser Ablauf misst keine akustischen Perzentile. Die Ziele für Antwort- und
Unterbrechungslatenz benötigen synchronisierte Aufnahmen und mindestens 30 Fragen
je gemessener Route. Kopfhörer, Bluetooth, Telefon, Hintergrundbetrieb und
Routenwechsel bleiben ohne eigenen Gerätetest ungeprüft.

Wiederverbindung nach 5 beziehungsweise 60 Sekunden, dauerhafte Lease,
Pausenregel, Aufwachen mit erhaltenem erstem Wort und Meldungsaufwachen gehören zu
DR-1119 (PR 3b: Wiederverbinden, Lease, Pausenregel und Engine-Wechsel im Sprach-Client des Open Voice Harness bauen).
WebRTC und dessen Standby-Prüfungen gehören zu
DR-1118 (WebRTC-Transport als zweiten Weg für GPT-Live im Sprach-Client des Open Voice Harness ergänzen).
Die vorhandene Last-wins-Verbindung ersetzt diese Wiederherstellungsabnahme nicht.
