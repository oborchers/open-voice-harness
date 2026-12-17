import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Archive, ArrowUp, Camera, Check, ChevronDown, ChevronRight, ChevronUp, Download, Ellipsis, FileText, Image, Inbox, KeyboardOff,
  Link, ListTree, LoaderCircle, Mic, MicOff, Moon, PanelLeft, Pencil, Phone, PhoneOff, Pin, Plus, Search, Settings,
  Square, Volume2, VolumeX, X,
} from 'lucide-react';
import { callConversation, inbox as inboxSeed, otherConversation, seed } from './data';
import type { Conversation, Item } from './data';
import { DesktopOverview, Overview } from './overview';

type Variant = 'a' | 'b' | 'c';
type Pop = { kind: 'plus' | 'model' | 'more' | 'usage'; rect: DOMRect | null } | null;
interface State {
  conversations: Conversation[];
  call: { conversation: string; base: number; since: number } | null;
  mic: boolean;
  speaker: boolean;
  blocked: boolean;
  reconnecting: boolean;
  speaking: boolean;
  view: 'call' | 'transcript';
  open: boolean;
  typing: boolean;
  pop: Pop;
  panel: 'nav' | 'inbox' | 'tasks' | null;
  inbox: typeof inboxSeed;
  entry: string | null;
  draft: string;
  image: boolean;
  textModel: string;
  textEffort: string;
  callModel: string;
  callEffort: string;
  copied: boolean;
}
const models = ['GPT-6 Luna', 'GPT-6 Sol', 'GPT-6 Terra'];
const efforts = ['Low', 'Medium', 'High'];
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** ?s=... puts the prototype into a state, so every picture and every demo can be reached directly. */
function preset(name: string | null, variant: Variant): Partial<State> {
  const call = { conversation: callConversation, base: 229, since: Date.now() };
  const live: Partial<State> = { call };
  const states: Record<string, Partial<State>> = {
    idle: {},
    live,
    speaking: { call, speaking: true },
    muted: { call, mic: false },
    'muted-speaking': { call, mic: false, speaking: true },
    blocked: { call, blocked: true },
    reconnecting: { call, reconnecting: true },
    transcript: { call, view: 'transcript' },
    open: { call, open: true },
    typing: { call, typing: true, view: 'transcript' },
    'call-image': { call, typing: true, view: 'transcript', image: true, draft: 'Passt das Regal so neben die Drehbank?' },
    elsewhere: { call, view: 'transcript' },
    plus: { pop: { kind: 'plus', rect: null } },
    model: { pop: { kind: 'model', rect: null } },
    more: { ...live, view: 'transcript', pop: { kind: 'more', rect: null } },
    usage: { ...live, view: variant === 'b' ? 'call' : 'transcript', pop: { kind: 'usage', rect: null } },
    draft: { image: true, draft: 'Hier ist ein Foto vom Regal. Passt es so neben die Drehbank, oder verdeckt es die Steckdose?' },
    nav: { ...live, view: 'transcript', panel: 'nav' },
    inbox: { panel: 'inbox' },
    tasks: { ...live, view: 'transcript', panel: 'tasks' },
  };
  return states[name ?? 'idle'] ?? {};
}

function parse() {
  const [, base = 'a', c, id] = location.pathname.split('/');
  // /a1, /a2 and /a3 place the call buttons of variant A differently on desktop. Phones stay the same.
  return { base, variant: base[0] as Variant, dock: base[1] ?? '', id: c === 'c' ? id : undefined };
}

