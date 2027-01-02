import { PanelsTopLeft } from 'lucide-react';
import { useRef, useState } from 'react';
import { CardMenu } from './card-menu';
import type { Carry } from './use-carry';
import { cn } from '../cn';
import type { Ports } from '../hooks';
import type { Rect } from './fields';
import { questionParts } from './model';
import { Still, TextStill } from './preview';
import { useSendTo } from './send-menu';
import { called, sentLine, type Handing } from './use-handing';
import type { Tile } from './tiles';
import { useDrag } from './use-drag';

export interface WindowViewProps {
  ports: Ports;
  tile: Tile;
  rect: Rect;
  /** More than one sender brought what lies here, so each window names its own. */
  signed: boolean;
  /** How much larger than close by it draws what it holds. */
  zoom: number;
  /** Out of sight, beside the part that fills the stage. */
  gone: boolean;
  /** Called when the window was dragged and let go this far away. Absent where it has no other. */
  drop: ((dx: number, dy: number) => void) | undefined;
  open: () => void;
  /** Takes the window to the workbench, and adds it there without a drag. */
  carry: Carry;
  lay: () => void;
  /** It lies on the workbench. */
  lying: boolean;
  handing: Handing;
}

const label = ({ number, title, topic, waiting }: Tile, sent: string | undefined) =>
  [number && `No. ${number}`, topic, title, waiting > 0 && 'waits for you', sent]
    .filter(Boolean)
    .join(', ');

/** Lays the content out smaller and draws it larger, which every engine does alike. */
const zoomed = (zoom: number) => ({
  width: `${100 / zoom}%`,
  height: `${100 / zoom}%`,
  transform: `scale(${zoom})`,
});

/**
 * A drag moves the window with the pointer; letting go says how far it went. Taken out of the
 * overview it goes back to its place and is carried to the workbench.
 */
function useWindowDrag({ tile, drop, carry }: Pick<WindowViewProps, 'tile' | 'drop' | 'carry'>) {
  const [moved, setMoved] = useState<{ x: number; y: number }>();
  const last = useRef({ x: 0, y: 0, at: { x: 0, y: 0 } });
  const dragged = useRef(false);
  const press = useDrag({
    start: () => {
      dragged.current = true;
      setMoved({ x: 0, y: 0 });
    },
    move: (x, y, at) => {
      last.current = { x, y, at };
      setMoved(carry.move(tile, at) ? { x: 0, y: 0 } : { x, y });
    },
    cancel: () => {
      setMoved(undefined);
      carry.cancel();
    },
    drop: () => {
      setMoved(undefined);
      const { x, y, at } = last.current;
      if (!carry.drop(tile, at)) drop?.(x, y);
    },
  });
  return {
    moved,
    onPointerDown: (event: Parameters<typeof press>[0]) => {
      dragged.current = false;
      press(event);
    },
    /** The click that ends a drag opens nothing. A key, which has no pointer, always does. */
    clicked: ({ detail }: { detail: number }) => detail === 0 || !dragged.current,
  };
}

/**
 * The line of the head: the number, what the window is of and until when. A question names its
 * topic, everything else itself and beside that its topic.
 */
function Head({ tile, signed, lying }: Pick<WindowViewProps, 'tile' | 'signed' | 'lying'>) {
  const { number, kind, title, topic, note, sender, more, late } = tile;
  const question = kind === 'question';
  const aside = note ?? (question ? signed && sender : topic);
  return (
    <div className="win-head">
      {number && <span className="win-number">{number}</span>}
      <span className="win-name">{question ? topic || sender : title}</span>
      {!question && note && topic && <span className="win-topic">{topic}</span>}
      {!!more && <span className="win-more">+{more} more</span>}
      <span className={cn('win-note', question && note && 'win-due', late && 'win-late')}>
        {aside}
      </span>
      {lying && <PanelsTopLeft className="win-lying" aria-label="On the workbench" />}
    </div>
  );
}

/**
 * What is recommended, and without that what there is to choose. It is said, not offered: nothing
 * is chosen from afar.
 */
function Choices({ options }: { options: NonNullable<Tile['options']> }) {
  const found = options.find(({ recommended }) => recommended);
  if (found)
    return (
      <p className="win-pick">
        Recommended: <strong>{found.label}</strong>
      </p>
    );
  return <p className="win-choices">{options.map(({ label: name }) => name).join(' · ')}</p>;
}

/** The question itself and what is recommended. */
function Words({ tile }: { tile: Tile }) {
  const { title, recommendation, options } = tile;
  const { lead, rest } = questionParts(title);
  return (
    <>
      <p className="win-question">{lead}</p>
      {rest && <p className="win-rest">{rest}</p>}
      {recommendation && <p className="win-advice">{recommendation}</p>}
      {!!options?.length && <Choices options={options} />}
    </>
  );
}

/** What the window shows below its words. */
function Basis({ ports, tile }: Pick<WindowViewProps, 'ports' | 'tile'>) {
  const { refs, facts, text } = tile.basis;
  if (tile.kind === 'sheet' && text)
    return (
      <div className="win-shown">
        <TextStill text={text} />
      </div>
    );
  return (
    <>
      {facts && (
        <dl className="win-facts">
          {facts.map(({ label: name, value }) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!refs.length && (
        <div className="win-shown">
          {refs.slice(0, 2).map((id) => (
            <Still key={id} ports={ports} id={id} />
          ))}
        </div>
      )}
      {!refs.length && text && (
        <div className="win-shown">
          <TextStill text={text} />
        </div>
      )}
    </>
  );
}

/**
 * One thing seen from afar, as a window that shows what it holds. Nothing in it can be used; a
 * press anywhere opens its card.
 */
export function WindowView(props: WindowViewProps) {
  const { ports, tile, rect, signed, zoom, gone, open, lay, lying, handing } = props;
  const sending = useSendTo(handing.thing(tile.id), handing);
  const sent = tile.sent && sentLine(tile.sent, called(handing.recipients, tile.sent.to));
  const { moved, onPointerDown, clicked } = useWindowDrag(props);
  const menu = [
    [
      { label: 'Open', run: open },
      { label: 'Add to workbench', run: lay },
    ],
  ];
  const { x, y, w: width, h: height } = rect;
  const window = (
    <div
      className={cn('win', moved && 'win-held')}
      data-window={tile.kind}
      data-waiting={tile.waiting > 0 || undefined}
      data-gone={gone || undefined}
      inert={gone}
      style={{ left: x + (moved?.x ?? 0), top: y + (moved?.y ?? 0), width, height }}
    >
      <div className="win-content" style={zoomed(zoom)} inert aria-hidden="true">
        <Head tile={tile} signed={signed} lying={lying} />
        <div className="win-body">
          {tile.kind === 'question' && <Words tile={tile} />}
          <Basis ports={ports} tile={tile} />
        </div>
        {sent && <p className="win-sent">{sent}</p>}
      </div>
      <CardMenu groups={menu} more={sending.more} bare>
        <button
          type="button"
          className="win-press"
          data-tile={tile.id}
          aria-label={label(tile, sent)}
          onPointerDown={onPointerDown}
          onClick={(event) => clicked(event) && open()}
        />
      </CardMenu>
    </div>
  );
  return (
    <>
      {window}
      {sending.dialog}
    </>
  );
}
