/** What lies on the workbench beside the question, the free surface itself and the shown zone. */
import type { Ports } from '../hooks';
import { BenchContent } from './bench-content';
import { benchEntries, raiseOnPress, WindowFoot, WindowHead } from './bench-chrome';
import { placeStyle, zoneRects } from './bench-geometry';
import { CardMenu } from './card-menu';
import { useSendTo } from './send-menu';
import { called, sentLine, type Handing } from './use-handing';
import type { Bench, BenchWindow } from './use-bench';

interface ThingProps {
  ports: Ports;
  bench: Bench;
  window: BenchWindow;
  inCall: boolean;
  handing: Handing;
}

/** A thing that lies there by itself: its number and name, and what it holds. */
function Thing({ ports, bench, window, inCall, handing }: ThingProps) {
  const { item, title, topic, ref, rect, z, zoom } = window;
  const held = handing.thing(ref);
  const sending = useSendTo(held, handing);
  const sent = held?.sent && sentLine(held.sent, called(handing.recipients, held.sent.to));
  return (
    <article
      aria-label={title}
      className="bench-piece"
      data-pinned=""
      data-thing={item}
      style={{ ...placeStyle(rect), zIndex: z + 1 }}
      onPointerDownCapture={raiseOnPress({ bench, window })}
    >
      <WindowHead
        bench={bench}
        window={window}
        name={title}
        more={sending.more}
        className="bench-head"
      >
        <span className="win-number">{item}</span>
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h3>
        {topic && <span className="truncate text-sm text-muted">{topic}</span>}
      </WindowHead>
      <div className="bench-body" style={zoom === 100 ? undefined : { zoom: zoom / 100 }}>
        <section className="bench-content">
          <BenchContent ports={ports} id={ref} inCall={inCall} />
        </section>
      </div>
      {sent && <p className="win-sent">{sent}</p>}
      <WindowFoot bench={bench} window={window} />
      {sending.dialog}
    </article>
  );
}

/** The part of the surface that the window in the hand would fill. */
function Zone({ bench }: { bench: Bench }) {
  const rect = bench.zone && zoneRects[bench.zone];
  return rect ? (
    <div
      className="bench-zone"
      data-zone={bench.zone}
      style={placeStyle(rect)}
      aria-hidden="true"
    />
  ) : null;
}

/** The free surface. A right click there tidies, takes back and brings back. */
function Ground({ bench }: { bench: Bench }) {
  const [first, ...more] = benchEntries(bench);
  const clear = { label: 'Clear the workbench', run: bench.closeAll };
  return (
    <CardMenu groups={[first!, ...more, bench.windows.length ? [clear] : []]}>
      <div className="bench-ground" data-ground="" tabIndex={0} aria-label="Workbench surface">
        {bench.loaded && !bench.windows.length && (
          <p className="bench-empty">
            <strong>The workbench is clear.</strong>
            Drag things from the overview onto “Workbench”, or drop files here.
          </p>
        )}
      </div>
    </CardMenu>
  );
}

/** Everything on the surface but the question, which the card draws. */
export function BenchThings({
  ports,
  bench,
  inCall,
  handing,
}: {
  ports: Ports;
  bench: Bench;
  inCall: boolean;
  handing: Handing;
}) {
  const things = bench.windows.filter(({ part, ref }) => !part && ref !== bench.question);
  return (
    <>
      <Ground bench={bench} />
      {things.map((window) => (
        <Thing key={window.key} {...{ ports, bench, window, inCall, handing }} />
      ))}
      <Zone bench={bench} />
    </>
  );
}