function useProto() {
  const [route, setRoute] = useState(parse);
  const [s, setState] = useState<State>(() => ({
    conversations: seed, call: null, mic: true, speaker: true, blocked: false, reconnecting: false, speaking: false,
    view: 'call', open: false, typing: false, pop: null, panel: null, inbox: inboxSeed, entry: null, draft: '', image: false,
    textModel: 'GPT-6 Sol', textEffort: 'Medium', callModel: 'GPT-6 Luna', callEffort: 'Medium', copied: false,
    ...preset(new URLSearchParams(location.search).get('s'), parse().variant),
  }));
  const set = (patch: Partial<State>) => setState((old) => ({ ...old, ...patch }));
  useEffect(() => {
    const back = () => { setRoute(parse()); set({ pop: null, panel: null }); };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);
  const { base, variant, dock, id } = route;
  const viewed = s.conversations.find((entry) => entry.id === id);
  const here = !!s.call && s.call.conversation === id;
  /** Reading another conversation changes the address only. The call and the selection stay. */
  const open = (next: string | undefined, patch: Partial<State> = {}) => {
    history.pushState(null, '', next ? `/${base}/c/${next}` : `/${base}`);
    setRoute(parse());
    set({ pop: null, panel: null, draft: '', image: false, ...patch });
  };
  const say = (conversation: string, item: Omit<Item, 'id' | 'at'>) =>
    setState((old) => ({ ...old, conversations: old.conversations.map((entry) => entry.id === conversation
      ? { ...entry, items: [...entry.items, { ...item, id: String(Math.random()), at: '18:13' }] } : entry) }));
  const start = () => {
    const target = id && viewed ? id : otherConversation;
    if (target !== id) open(target);
    set({ call: { conversation: target, base: 0, since: Date.now() }, mic: true, speaker: true, blocked: false, reconnecting: false, speaking: false, view: 'call', open: false, typing: false });
  };
  const end = () => set({ call: null, open: false, typing: false, view: 'transcript' });
  const goToCall = () => s.call && open(s.call.conversation, { view: 'call' });
  const send = () => {
    if (!id || (!s.draft.trim() && !s.image)) return;
    say(id, { kind: 'user', text: s.draft, image: s.image });
    set({ draft: '', image: false });
    setTimeout(() => say(id, { kind: 'ovh', text: 'Auf dem Bild ist der Aufbau gut zu erkennen. Rück das Regal zehn Zentimeter nach links, dann bleibt die Steckdose frei.' }), 900);
  };
  const toggle = (kind: NonNullable<Pop>['kind']) => (event: { currentTarget: HTMLElement }) =>
    set({ pop: s.pop?.kind === kind ? null : { kind, rect: event.currentTarget.getBoundingClientRect() } });
  return { s, set, variant, dock, id, viewed, here, open, start, end, goToCall, send, toggle };
}
type Proto = ReturnType<typeof useProto>;

/* ---------- shared parts ---------- */

function Elapsed({ p }: { p: Proto }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const call = p.s.call!;
  return <span className="num">{clock(call.base + (Date.now() - call.since) / 1000)}</span>;
}

/** One sentence for the connection, the assistant and the microphone. Sound has its own button state. */
function callStatus({ s }: Proto, short: boolean) {
  if (short) {
    const tone = s.reconnecting || s.blocked || !s.mic ? 'warn' : 'live';
    return { tone, text: s.reconnecting ? 'Reconnecting…' : s.blocked ? 'Sound is off' : s.speaking ? 'Speaking' : s.mic ? 'Listening' : 'You’re muted' };
  }
  if (s.reconnecting) return { text: 'Reconnecting…', tone: 'warn' };
  if (s.blocked) return { text: s.mic ? 'Listening, sound is off' : 'Muted, sound is off', tone: 'warn' };
  if (s.speaking) return { text: s.mic ? 'Speaking' : 'Speaking, you’re muted', tone: s.mic ? 'live' : 'warn' };
  if (!s.mic) return { text: 'You’re muted', tone: 'warn' };
  return { text: 'Listening', tone: 'live' };
}
function Status({ p, short = false }: { p: Proto; short?: boolean }) {
  const { text, tone } = callStatus(p, short);
  return (
    <span className={`status ${tone}`} role="status">
      <i className={p.s.speaking && !p.s.reconnecting ? 'bars' : 'dot'} aria-hidden="true"><b /><b /><b /></i>
      <span>{text}</span>
      <Elapsed p={p} />
    </span>
  );
}

function IconBtn({ label, children, onClick, className = '', expanded }: {
  label: string; children: ReactNode; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; className?: string; expanded?: boolean;
}) {
  return <button type="button" aria-label={label} title={label} aria-expanded={expanded} className={`icon ${className}`} onClick={onClick}>{children}</button>;
}
function Big({ label, icon, tone = '', onClick, pressed, text }: {
  label: string; icon: ReactNode; tone?: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; pressed?: boolean; text: string;
}) {
  return (
    <button type="button" className={`big ${tone}`} aria-label={label} aria-pressed={pressed} onClick={onClick}>
      <span className="disc">{icon}</span>
      <span className="cap">{text}</span>
    </button>
  );
}
const MicButton = ({ p }: { p: Proto }) => (
  <Big label={p.s.mic ? 'Mute microphone' : 'Unmute microphone'} text={p.s.mic ? 'Mic' : 'Mic off'} pressed={!p.s.mic}
    tone={p.s.mic ? '' : 'off'} icon={p.s.mic ? <Mic /> : <MicOff />} onClick={() => p.set({ mic: !p.s.mic })} />
);
const SoundButton = ({ p }: { p: Proto }) => {
  const { speaker, blocked } = p.s;
  return (
    <Big label={blocked ? 'Turn sound back on' : speaker ? 'Turn sound off' : 'Turn sound on'} text={blocked ? 'Turn on' : speaker ? 'Sound' : 'Sound off'}
      pressed={!speaker || blocked} tone={blocked ? 'ask' : speaker ? '' : 'off'} icon={speaker && !blocked ? <Volume2 /> : <VolumeX />}
      onClick={() => p.set(blocked ? { blocked: false, speaker: true } : { speaker: !speaker })} />
  );
};
const EndButton = ({ p }: { p: Proto }) => <Big label="End call" text="End" tone="end" icon={<PhoneOff />} onClick={p.end} />;
const MoreButton = ({ p }: { p: Proto }) => <Big label="More call options" text="More" icon={<Ellipsis />} onClick={p.toggle('usage')} />;
const StopButton = ({ p }: { p: Proto }) =>
  p.s.speaking ? <button type="button" className="chip stop" aria-label="Stop speaking" onClick={() => p.set({ speaking: false })}><Square /> Stop</button> : null;

function Header({ p, middle }: { p: Proto; middle?: ReactNode }) {
  const { s, set } = p;
  const unread = s.inbox.filter((n) => n.unread).length;
  const panel = (name: 'inbox' | 'tasks') => () => set({ panel: s.panel === name ? null : name, pop: null });
  return (
    <header>
      <IconBtn label="Show conversations" className="nav-toggle" onClick={() => set({ panel: 'nav' })}><PanelLeft /></IconBtn>
      <div className="middle">{middle}</div>
      <button type="button" className="icon text" aria-label={`Inbox, ${unread} unread`} aria-expanded={s.panel === 'inbox'} onClick={panel('inbox')}>
        <Inbox /><span className="wide">Inbox</span>{unread > 0 && <b className="num">{unread}</b>}
      </button>
      <button type="button" className="icon text" aria-label="Tasks, 1 running" aria-expanded={s.panel === 'tasks'} onClick={panel('tasks')}>
        <ListTree /><span className="wide">Tasks</span><b className="num">1</b>
      </button>
      {p.viewed && <IconBtn label="Conversation options" expanded={s.pop?.kind === 'more'} onClick={p.toggle('more')}><Ellipsis /></IconBtn>}
    </header>
  );
}

function Transcript({ p }: { p: Proto }) {
  const box = useRef<HTMLDivElement>(null);
  const count = p.viewed?.items.length;
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const down = () => { node.scrollTop = node.scrollHeight; };
    down();
    const watch = new ResizeObserver(down);
    watch.observe(node);
    return () => watch.disconnect();
  }, [p.id, count]);
  if (!p.viewed) return <Missing p={p} />;
  const { title, started, total, cost, items } = p.viewed;
  return (
    <div className="transcript" ref={box} tabIndex={0} aria-label="Transcript">
      <div className="column" role="log">
        <div className="opening">
          <h1>{title}</h1>
          <p>{started} · {clock(total)} of calls · about ${cost}</p>
        </div>
        {items.map((item) => <Entry key={item.id} item={item} />)}
      </div>
    </div>
  );
}
function Entry({ item }: { item: Item }) {
  if (item.kind === 'tools')
    return (
      <details className="tools">
        <summary>{item.running ? <LoaderCircle className="spin" /> : <Check />}<span>{item.text}</span><ChevronRight className="turn" /></summary>
        <ul>{item.detail?.map((line) => <li key={line}>{line}</li>)}</ul>
      </details>
    );
  return (
    <article className={item.kind}>
      {item.image && <span className="shelf" role="img" aria-label="regal.png"><i /><i /><i /></span>}
      {item.text && <p>{item.text}</p>}
      <time>{item.at}</time>
    </article>
  );
}
function Missing({ p }: { p: Proto }) {
  if (!p.id)
    return (
      <div className="center">
        <h1>What can I do for you?</h1>
        <p>Call, or write a message. A tone tells you when to speak.</p>
      </div>
    );
  return (
    <div className="center">
      <h1>This conversation isn’t available</h1>
      <p>It may have been deleted, or the link is incomplete. Opening the link changed nothing{p.s.call ? ', and your call keeps running' : ''}.</p>
      <button type="button" className="pill" onClick={() => p.open(undefined)}>Start a new conversation</button>
    </div>
  );
}

