/** The workbench as the server has it, and the commands that change it. */
import type { CanvasCommand, CanvasItem, CanvasPart, CanvasResult } from '@ovh/core/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Ports } from '../hooks';
import type { Desk } from './desk';
import type { Point, Rect, Zone } from './bench-geometry';

const benchKey = ['canvas-places', 'bench'] as const;

/** One window of the workbench: an item itself, or a part of the question there. */
export interface BenchWindow {
  key: string;
  item: number;
  part?: string | undefined;
  /** What the item shows, and with a part the ID or name of the part. */
  ref: string;
  title: string;
  topic?: string | undefined;
  rect: Rect;
  z: number;
  zoom: number;
  /** The sender that last placed or changed it. */
  by?: string | undefined;
  /** Out of sight while feedback takes the surface. */
  hidden?: boolean | undefined;
}

/** A part that was taken off, which "Bring back" lays there again. */
export interface Away {
  item: number;
  part: string;
  title: string;
}

export interface Lying {
  windows: BenchWindow[];
  away: Away[];
  /** What the question on the workbench is: a decision ID, or a series as key#edition. */
  question: string | undefined;
  /** What that question rests on, also what is off or lies there as a thing of its own. */
  parts: string[];
}

export const windowKey = (ref: string, part = '') => (part ? `${ref} ${part}` : ref);

const isQuestion = ({ kind }: CanvasItem) => kind === 'decision' || kind === 'series';

function itemWindow(item: CanvasItem): BenchWindow | undefined {
  const view = item.views.find((one) => one.class === 'bench');
  if (view?.x === undefined || view.shelved || item.number === undefined) return;
  const { ref, title, topic, number } = item;
  const { x, y, w, h, z, zoom, by } = view;
  const rect = { x, y: y!, w: w!, h: h! };
  return { key: windowKey(ref), item: number, ref, title, topic, rect, z, zoom, by };
}

/** A part that has a number lies there as an item of its own and has its window through it. */
function partWindow(question: BenchWindow, named: CanvasPart): BenchWindow {
  const { part, title, x, y, w, h, z, zoom, by } = named;
  const key = windowKey(question.ref, part);
  return { ...question, key, part, ref: part, title, rect: { x, y, w, h }, z, zoom, by };
}

function benchOf(result: CanvasResult | undefined): Lying {
  const windows: BenchWindow[] = [];
  const away: Away[] = [];
  let question: string | undefined;
  let parts: string[] = [];
  for (const item of result?.items ?? []) {
    const own = itemWindow(item);
    if (!own) continue;
    windows.push(own);
    if (!isQuestion(item)) continue;
    question = item.ref;
    parts = (item.parts ?? []).map(({ part }) => part);
    for (const part of item.parts ?? []) {
      if (part.number !== undefined) continue;
      if (part.away) away.push({ item: own.item, part: part.part, title: part.title });
      else windows.push(partWindow(own, part));
    }
  }
  return { windows, away, question, parts };
}

type Command = Omit<CanvasCommand, 'class' | 'request_id'>;

const target = ({ item, part }: { item: number; part?: string | undefined }) => ({
  item,
  ...(part && { part }),
});

/** Sends one command for the workbench. A refused one leaves things as the server has them. */
function useCommands({ api, env }: Ports) {
  const client = useQueryClient();
  return async (command: Command) => {
    const named: CanvasCommand = { ...command, class: 'bench', request_id: env.uuid() };
    try {
      // A lost answer is asked for once more under the same key, so the command runs only once.
      await api.canvasCommand(named).catch(() => api.canvasCommand(named));
    } catch {
      // The read below shows what the server kept.
    }
    await client.invalidateQueries({ queryKey: ['canvas-places'] });
  };
}

/** The places of windows that are in the hand or wait for the server, and the shown zone. */
function useHeld() {
  const [held, setHeld] = useState<Record<string, Rect>>({});
  const hold = (key: string, rect: Rect | undefined) =>
    setHeld((all) => {
      const rest = Object.fromEntries(Object.entries(all).filter(([other]) => other !== key));
      return rect ? { ...rest, [key]: rect } : rest;
    });
  /** Lets go of a place unless the window was taken up again meanwhile. */
  const release = (key: string, rect: Rect) =>
    setHeld((all) => {
      if (all[key] !== rect) return all;
      return Object.fromEntries(Object.entries(all).filter(([other]) => other !== key));
    });
  return { held, hold, release };
}

export function useBench(ports: Ports, enabled: boolean) {
  const query = useQuery({
    queryKey: benchKey,
    queryFn: () => ports.api.canvasItems('bench'),
    enabled,
    refetchOnMount: 'always',
  });
  const send = useCommands(ports);
  const { held, hold, release } = useHeld();
  const [zone, setZone] = useState<Zone>();
  const [laying, setLaying] = useState<string>();
  /** What the user last did that can hide something, until they take it back. */
  const [done, setDone] = useState<string>();
  const lying = benchOf(query.data);
  const windows = lying.windows.map((one) => ({ ...one, rect: held[one.key] ?? one.rect }));

  /** Shows a window where it was let go while the server takes the command. */
  const apply = async (window: BenchWindow, rect: Rect, command: Command) => {
    setDone(undefined);
    hold(window.key, rect);
    await send(command);
    release(window.key, rect);
  };

  return {
    loaded: !!query.data,
    windows,
    away: lying.away,
    question: lying.question,
    parts: lying.parts,
    /** What is on its way to the workbench. */
    laying,
    /** The part of the surface that the window in the hand would fill. */
    zone,
    setZone,
    hold,
    move: (window: BenchWindow, rect: Rect) =>
      apply(window, rect, { action: 'move', ...target(window), x: rect.x, y: rect.y }),
    resize: (window: BenchWindow, rect: Rect) =>
      apply(window, rect, { action: 'resize', ...target(window), w: rect.w, h: rect.h }),
    done,
    tile: async (window: BenchWindow, rect: Rect, named: Zone) => {
      const through = apply(window, rect, { action: 'tile', ...target(window), zone: named });
      setDone(`${window.title} fills part of the surface.`);
      await through;
    },
    restore: (window: BenchWindow) =>
      void send({ action: 'tile', ...target(window), restore: true }),
    raise: (window: BenchWindow) => void send({ action: 'raise', ...target(window) }),
    close: (window: BenchWindow) => {
      setDone(`${window.title} was taken off.`);
      void send({ action: 'close', ...target(window) });
    },
    closeAll: () => {
      const [first, ...more] = windows.filter(({ part }) => !part).map(({ item }) => item);
      if (first === undefined) return;
      setDone('The workbench was cleared.');
      void send({ action: 'close', items: [first, ...more] });
    },
    bringBack: ({ item, part }: Away) => void send({ action: 'open', item, part }),
    /**
     * Lays something there, with `at` where it was let go. One that was added from the overview
     * is named, so that it can be taken back.
     */
    async lay(ref: string, at?: Point, added?: string) {
      setDone(added && `${added} was added.`);
      setLaying(ref);
      await send({ action: 'open', ref, ...at });
      setLaying(undefined);
    },
    tidy: () => {
      setDone('Tidied up.');
      void send({ action: 'tidy' });
    },
    /** Takes back the latest change, with `by` the latest of that sender. */
    undo: (by?: string) => {
      setDone(undefined);
      void send({ action: 'undo', ...(by && { by }) });
    },
  };
}
/** The workbench with the writing on it. */
export type Bench = ReturnType<typeof useBench> & { desk: Desk };
