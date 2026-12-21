# Eigentümertest: WebSocket und WebRTC hören

Dieser Ablauf gehört zu DR-1126 (WebRTC-Gerät im Browser, Standby-Anbindung und
Hörvergleich für den Sprach-Client des Open Voice Harness bauen). Fake-Tests
belegen den Softwareablauf. Nur der Eigentümer bewertet den Klang am echten Gerät.

## Gleiche Bedingungen

Die koordinierende Session baut den Client mit `bun run build` und startet zwei
getrennte Loopback-Server über den vorhandenen Secret-Provider. Als Vorlage dient
`examples/german/profile.toml`. Für beide gelten dieselbe Stimme `nuri`, derselbe
Prompt, dasselbe Modell, dieselben Silero-Schwellen und dieselben Hörsignale.
Nur `profile.live.adapters.gpt-live.transport` unterscheidet sich: `websocket` und `webrtc`.
WebRTC ist ohne diese Auswahl der Standard. Es gibt keinen Transportwechsel
innerhalb einer Sitzung.

Für diesen Test in beiden Profilen `maxSessionSeconds = 90` im jeweiligen Adapterblock,
`standbyAfterSeconds = 5` und `closeAfterSeconds = 60` setzen. Die 90 Sekunden
begrenzen die gesamte offene Anbieterzeit, einschließlich Wiederverbindungen.
Server nach der Probe beenden. Ohne Start-Tipp entsteht keine Anbietersitzung.
Keine automatische Wiederholung eines fehlgeschlagenen bezahlten Laufs.

Beide Server mit einem Befehl aus dem Repository starten. Der Prozess braucht
`OPENAI_API_KEY` in seiner Umgebung.

```sh
bun run test:webrtc-owner
```

Der Befehl baut den Browser, legt zwei isolierte Profile an und druckt beide
Loopback-Adressen. Jeder neue Start verwendet freie Ports. Die Server laufen
höchstens 20 Minuten. Strg+C beendet sie früher. Sie erlauben keine automatische
Anbieter-Erneuerung nach Fehlern. Der ausgegebene Testordner enthält
`vergleich.txt` mit „Kieselstein 731“, beide Zustandsdatenbanken und je ein
JSONL-Ereignisprotokoll. Die produktive Konfiguration bleibt unberührt.

Die kostenfreie native Browserprobe startet separat mit `bun run test:rtc-browser`.
Die gedruckte Loopback-Adresse öffnen und einmal **Run local RTC probe** tippen.
Sie verbindet zwei echte lokale Browser-Peers mit synthetischen Tönen und beendet
das Audio nach höchstens 14,5 Sekunden. In Chromium bestanden alle 15 Prüfpunkte.
Dieser Lauf benötigt keine Zugangsdaten und bewertet keinen Klang.

## Hörvergleich ohne Bildschirm während des Gesprächs

Chrome im Vordergrund lassen. Eingebautes Mikrofon und Laptop-Lautsprecher
verwenden. Lautstärke, Sitzposition, Raum und Netzwerk zwischen A und B gleich
lassen. Pro Transport genau eine kurze Sitzung starten und wieder beenden.

1. Die genannte Adresse öffnen. **Start conversation** tippen und Freigabe bestätigen.
2. Nach dem Bereitschaftssignal sagen: „Wie viel ist zwei plus zwei?“
3. Sagen: „Erkläre in mehreren Sätzen, wie ein Leuchtturm funktioniert.“
4. Zweimal während einer Antwort reinrufen: „Stopp. Bitte nur einen Satz.“
   Die Ausgabe muss lokal verstummen. Eine passende neue Antwort muss hörbar werden.
5. Eine Antwort still anhören. Unbeabsichtigte Stopps, Aussetzer und Echo zählen.
6. Sagen: „Lies vergleich.txt und nenne den Inhalt.“ Das Werkzeug muss die echte
   Datei lesen. Keine erfundene Ausführung akzeptieren.