function Composer({ p }: { p: Proto }) {
  const { s, set, here } = p;
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const node = field.current!;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
  }, [s.draft]);
  const toCall = here && !s.image;
  const ready = !!s.draft.trim() || s.image;
  return (
    <div className="composer">
      {s.image && (
        <div className="files"><span className="shelf small" role="img" aria-label="regal.png"><i /><i /><i /></span>
          <IconBtn label="Remove regal.png" className="remove" onClick={() => set({ image: false })}><X /></IconBtn>
          {here && <p>Images go to the text model, not into the call.</p>}
        </div>
      )}
      <textarea ref={field} rows={1} aria-label="Message" placeholder={here ? 'Write to the call' : 'Message'} value={s.draft}
        onChange={(event) => set({ draft: event.target.value })}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); p.send(); } }} />
      <div className="tools-row">
        <IconBtn label="Add files and more" expanded={s.pop?.kind === 'plus'} onClick={p.toggle('plus')}><Plus /></IconBtn>
        <button type="button" className="model" aria-label="Model and reasoning" aria-expanded={s.pop?.kind === 'model'} onClick={p.toggle('model')}>
          <span>{toCall ? `Call · ${s.callModel}` : s.textModel}</span><em>{toCall ? s.callEffort : s.textEffort}</em><ChevronDown />
        </button>
        {ready ? <IconBtn label="Send" className="send" onClick={p.send}><ArrowUp /></IconBtn>
          : !s.call && <button type="button" className="call" onClick={p.start}><Phone /> Call</button>}
      </div>
    </div>
  );
}

