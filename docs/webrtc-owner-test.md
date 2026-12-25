# WebRTC-Anbieterproben

Fake-Tests belegen den Softwareablauf. Diese Proben halten fest, was beim
Anbieter selbst gemessen wurde. Sie gehören zu DR-1126 (WebRTC-Gerät im Browser,
Standby-Anbindung und Hörvergleich für den Sprach-Client des Open Voice Harness
bauen).

Die kostenfreie native Browserprobe startet mit `bun run test:rtc-browser`.
Die gedruckte Loopback-Adresse öffnen und einmal **Run local RTC probe** tippen.
Sie verbindet zwei echte lokale Browser-Peers mit synthetischen Tönen und beendet
das Audio nach höchstens 14,5 Sekunden. In Chromium bestanden alle 15 Prüfpunkte.
Dieser Lauf benötigt keine Zugangsdaten und bewertet keinen Klang.

## Peer allein schließen, ohne Seitenkanal

Diesen bezahlten Lauf erst nach ausdrücklicher Freigabe starten.
Er öffnet höchstens eine Anbietersitzung:

```sh
bun run test:webrtc-billing
```

Die gedruckte Loopback-Adresse in Chrome öffnen und genau einmal
**Run one paid closure probe** drücken. Das Skript verwendet einen stillen
synthetischen Mikrofon-Track, Modell `gpt-live-1.1` und Stimme `nuri`.
Es speist keine Nutzersprache ein und ruft keine Werkzeuge auf.

Die lokale Medienverbindung endet spätestens nach 25 Sekunden ab dem Klick.
Spätestens 25 Sekunden nach dem Erstellungsversuch beginnt der Server die
Finalisierung. Ausstehende HTTP-/Attach-Zeitlimits und die begrenzten
Close-only-Versuche können danach noch rund 40 Sekunden beanspruchen.
Das Browserfenster bis zum Ergebnis offen lassen, höchstens 70 Sekunden für den
Gesamtlauf einplanen. Der wartende Server endet nach drei Minuten automatisch.
Bei einem Fehler keine automatische zweite Probe starten.

**Kostenschätzung:** Bei den im Repository dokumentierten aktiven 0,05 USD pro
Minute sind etwa 0,013 bis 0,025 USD Live zu erwarten. Für 70 Sekunden einschließlich
Finalisierung ergeben sich rund 0,058 USD, gerundet 0,06 USD. Die dokumentierten
15 Sekunden Initialisierung sind auf die Laufzeit angerechnet. Backend-Aufrufe
sind nicht vorgesehen. Diese Rechnung ist keine Anbieterquittung und bei einer
unbestätigten Schließung keine zugesicherte Rechnungsobergrenze.

Der automatische Ablauf:

1. Er erstellt und verbindet einen echten RTC-Peer mit dem Anbieter. Der normale
   OVH-Wiederverbindungsautomat ist in dieser isolierten Probe nicht aktiv.
2. Nach bestätigter Medienverbindung trennt er den Seitenkanal und schließt
   unmittelbar danach ausschließlich die Browser-PeerConnection.
3. Nach 500 ms hängt er den vorhandenen Seitenkanal erneut an und beobachtet ihn
   750 ms. `peerOnlyClosureObserved` bedeutet, dass bereits vor einem expliziten
   Schließbefehl ein `session.closed` beobachtet wurde. Es behauptet keine allgemeine
   Abrechnungsgarantie und beweist allein keine Ursache.
4. Fehlt diese Beobachtung, sendet er `session.close`. Bleibt die Bestätigung aus,
   folgen nur die begrenzten Close-only-Versuche des bestehenden Adapters. Es wird
   keine neue Anbietersitzung erstellt.
5. Er speichert Zeitpunkte, Ereignistypen, Schließgrund und Anbieter-Verbrauch im
   gedruckten `result.json`. `cost.reportedSeconds` verwendet den höchsten
   kumulativen `usage.seconds`-Wert. `cost.estimatedLiveUsd` berechnet daraus
   die aktiven Livekosten mit 0,05 USD pro Minute. Ohne Verbrauchsquittung
   bleiben Sekunden und Kosten `null`, nicht null Dollar. SDP, Schlüssel und Anbieter-Sitzungskennung werden
   nicht ausgegeben. `closedObserved=false` bedeutet unbestätigte Finalisierung
   und muss der koordinierenden Session gemeldet werden.

Eine erst beim expliziten Schließen erhaltene Nutzungsquittung beweist nicht,
wann die Abrechnung zuvor endete. Dafür ist ein unabhängiger Anbieterbeleg nötig.
Der Befund bleibt gegebenenfalls ausdrücklich unbestätigt.

## Gemessene Einzelprobe

Die ausdrücklich freigegebene Einzelprobe wurde genau einmal auf Commit
`05af83808840fe3ab49d81c02fe68b2613fb109a` ausgeführt. Sie nutzte einen stillen
synthetischen Mikrofon-Track, `gpt-live-1.1` und `nuri`.