7. Während einer Antwort eine `pause`-Meldung nach dem Rezept in
   [backchannel.md](backchannel.md#sprachrezept-für-den-eigentümertest) einliefern.
   Sie muss in einer Pause hörbar werden. Unterbrechen und einmal aussprechen lassen.
   Der Versuch endet als angenommen, sobald das Modell sie bestätigt hat und die Ausgabe zu Ende ist.
8. Nach der Antwort schweigen. WebRTC meldet Anbieter-Standby durch den Standby-Ton.
   Der Mikrofon-Track bleibt für Sprach-Wake offen. Der WebSocket-Vergleich schließt
   bei 60 Sekunden den Anbieter statt WebRTC-Standby zu behaupten.
9. Aus WebRTC-Standby sagen: „Nenne drei Farben.“ Wake-Ton, erstes Wort und Antwort
   beobachten. Einen leisen kurzen Befehl gesondert prüfen. Nach geschlossenem
   Anbieter ist der erste Befehl eventuell verloren. RTC kann den lokalen PCM-Prefix
   nicht an den frischen Sender zurückspielen.
10. **End conversation** tippen. Stille, beendeten Mikrofon-Track, geschlossenen Peer
    und AudioContext sowie Anbieter-Verbrauch prüfen. Server beenden.

## Messung und Protokoll

Gemeinsam aufgenommene Sprache und Lautsprecher erlauben akustische Messungen.
`wake.ready` misst serverseitig vom empfangenen lokalen Wake-Signal bis
`session.resumed` oder neuem Anbieter-Ready. `wake.first_output` endet beim ersten
empfangenen positiven `media_output`. Das ist eine Softwarebeobachtung mit
100-ms-Abtastung, keine akustische Millisekundenmessung. Trifft `session.resumed`
vor dem lokalen Wake-Signal ein, wird kein erfundener Nullwert erzeugt.

Das Gerät bildet die Differenz von `getStats().totalAudioEnergy` und
`totalSamplesDuration`. Die Profilwerte
`player.outputSilenceRms` (Standard 0,001) und `player.outputSilenceMs`
(Standard 600 ms) steuern `media_output.playing=false`.
Die Pausenregel verwendet diese Beobachtung. Ein gestoppter Player bleibt stumm,
bis der alte Strom die konfigurierte Stillezeit erreicht. Neue Ausgabe ohne diese Pause
kann deshalb stumm bleiben. Fehlende Energiezähler führen zu einem sichtbaren
Fehler statt einer unbelegten Standby-Meldung. Empfangsenergie belegt weder
Lautsprecherhörbarkeit noch die Zuordnung zu einer Meldung.
Siehe [MDN zu Empfangsenergie](https://developer.mozilla.org/en-US/docs/Web/API/RTCInboundRtpStreamStats/totalAudioEnergy).

`playback.diagnostic` enthält `rtcCodec` (aus dem referenzierten Codec-Bericht),
`rtcJitterMs`, `rtcConcealedSamples`, `rtcConcealmentEvents` und `rtcPacketsLost`,
sofern der Browser diese Werte liefert. Statistiken werden höchstens einmal pro
Sekunde und zusätzlich bei jedem Ausgabestatuswechsel gesendet. Zähler sind kumulativ pro Peer. Anfang,
Ende und Differenz festhalten. Verdeckte Samples ersetzen fehlendes Audio im
Empfang. Sie sind keine gerenderten OVH-Quellsamples. RTC-Quittungen enthalten
keine erfundene Quellposition und keine aus Laufzeit hochgerechneten Samples.

| Feld                                                       | Ergebnis |
| ---------------------------------------------------------- | -------- |
| Betriebssystem, Browser, Gerät, Lautstärke, Netzwerk       | offen    |
| A/B-Stimme, Prompt und Modell identisch                    | offen    |
| Klangpräferenz und Grund                                   | offen    |
| Zwei automatische Stopps und passende Folgeantwort         | offen    |
| Fehlstopps pro Minute reiner Assistentenausgabe            | offen    |
| Werkzeug und Meldung erfolgreich                           | offen    |
| Standby-Ton und Wake-Ton                                   | offen    |
| Wake bis erstes hörbares Wort, erster Befehl erhalten      | offen    |
| `wake.ready` / `wake.first_output`, Anzahl gültiger Proben | offen    |
| Codec, Jitter, Verdeckungs- und Verlustzähler              | offen    |
| Anbieter-Nutzungsquittung, aktive/Standby-Sekunden         | offen    |

## Peer allein schließen, ohne Seitenkanal

Diesen getrennten bezahlten Lauf erst nach ausdrücklicher Freigabe starten.
Er ist unabhängig vom Hörvergleich und öffnet höchstens eine Anbietersitzung:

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

| Beobachtung                                  | Ergebnis                                                   |
| -------------------------------------------- | ---------------------------------------------------------- |
| Seitenkanal getrennt                         | 2522 ms nach Beginn des Erstellungsversuchs                |
| Schließereignis während Inspektion empfangen | 3067 ms nach Beginn, Grund `remote_hangup`                 |
| Expliziter `session.close` gesendet          | nein                                                       |
| Anbieter-Verbrauch                           | 15 aktive Sekunden, 0 Standby-Sekunden                     |
| Berechnete Livekosten                        | 0,0125 USD bei 0,05 USD pro aktiver Minute                 |
| Empfangsstatistik                            | Opus, 2 ms Jitter, 0 verdeckte Samples, 0 verlorene Pakete |
| Erneute Anbindung                            | nach dem Schließereignis fehlgeschlagen                    |

Die Anbieterquittung enthält `active_seconds: 15`, `paused_seconds: 0` und
`seconds: 15`. Das ist mit der dokumentierten Initialisierung vereinbar.
`peerOnlyClosureObserved` und `closedObserved` sind wahr. In diesem einen Lauf
wurde die Schließung nach getrenntem Seitenkanal und Peer-Schließung ohne
expliziten Schließbefehl beobachtet. Daraus folgt keine allgemeine Garantie für
alle Verbindungsabbrüche. Die Kosten folgen aus dem gemeldeten Verbrauch und dem
hinterlegten aktiven Minutenpreis, nicht aus einer Rechnung. Backend-Aufrufe
waren nicht vorgesehen. Die Probe belegt weder Klangpräferenz noch akustische
Latenz oder den Eigentümer-Hörvergleich.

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

| Beobachtung                                    | Ergebnis                       |
| ---------------------------------------------- | ------------------------------ |
| Tatsächlicher Jitter-Puffer                    | 51,18 bis 51,96 ms             |
| Ziel-Jitter-Puffer                             | 37,2 bis 40 ms                 |
| Verdeckung im gemessenen Intervall             | 0 %                            |
| Paketverlust im gemessenen Intervall           | 0 %                            |
| Jitter                                         | 1 bis 2 ms                     |
| Umlaufzeit des ausgewählten Kandidatenpaars    | 131 bis 132 ms                 |
| Empfangsbitrate                                | 1183 bis 1208 Bit/s            |
| Sendebitrate bei stillem synthetischem Eingang | 0 Bit/s                        |
| ICE verbunden nach Peer-Erstellung             | 2448,9 ms                      |
| Opus, FEC, RED, transport-cc ausgehandelt      | ja, ja, nein, ja               |
| Erste Audioenergie, ERL und ERLE               | unbekannt                      |
| Anbieter-Schließung bestätigt                  | ja, `remote_hangup`            |
| Gemeldeter Verbrauch und geschätzte Livekosten | 15 aktive Sekunden, 0,0125 USD |

Die Auswertung dieser Meldungen ergibt Rot für Umlaufzeit und ICE-Aufbau,
Gelb für den Jitter-Puffer unterhalb der Referenz sowie Grün für Verdeckung
und Verlust. Die Probe belegt die Erfassung und Berichtsauswertung echter
Statistikwerte. Sie bewertet keinen Klang. Es gab keinen zweiten Lauf.
Die Schließung wurde bestätigt, Browser und Testserver wurden beendet.

Für den Funktionstest mit Sprache den obigen Hörvergleich verwenden, die
RTC-Sitzung beenden und ihren Bericht prüfen. Beim ersten gesprochenen
Anbieteroutput muss `firstAudioMs` erscheinen. Echowerte erscheinen nur,
wenn der verwendete Browser sie bereitstellt.
