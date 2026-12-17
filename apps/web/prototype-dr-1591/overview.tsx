import { useState } from 'react';
import { callConversation, otherConversation } from './data';

const variants = [
  ['a', 'A: Dock', 'Ein Ort. Der Verlauf bleibt immer stehen, der Anruf liegt als große Tastenreihe darunter. Es gibt keinen Vollbildmodus mehr.'],
  ['b', 'B: Bühne', 'Zwei Ansichten wie bei Google Meet. Oben wechselst du zwischen Anruf und Verlauf, der Anruf zeigt Untertitel und die größten Tasten.'],
  ['c', 'C: Blatt', 'Nebeneinander. Am Rechner ist der Anruf eine feste Spalte, am Telefon ein Blatt, das du hochziehst.'],
] as const;
const states = [
  ['idle', 'Ohne Anruf'], ['live', 'Anruf'], ['muted-speaking', 'Stumm, Antwort läuft'], ['blocked', 'Ton angehalten'], ['reconnecting', 'Verbindung weg'],
  ['transcript', 'Verlauf im Anruf'], ['open', 'Blatt offen (C)'], ['typing', 'Schreiben im Anruf'], ['call-image', 'Bild im Anruf'], ['elsewhere', 'Anderes Gespräch'], ['draft', 'Bild und Text'],
  ['plus', 'Plus-Menü'], ['model', 'Modellwahl'], ['usage', 'Zeit und Kosten'], ['inbox', 'Posteingang'], ['tasks', 'Aufgaben'], ['unknown', 'Unbekannter Link'], ['home', 'Start'],
] as const;
const sizes = { iPhone: [390, 844], Tastatur: [390, 420], 'Kleine Höhe': [390, 664], Querformat: [844, 390], Desktop: [1440, 900] } as const;

export const path = (variant: string, state: string) =>
  state === 'home' ? `/${variant}`
    : `/${variant}/c/${state === 'elsewhere' ? otherConversation : state === 'unknown' ? 'conv_unbekannt' : callConversation}?s=${state === 'unknown' ? 'live' : state}`;

export function Overview() {
  const [state, setState] = useState<string>('live');
  const [size, setSize] = useState<keyof typeof sizes>('iPhone');
  const [width, height] = sizes[size];
  const scale = size === 'Desktop' ? 0.8 : size === 'Querformat' ? 1 : 0.9;
  const stack = width > 600;
  return (
    <div className="overview">
      <h1>Open Voice Harness: drei Varianten für Anruf und Mobilmodus</h1>
      <p>Alle Rahmen sind bedienbar. Wähle oben Zustand und Bildschirmgröße. Daten und Anrufe sind erfunden, es entstehen keine Kosten.</p>
      <div className="bar">
        <div className="segments" role="group" aria-label="Größe">{(Object.keys(sizes) as (keyof typeof sizes)[]).map((name) => <button type="button" key={name} aria-pressed={name === size} onClick={() => setSize(name)}>{name}</button>)}</div>
        <div className="segments" role="group" aria-label="Zustand">{states.map(([id, label]) => <button type="button" key={id} aria-pressed={id === state} onClick={() => setState(id)}>{label}</button>)}</div>
      </div>
      <div className={`frames ${stack ? 'stack' : ''}`}>
        {variants.map(([id, name, text]) => (
          <section key={id}>
            <h2>{name}</h2><p>{text}</p>
            <a href={path(id, state)} target="_blank" rel="noreferrer">Einzeln öffnen</a>
            <div style={{ height: height * scale + 16 }}><iframe key={`${state}${size}`} title={name} className="frame" src={path(id, state)} style={{ width, height, transform: `scale(${scale})` }} /></div>
          </section>
        ))}
      </div>
    </div>
  );
}