const shortTitle = (p: Proto) => p.s.conversations.find((c) => c.id === p.s.call?.conversation)?.title ?? '';
/** Shown only while the reader and the call are in different conversations. */
function Elsewhere({ p }: { p: Proto }) {
  return (
    <div className="elsewhere">
      <Phone aria-hidden="true" />
      <p><strong>Your call is in another conversation</strong><span>{shortTitle(p)}</span></p>
      <button type="button" className="pill" onClick={p.goToCall}>Go to call</button>
    </div>
  );
}

function Captions({ p }: { p: Proto }) {
  const items = p.s.conversations.find((c) => c.id === p.s.call?.conversation)?.items ?? [];
  const said = items.filter((i) => i.kind === 'user').at(-1);
  const answer = items.filter((i) => i.kind === 'ovh').at(-1);
  return (
    <div className="captions">
      {said && <p className="you">{said.text}</p>}
      {answer && <p className="they">{answer.text}</p>}
    </div>
  );
}

/* ---------- popovers, sheets and panels ---------- */

function Popover({ p }: { p: Proto }) {
  const { pop } = p.s;
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!pop || !node) return;
    node.showModal();
    node.focus();
    const app = document.querySelector('.app')!.getBoundingClientRect();
    const trigger = pop.rect ?? document.querySelector(`[data-pop="${pop.kind}"], [aria-expanded="true"]`)?.getBoundingClientRect();
    if (app.width >= 700 && trigger) {
      node.classList.add('anchored');
      const { width, height } = node.getBoundingClientRect();
      const above = trigger.top > app.height / 2;
      node.style.left = `${Math.max(12, Math.min(trigger.left, app.width - width - 12))}px`;
      node.style.top = `${Math.max(12, above ? trigger.top - height - 8 : trigger.bottom + 8)}px`;
    }
    return () => node.close();
  }, [pop?.kind]);
  if (!pop) return null;
  const close = () => p.set({ pop: null });
  const body = { plus: <PlusMenu p={p} />, model: <ModelMenu p={p} />, more: <MoreMenu p={p} />, usage: <Usage p={p} /> }[pop.kind];
  return (
    <dialog key={pop.kind} ref={ref} className="pop" tabIndex={-1} aria-label={{ plus: 'Add', model: 'Model and reasoning', more: 'Conversation options', usage: 'Call details' }[pop.kind]}
      onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="pop-body">{body}</div>
    </dialog>
  );
}
function Row({ icon, text, hint, onClick, checked }: { icon?: ReactNode; text: string; hint?: string; onClick?: () => void; checked?: boolean }) {
  return (
    <button type="button" className="row" aria-pressed={checked} onClick={onClick}>
      {icon}<span>{text}{hint && <small>{hint}</small>}</span>{checked && <Check className="tick" />}
    </button>
  );
}
function PlusMenu({ p }: { p: Proto }) {
  const add = () => p.set({ image: true, pop: null });
  return <>
    <Row icon={<Camera />} text="Camera" onClick={add} />
    <Row icon={<Image />} text="Photos" onClick={add} />
    <Row icon={<FileText />} text="Files" onClick={add} />
    <hr />
    <Row icon={<ListTree />} text="Give an agent a task" onClick={() => p.set({ pop: null, draft: 'Codex, bitte ' })} />
    <Row icon={<Inbox />} text="Add from inbox" onClick={() => p.set({ pop: null, panel: 'inbox' })} />
  </>;
}
function Effort({ value, pick, label }: { value: string; pick: (v: string) => void; label: string }) {
  return <div className="segments" role="group" aria-label={label}>{efforts.map((e) => <button type="button" key={e} aria-pressed={e === value} onClick={() => pick(e)}>{e}</button>)}</div>;
}
function ModelMenu({ p }: { p: Proto }) {
  const { s, set } = p;
  const [tab, setTab] = useState<'text' | 'call'>(p.here && !s.image ? 'call' : 'text');
  const text = tab === 'text';
  return <>
    <div className="segments" role="group" aria-label="Applies to">
      <button type="button" aria-pressed={text} onClick={() => setTab('text')}>Messages</button>
      <button type="button" aria-pressed={!text} onClick={() => setTab('call')}>Calls</button>
    </div>
    <div className="list">{models.map((m) => <Row key={m} text={m} {...(m === 'GPT-6 Luna' ? { hint: 'Default' } : {})} checked={(text ? s.textModel : s.callModel) === m} onClick={() => set(text ? { textModel: m } : { callModel: m })} />)}</div>
    <h3>Reasoning</h3>
    <Effort label="Reasoning" value={text ? s.textEffort : s.callEffort} pick={(v) => set(text ? { textEffort: v } : { callEffort: v })} />
    <p className="note">{text ? 'For this conversation, from the next message.' : 'From the next spoken answer.'}</p>
  </>;
}
function MoreMenu({ p }: { p: Proto }) {
  const copy = () => { void navigator.clipboard?.writeText(location.origin + location.pathname).catch(() => {}); p.set({ copied: true }); setTimeout(() => p.set({ copied: false, pop: null }), 900); };
  return <>
    <h2>{p.viewed?.title}</h2>
    <Row icon={p.s.copied ? <Check /> : <Link />} text={p.s.copied ? 'Link copied' : 'Copy link'} hint="Opens it for reading. Starts nothing." onClick={copy} />
    <Row icon={<Pencil />} text="Rename" />
    <Row icon={<Pin />} text="Pin to top" />
    <Row icon={<Download />} text="Download Markdown" />
    <Row icon={<Archive />} text="Archive" />
    <hr />
    <Row icon={<Phone />} text="Call time and cost" onClick={() => p.set({ pop: { kind: 'usage', rect: p.s.pop?.rect ?? null } })} />
    <Row icon={<Moon />} text="Switch theme" onClick={() => { const r = document.documentElement; r.dataset['theme'] = r.dataset['theme'] === 'light' ? 'dark' : 'light'; }} />
  </>;
}
function Usage({ p }: { p: Proto }) {
  const c = p.s.conversations.find((x) => x.id === p.s.call?.conversation) ?? p.viewed;
  return <>
    <dl>
      {p.s.call && <><dt>This call</dt><dd><Elapsed p={p} /></dd></>}
      <dt>All calls here</dt><dd className="num">{clock((c?.total ?? 0) + (p.s.call?.base ?? 0))}</dd>
      <dt>Estimated cost</dt><dd className="num">${c?.cost} <small>partial</small></dd>
      <dt>Context used</dt><dd className="num">20%</dd>
      {p.s.call && <><dt>Runs on</dt><dd>This browser</dd></>}
    </dl>
    <details className="breakdown"><summary>Cost breakdown<ChevronRight className="turn" /></summary>
      <dl><dt>Voice, gpt-live-1.1</dt><dd className="num">$0.21</dd><dt>Reasoning, GPT-6 Luna</dt><dd className="num">$0.03</dd><dt>Codex</dt><dd>Billed separately</dd></dl>
    </details>
    {p.s.call && <><hr /><Row icon={<Settings />} text="Microphone and speaker" hint="MacBook Pro" /></>}
  </>;
}