| Beobachtung | Ergebnis |
| --- | --- |
| Seitenkanal getrennt | 2522 ms nach Beginn des Erstellungsversuchs |
| Schließereignis während Inspektion empfangen | 3067 ms nach Beginn, Grund `remote_hangup` |
| Expliziter `session.close` gesendet | nein |
| Anbieter-Verbrauch | 15 aktive Sekunden, 0 Standby-Sekunden |
| Berechnete Livekosten | 0,0125 USD bei 0,05 USD pro aktiver Minute |
| Empfangsstatistik | Opus, 2 ms Jitter, 0 verdeckte Samples, 0 verlorene Pakete |
| Erneute Anbindung | nach dem Schließereignis fehlgeschlagen |

Die Anbieterquittung enthält `active_seconds: 15`, `paused_seconds: 0` und
`seconds: 15`. Das ist mit der dokumentierten Initialisierung vereinbar.
`peerOnlyClosureObserved` und `closedObserved` sind wahr. In diesem einen Lauf
wurde die Schließung nach getrenntem Seitenkanal und Peer-Schließung ohne
expliziten Schließbefehl beobachtet. Daraus folgt keine allgemeine Garantie für
alle Verbindungsabbrüche. Die Kosten folgen aus dem gemeldeten Verbrauch und dem
hinterlegten aktiven Minutenpreis, nicht aus einer Rechnung. Backend-Aufrufe
waren nicht vorgesehen. Die Probe belegt weder Klangpräferenz noch akustische
Latenz.

Die [neutralen Ereignisauszüge](webrtc-billing-evidence.json) enthalten relative
Zeitpunkte und den Verbrauch. Schlüssel, SDP und Anbieter-Sitzungskennung fehlen.
Der Testserver und die PeerConnection sind beendet. Es gab keinen zweiten Lauf.

## WebRTC-Metrikblock im Sitzungsbericht

Der Browser sendet während jeder RTC-Sitzung höchstens einmal pro Sekunde
`webrtc_stats`. Nach dem Beenden zeigt `ovh report` den Block `WebRTC` mit
Minimum, Mittelwert, Maximum und Ampel. `--json` liefert ihn unter `webrtc`.
Profilreferenzen tragen den Vermerk „Referenz, nicht selbst gemessen“.
Ausreißer stehen mit Uhrzeit, Ereignisnummer und Verbindungsgeneration im
Bericht. Ein roter Einzelwert bleibt auch nach einer Erholung sichtbar.
Fehlende Browserwerte bleiben unbekannt. Die erste Audioenergie ist keine
Messung des hörbaren Lautsprecherbeginns.

Die einmalige stille Anbieterprobe auf `f510139` lieferte fünf echte
Browsermeldungen. Die [neutralen Statistikwerte](webrtc-metrics-evidence.json)
enthalten keine SDP-Daten, Adressen oder Anbieterkennung.

| Beobachtung | Ergebnis |
| --- | --- |
| Tatsächlicher Jitter-Puffer | 51,18 bis 51,96 ms |
| Ziel-Jitter-Puffer | 37,2 bis 40 ms |
| Verdeckung im gemessenen Intervall | 0 % |
| Paketverlust im gemessenen Intervall | 0 % |
| Jitter | 1 bis 2 ms |
| Umlaufzeit des ausgewählten Kandidatenpaars | 131 bis 132 ms |
| Empfangsbitrate | 1183 bis 1208 Bit/s |
| Sendebitrate bei stillem synthetischem Eingang | 0 Bit/s |
| ICE verbunden nach Peer-Erstellung | 2448,9 ms |
| Opus, FEC, RED, transport-cc ausgehandelt | ja, ja, nein, ja |
| Erste Audioenergie, ERL und ERLE | unbekannt |
| Anbieter-Schließung bestätigt | ja, `remote_hangup` |
| Gemeldeter Verbrauch und geschätzte Livekosten | 15 aktive Sekunden, 0,0125 USD |

Die Auswertung dieser Meldungen ergibt Rot für Umlaufzeit und ICE-Aufbau,
Gelb für den Jitter-Puffer unterhalb der Referenz sowie Grün für Verdeckung
und Verlust. Die Probe belegt die Erfassung und Berichtsauswertung echter
Statistikwerte. Sie bewertet keinen Klang. Es gab keinen zweiten Lauf.
Die Schließung wurde bestätigt, Browser und Testserver wurden beendet.

Für den Funktionstest mit Sprache eine normale Sitzung führen, sie beenden
und ihren Bericht prüfen. Beim ersten gesprochenen
Anbieteroutput muss `firstAudioMs` erscheinen. Echowerte erscheinen nur,
wenn der verwendete Browser sie bereitstellt.
