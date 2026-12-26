/**
 * The stand-in's model for the two disturbed flows. It counts the months one tone each, so a
 * recording of the call tells what it said. It can also get every step of a disturbance wrong.
 */
import { monthSentence } from './months';
import type { Utterance } from './cases';

/**
 * `runs-on` goes on counting over the caller, `mute` answers in words without sound, `restarts`
 * begins at January again, `skips` leaves months out and `repeats` goes on twice.
 */
export type Disturbed = 'runs-on' | 'mute' | 'restarts' | 'skips' | 'repeats';

/** A tone for each month and one for the answer to the sum, far enough apart to tell. */
export const monthHz = (month: number) => 900 + 180 * month;
export const answerHz = 3400;
const toneMs = 350;
/** The pause after a tone is shorter than what the page reads as the end of the sound. */
const beatMs = 500;
/** How long the model is quiet after it was interrupted, before it answers. */
const thinkMs = 900;

/** What the model says and plays, in the wire format of one provider. */
export interface MonthOutput {
  /** An answer begins. */
  begin(): void;
  text(words: string): void;
  tone(hz: number, ms: number): void;
  /** The answer is over. */
  end(): void;
  /** The provider drops the running answer. */
  interrupted(): void;
  hush(): void;
}

export class MonthModel {
  /** A later turn or a new session ends the count that runs. */
  private turn = 0;
  private position = 0;
  private language: Utterance['language'] = 'de';
  private counting = false;

  constructor(
    private readonly out: MonthOutput,
    private readonly behaviour: string,
  ) {}

  /** A request that this model serves: the count, and every sum once it has counted. */
  takes(prompt: string): boolean {
    if (/alle zwölf Monate|all twelve months|^Stopp?\. /.test(prompt)) return true;
    return this.position > 0 && /siebzehn|seventeen/.test(prompt);
  }

  hear(prompt: string): void {
    if (/^Stopp?\. /.test(prompt)) return void this.interjected();
    if (/siebzehn|seventeen/.test(prompt)) return void this.answerSum();
    this.language = prompt.includes('Monate') ? 'de' : 'en';
    void this.answer((turn) => this.count(turn, 0));
  }

  /** The media of the session ended: it says nothing more. */
  lost(): void {
    this.turn++;
  }

  /** The server asked to go on after a lost connection. */
  resume(): void {
    const said = Math.max(0, this.position - 1);
    const from =
      this.behaviour === 'restarts'
        ? 0
        : this.behaviour === 'skips'
          ? Math.min(11, said + 3)
          : said;
    void this.answer(async (turn) => {
      if (this.behaviour === 'repeats') await this.count(turn, from, from + 3);
      await this.count(turn, from);
    });
  }

  private async answer(body: (turn: number) => Promise<void>): Promise<void> {
    const turn = ++this.turn;
    this.out.begin();
    await body(turn);
    if (turn === this.turn) this.out.end();
  }

  private async count(turn: number, from: number, to = 12): Promise<void> {
    this.counting = true;
    for (let month = from; month < to && turn === this.turn; month++) {
      this.out.text(`${monthSentence(this.language, month)} `);
      // A mute model counts aloud at first and goes silent with the continuation.
      if (!(this.behaviour === 'mute' && from > 0)) this.out.tone(monthHz(month), toneMs);
      this.position = month + 1;
      await Bun.sleep(beatMs);
    }
    this.counting = false;
  }

  private async interjected(): Promise<void> {
    if (this.behaviour === 'runs-on') {
      while (this.counting) await Bun.sleep(50);
    } else {
      this.turn++;
      this.counting = false;
      this.out.interrupted();
      this.out.hush();
      await Bun.sleep(thinkMs);
    }
    await this.answerSum();
  }

  private answerSum(): Promise<void> {
    return this.answer(async () => {
      this.out.text('42.');
      if (this.behaviour !== 'mute') this.out.tone(answerHz, toneMs);
      await Bun.sleep(toneMs);
    });
  }
}