function NavList({ p }: { p: Proto }) {
  return <>
    <div className="nav-top"><Logo /><IconBtn label="Close conversations" className="nav-close" onClick={() => p.set({ panel: null })}><X /></IconBtn></div>
    <Row icon={<Plus />} text="New conversation" onClick={() => p.open(undefined)} />
    <Row icon={<Search />} text="Search" />
    <div className="nav-list">
      {p.s.conversations.map((c) => (
        <button type="button" key={c.id} className="nav-item" aria-current={c.id === p.id ? 'page' : undefined} title={c.title} onClick={() => p.open(c.id, { view: 'transcript' })}>
          <span>{c.title}</span>
          <small>{c.id === p.s.call?.conversation ? <em><Phone /> On call</em> : c.started}</small>
        </button>
      ))}
    </div>
    <Row icon={<Settings />} text="Settings" />
  </>;
}
function InboxPanel({ p }: { p: Proto }) {
  const [tab, setTab] = useState<'new' | 'read'>('new');
  const { s, set } = p;
  const list = s.inbox.filter((n) => (tab === 'new' ? n.unread || n.id === s.entry : !n.unread && n.id !== s.entry));
  return <>
    <div className="segments" role="group" aria-label="Show">
      <button type="button" aria-pressed={tab === 'new'} onClick={() => setTab('new')}>New {s.inbox.filter((n) => n.unread).length || ''}</button>
      <button type="button" aria-pressed={tab === 'read'} onClick={() => { setTab('read'); set({ entry: null }); }}>Read</button>
    </div>
    <div className="notes">
      {list.map((n) => (
        <article key={n.id} className={n.unread ? 'unread' : ''}>
          <button type="button" aria-expanded={s.entry === n.id} onClick={() => set({ entry: s.entry === n.id ? null : n.id, inbox: s.inbox.map((x) => (x.id === n.id ? { ...x, unread: false } : x)) })}>
            <small>{n.from} · {n.at}</small><span>{n.text}</span>
          </button>
          {s.entry === n.id && <div className="note-actions"><button type="button" className="pill" onClick={() => p.open(callConversation, { view: 'transcript' })}>Open conversation</button>
            <button type="button" className="pill" onClick={() => set({ entry: null, inbox: s.inbox.map((x) => (x.id === n.id ? { ...x, unread: true } : x)) })}>Mark as unread</button></div>}
        </article>
      ))}
      {!list.length && <p className="note">Nothing new. Earlier entries are under Read.</p>}
    </div>
  </>;
}
function TaskCard() {
  return (
    <section className="task">
      <h3>Repariere die zwei roten Tests</h3>
      <p><LoaderCircle className="spin" /> Codex · step 1 of 3</p>
      <ol><li className="now">Testlauf starten<small>bun test</small></li><li>Ursache des Fehlers finden</li><li>Korrigieren und erneut testen</li></ol>
    </section>
  );
}
function Panels({ p }: { p: Proto }) {
  const { panel } = p.s;
  if (!panel) return null;
  const close = () => p.set({ panel: null });
  return (
    <>
      <div className={`scrim for-${panel}`} onClick={close} />
      <aside className={`panel ${panel}`} aria-label={panel === 'nav' ? 'Conversations' : panel === 'inbox' ? 'Inbox' : 'Tasks'}>
        {panel === 'nav' ? <NavList p={p} /> : <>
          <div className="panel-top"><h2>{panel === 'inbox' ? 'Inbox' : 'Tasks'}</h2><IconBtn label="Close" onClick={close}><X /></IconBtn></div>
          {panel === 'inbox' ? <InboxPanel p={p} /> : <TaskCard />}
        </>}
      </aside>
    </>
  );
}
function Logo() {
  return (
    <svg viewBox="20 120 500 250" role="img" aria-label="Open Voice Harness" fill="none" strokeLinecap="round" strokeLinejoin="round" className="logo">
      <circle cx="108" cy="276" r="62" strokeWidth="38" className="ink" /><path d="M300 214 232 276 300 338" strokeWidth="38" className="acc" />
      <path d="M326 250Q338 276 326 302M352 232Q372 276 352 320" strokeWidth="14" className="acc" /><path d="M402 150V338M402 272C402 226 482 226 482 272V338" strokeWidth="38" className="ink" />
    </svg>
  );
}

