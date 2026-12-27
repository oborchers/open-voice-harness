import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import type { Steps } from '@ovh/core/contracts';
import { cn } from './cn';
import {
  diagramArrows,
  diagramRows,
  routeArrows,
  skipsRows,
  stepState,
  type Arrow,
  type Box,
} from './steps-layout';

/** From this width on three nodes stand side by side and arrows can carry their names. */
const wide = 480;

interface Measure {
  width: number;
  height: number;
  boxes: Map<string, Box>;
}

function measured(map: HTMLElement, rows: string[][]): Measure {
  const boxes = new Map<string, Box>();
  for (const [row, ids] of rows.entries())
    for (const [column, id] of ids.entries()) {
      const node = map.querySelector<HTMLElement>(`[data-node="${id}"]`)!;
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = node;
      boxes.set(id, { x, y, width, height, row, column });
    }
  return { width: map.clientWidth, height: map.clientHeight, boxes };
}

/** The nodes are laid out by the page, so names can wrap. The arrows follow their boxes. */
function useMeasure(map: RefObject<HTMLDivElement | null>, rows: string[][]) {
  const [size, setSize] = useState<Measure>({ width: 0, height: 0, boxes: new Map() });
  const [resized, setResized] = useState(0);
  useEffect(() => {
    const view = map.current?.ownerDocument.defaultView;
    if (!view?.ResizeObserver) return;
    const watch = new view.ResizeObserver(() => setResized((count) => count + 1));
    watch.observe(map.current!);
    return () => watch.disconnect();
  }, [map]);
  useLayoutEffect(() => {
    const next = measured(map.current!, rows);
    const same = JSON.stringify([next.width, next.height, [...next.boxes]]);
    setSize((now) =>
      JSON.stringify([now.width, now.height, [...now.boxes]]) === same ? now : next,
    );
  }, [map, rows, resized]);
  return size;
}

interface Drawn extends Arrow {
  key: string;
  /** Its place among the arrows of this step, from 1. Zero is an arrow of an earlier step. */
  number: number;
  label: string | undefined;
  off: boolean;
}

function Lines({ drawn, size }: { drawn: Drawn[]; size: Measure }) {
  return (
    <svg width={size.width} height={size.height} className="steps-lines">
      <defs>
        {['quiet', 'lit'].map((tone) => (
          <marker
            key={tone}
            id={`steps-${tone}`}
            viewBox="0 0 8 8"
            refX="6"
            refY="4"
            markerWidth="8"
            markerHeight="8"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0 0L8 4L0 8z" className={`steps-head is-${tone}`} />
          </marker>
        ))}
      </defs>
      {drawn.map(({ key, path, number, off }) => (
        <path
          key={key}
          d={path}
          data-arrow={key}
          className={cn('steps-line', number > 0 && 'is-lit', off && 'is-off')}
          markerEnd={`url(#steps-${number > 0 ? 'lit' : 'quiet'})`}
        />
      ))}
    </svg>
  );
}

/** A mark near an edge of the picture grows inward, so a long name is not cut off. */
function placeAt({ x, y }: Arrow['middle'], width: number): CSSProperties {
  if (x < width / 4) return { left: Math.max(0, x - 10), top: y, translate: '0 -50%' };
  if (x > (width * 3) / 4)
    return { left: Math.min(width, x + 10), top: y, translate: '-100% -50%' };
  return { left: x, top: y };
}

/** Numbers where a step has several arrows, names where there is room for them. */
function Marks({
  drawn,
  several,
  names,
  width,
}: {
  drawn: Drawn[];
  several: boolean;
  names: boolean;
  width: number;
}) {
  return drawn
    .filter(({ number, label }) => number > 0 && (several || (names && label)))
    .map(({ key, middle, number, label }) => (
      <span key={key} className="steps-mark" style={placeAt(middle, width)}>
        {several && <b>{number}</b>}
        {names && label}
      </span>
    ));
}

