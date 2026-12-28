/**
 * The browsers of every test, screenshot and probe: nothing they play reaches a speaker. Import
 * `chromium` and `webkit` from here. The lint rule rejects those of 'playwright'.
 */
import { chromium, webkit, type BrowserType } from 'playwright';

export { chromium, webkit };

/** Runs in every page. A speech voice belongs to the system, which no browser switch reaches. */
function silenceSpeech() {
  if (!('speechSynthesis' in window)) return;
  const speak = Object.getOwnPropertyDescriptor(SpeechSynthesis.prototype, 'speak')!
    .value as SpeechSynthesis['speak'];
  SpeechSynthesis.prototype.speak = function (utterance) {
    utterance.volume = 0;
    speak.call(this, utterance);
  };
}

/** Runs in every WebKit page, which has no mute switch. The page still reads what it set. */
function silenceOutput() {
  const method = (owner: object, name: string) =>
    Object.getOwnPropertyDescriptor(owner, name)!.value as (...values: unknown[]) => unknown;

  // Web Audio: whatever is on its way to a speaker passes a gain of zero first.
  const connect = method(AudioNode.prototype, 'connect');
  const silencers = new WeakMap<AudioDestinationNode, GainNode>();
  AudioNode.prototype.connect = function (this: AudioNode, ...route: unknown[]) {
    const [target, ...ports] = route;
    if (!(target instanceof AudioDestinationNode)) return connect.apply(this, route);
    let silencer = silencers.get(target);
    if (!silencer) {
      silencer = target.context.createGain();
      silencer.gain.value = 0;
      connect.call(silencer, target);
      silencers.set(target, silencer);
    }
    connect.call(this, silencer, ...ports);
    return target;
  } as AudioNode['connect'];

  // Media elements: the element itself stays muted, whatever the page asks for.
  const muted = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!;
  const asked = new WeakMap<HTMLMediaElement, boolean>();
  const hush = (element: unknown) => {
    if (element instanceof HTMLMediaElement) muted.set!.call(element, true);
  };
  Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
    ...muted,
    get(this: HTMLMediaElement) {
      return asked.get(this) ?? this.defaultMuted;
    },
    set(this: HTMLMediaElement, value: boolean) {
      asked.set(this, Boolean(value));
      hush(this);
    },
  });
  // A detached element with `autoplay` starts without a call and without an event in the document.
  const create = method(Document.prototype, 'createElement');
  Document.prototype.createElement = function (this: Document, ...values: unknown[]) {
    const element = create.apply(this, values);
    hush(element);
    return element;
  } as Document['createElement'];
  // `new Audio()` does not go through `createElement`.
  window.Audio = new Proxy(window.Audio, {
    construct(target, values: [string?], made) {
      const element = Reflect.construct(target, values, made) as HTMLAudioElement;
      hush(element);
      return element;
    },
  });
  const play = method(HTMLMediaElement.prototype, 'play');
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    hush(this);
    return play.call(this) as Promise<void>;
  };
  // Parsed elements that `autoplay` or their own controls start.
  addEventListener('play', (event) => hush(event.target), true);
}

function silence(engine: BrowserType, args: string[], scripts: (() => void)[]) {
  const launch = engine.launch.bind(engine);
  engine.launch = async (options) => {
    const browser = await launch({ ...options, args: [...(options?.args ?? []), ...args] });
    const newContext = browser.newContext.bind(browser);
    // `browser.newPage` opens its context through this one too.
    browser.newContext = async (settings) => {
      const context = await newContext(settings);
      for (const script of scripts) await context.addInitScript(script);
      return context;
    };
    return browser;
  };
}

// Playwright passes the switch to headless launches only.
silence(chromium, ['--mute-audio'], [silenceSpeech]);
silence(webkit, [], [silenceSpeech, silenceOutput]);