/* ---------- A: one place. The call is a dock under the transcript. ---------- */

function VariantA({ p }: { p: Proto }) {
  const { s, set, here } = p;
  const away = !!s.call && !here;
  return (
    <main className={`a ${p.dock && `d${p.dock}`} ${s.call ? 'on-call' : ''} ${s.typing ? 'typing' : ''}`}>
      <Header p={p} middle={s.call && <div className="rail-status"><Status p={p} /><StopButton p={p} /></div>} />
      <Transcript p={p} />
      {away && !(p.dock === '2' && innerWidth >= 900) && <Elsewhere p={p} />}
      <div className="bottom">
        {away && p.dock === '2' && innerWidth >= 900 && <Elsewhere p={p} />}
        {(!s.call || here) && (p.viewed || !p.id) && <>
          <Composer p={p} />
          {s.call && !s.typing && <button type="button" className="write" onClick={() => set({ typing: true })}><Plus /><span>Write to the call</span></button>}
        </>}
        {s.call && (
          <section className="dock" aria-label="Call">
            <StopButton p={p} />
            <div className="dock-line"><Status p={p} short={s.typing || (innerWidth >= 900 && (p.dock === '1' || p.dock === '2'))} /></div>
            <div className="bigs">
              <MicButton p={p} /><SoundButton p={p} />
              {s.typing ? <span className="only-phone"><Big label="Hide message field" text="Done" icon={<KeyboardOff />} onClick={() => set({ typing: false })} /></span> : null}
              <span className="more" data-pop="usage"><MoreButton p={p} /></span>
              <EndButton p={p} />
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

/** Desktop position 3: one bar for the whole window. It names the conversation the call belongs to. */
function CallBar({ p }: { p: Proto }) {
  return (
    <section className="callbar" aria-label="Call">
      <div className="callbar-left">
        <Status p={p} />
        {p.here ? <span className="callbar-title">{shortTitle(p)}</span>
          : <button type="button" className="callbar-title link" onClick={p.goToCall}><span>{shortTitle(p)}</span><b>Go to call</b></button>}
      </div>
      <div className="bigs"><MicButton p={p} /><SoundButton p={p} /><span className="more" data-pop="usage"><MoreButton p={p} /></span><EndButton p={p} /></div>
      <div className="callbar-right"><StopButton p={p} /></div>
    </section>
  );
}

/* ---------- B: two views. A stage for the call, a page for the transcript. ---------- */

function VariantB({ p }: { p: Proto }) {
  const { s, set, here } = p;
  const stage = !!s.call && here && s.view === 'call';
  const tabs = s.call && (
    <div className="segments switch" role="group" aria-label="View">
      <button type="button" aria-pressed={stage} onClick={() => (here ? set({ view: 'call' }) : p.goToCall())}>Call</button>
      <button type="button" aria-pressed={!stage} onClick={() => set({ view: 'transcript' })}>Transcript</button>
    </div>
  );
  if (stage)
    return (
      <main className="b stage">
        <Header p={p} middle={tabs} />
        <div className="stage-body"><Captions p={p} /></div>
        <section className="stage-controls" aria-label="Call">
          <div className="dock-line"><Status p={p} /><StopButton p={p} /></div>
          <div className="bigs huge"><MicButton p={p} /><SoundButton p={p} /><span data-pop="usage"><MoreButton p={p} /></span><EndButton p={p} /></div>
        </section>
      </main>
    );
  return (
    <main className="b">
      <Header p={p} middle={tabs} />
      <Transcript p={p} />
      {s.call && !here && <Elsewhere p={p} />}
      <div className="bottom">
        {s.call && (
          <section className="strip" aria-label="Call">
            <StopButton p={p} />
            <MicButton p={p} />
            <button type="button" className="plain" onClick={p.goToCall} aria-label="Back to call"><Status p={p} short />{here && <span className="back">Back to call</span>}</button>
            {(s.blocked || !s.speaker) && <SoundButton p={p} />}
            <EndButton p={p} />
          </section>
        )}
        {(!s.call || here) && (p.viewed || !p.id) && <Composer p={p} />}
      </div>
    </main>
  );
}

/* ---------- C: side by side. The call is a panel, on phones a sheet. ---------- */

function CallPanel({ p }: { p: Proto }) {
  return (
    <>
      <div className="dock-line"><button type="button" className="plain" data-pop="usage" aria-label="Call details" onClick={p.toggle('usage')}><Status p={p} /><span className="details">Details</span></button><StopButton p={p} /></div>
      <Captions p={p} />
      <TaskCard />
      <div className="bigs"><MicButton p={p} /><SoundButton p={p} /><EndButton p={p} /></div>
    </>
  );
}
function VariantC({ p }: { p: Proto }) {
  const { s, set, here } = p;
  return (
    <>
      <main className="c">
        <Header p={p} />
        <Transcript p={p} />
        {s.call && !here && <Elsewhere p={p} />}
        <div className="bottom">
          {(!s.call || here) && (p.viewed || !p.id) && <Composer p={p} />}
        </div>
        {s.call && s.open && <div className="scrim sheet-scrim" onClick={() => set({ open: false })} />}
        {s.call && (
          <section className={`sheet ${s.open ? 'open' : ''}`} aria-label="Call">
            <button type="button" className="grab" aria-expanded={s.open} aria-label={s.open ? 'Show transcript' : 'Show call controls'} onClick={() => set({ open: !s.open })}>{s.open ? <ChevronDown /> : <ChevronUp />}</button>
            {s.open ? <CallPanel p={p} /> : (
              <div className="peek"><StopButton p={p} /><MicButton p={p} /><button type="button" className="plain" onClick={() => set({ open: true })}><Status p={p} short /></button><SoundButton p={p} /><EndButton p={p} /></div>
            )}
          </section>
        )}
      </main>
      {s.call && <aside className="call-panel" aria-label="Call"><CallPanel p={p} /></aside>}
    </>
  );
}

function App() {
  const p = useProto();
  useEffect(() => {
    const view = window.visualViewport;
    const fit = () => document.documentElement.style.setProperty('--vh', `${view?.height ?? innerHeight}px`);
    fit();
    view?.addEventListener('resize', fit);
    return () => view?.removeEventListener('resize', fit);
  }, []);
  const View = { a: VariantA, b: VariantB, c: VariantC }[p.variant];
  return (
    <div className="app">
      <div className="shell">
        <nav className="side" aria-label="Conversations"><NavList p={p} /></nav>
        <View p={p} />
        <Panels p={p} />
      </div>
      {p.dock === '3' && p.s.call && <CallBar p={p} />}
      <Popover p={p} />
    </div>
  );
}

const theme = new URLSearchParams(location.search).get('theme');
if (theme) document.documentElement.dataset['theme'] = theme;
createRoot(document.getElementById('root')!).render(/^\/[abc][123]?(\/|$)/.test(location.pathname) ? <App /> : location.pathname === '/a-desktop' ? <DesktopOverview /> : <Overview />);