/** A dot runs along every arrow of the step, one after the other. */
function Dots({ drawn, play }: { drawn: Drawn[]; play: string }) {
  return drawn
    .filter(({ number }) => number > 0)
    .sort((a, b) => a.number - b.number)
    .map(({ key, path, number }) => (
      <span
        key={`${play}:${key}`}
        className="steps-dot"
        style={{ offsetPath: `path('${path}')`, animationDelay: `${(number - 1) * 1.1}s` }}
      />
    ));
}

/**
 * Brings the lit nodes into view after a tap on this screen or a sender's request. A step that
 * another screen tapped leaves the reading place, and so does a text that merely opens.
 */
function useShowLit(map: RefObject<HTMLDivElement | null>, follow: string) {
  const last = useRef(follow);
  useEffect(() => {
    if (last.current === follow) return;
    last.current = follow;
    const lit = map.current?.querySelectorAll('[data-on]') ?? [];
    for (const node of [...lit].reverse()) node.scrollIntoView({ block: 'nearest' });
  }, [map, follow]);
}

function useDrawn(diagram: Steps, at: number, roomy: boolean) {
  const map = useRef<HTMLDivElement>(null);
  const arrows = diagramArrows(diagram);
  const [perRow, setPerRow] = useState(2);
  const ids = diagram.nodes.map(({ id }) => id);
  const rows = diagramRows(ids, arrows, perRow);
  const gap = roomy ? 64 : 40;
  const size = useMeasure(map, rows);
  if (size.width && perRow !== (size.width >= wide ? 3 : 2)) setPerRow(size.width >= wide ? 3 : 2);
  const state = stepState(diagram, at);
  const flows = diagram.steps[at]!.flows;
  const routes = routeArrows(arrows, size.boxes, { width: size.width, gap });
  const drawn = arrows
    .flatMap(({ key, from, to }): Drawn[] => {
      const route = routes.get(key);
      if (!route || !state.arrows.has(key)) return [];
      const number = flows.findIndex((flow) => flow.key === key) + 1;
      const off = state.off.has(from) || state.off.has(to);
      return [{ ...route, key, number, label: flows[number - 1]?.label, off }];
    })
    // A lit arrow lies over the others.
    .sort((a, b) => Math.sign(a.number) - Math.sign(b.number));
  const edged = arrows.some((arrow) => skipsRows(rows, arrow));
  return { map, rows, gap, size, state, drawn, edged, several: flows.length > 1 };
}

/**
 * The picture of one step. Every node has its place from the first step on, so none jumps when
 * it appears. A screen reader gets the same as words instead.
 */
export function StepsPicture({
  diagram,
  at,
  play,
  follow,
  names,
  roomy = false,
}: {
  diagram: Steps;
  at: number;
  /** Changes when the step is to run again. */
  play: string;
  /** Changes when the lit nodes are to come into view. */
  follow: string;
  names: boolean;
  roomy?: boolean;
}) {
  const { map, rows, gap, size, state, drawn, edged, several } = useDrawn(diagram, at, roomy);
  useShowLit(map, follow);
  const label = new Map(diagram.nodes.map(({ id, name }) => [id, name]));
  const named = names && size.width >= wide;
  return (
    <div
      ref={map}
      aria-hidden="true"
      className={cn('steps-map', roomy && 'is-roomy', edged && 'is-edged', named && 'is-named')}
      style={{ '--steps-gap': `${gap}px` } as CSSProperties}
    >
      <Lines drawn={drawn} size={size} />
      {rows.map((row) => (
        <div key={row.join()} className="steps-row">
          {row.map((id) => (
            <div
              key={state.fresh.has(id) ? `${id}:${play}` : id}
              data-node={id}
              data-on={state.on.has(id) || undefined}
              data-off={state.off.has(id) || undefined}
              data-fresh={state.fresh.has(id) || undefined}
              data-hidden={!state.appeared.has(id) || undefined}
              className="steps-node"
            >
              {label.get(id)}
            </div>
          ))}
        </div>
      ))}
      <Dots drawn={drawn} play={play} />
      <Marks drawn={drawn} several={several} names={named} width={size.width} />
    </div>
  );
}
