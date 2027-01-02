import type {
  CanvasItem,
  CanvasSent,
  Order,
  OrderItem,
  Recipient,
  Clock,
  DatabasePort,
  FolderEvent,
  Identity,
  JsonValue,
} from '../contracts';

/** What an item shows, as far as a model needs it to name it. */
export interface CanvasSubject {
  kind: CanvasItem['kind'];
  title: string;
  /** What a correction of its topic is kept under, so that it outlasts a new issue. */
  key?: string | undefined;
  sender?: string | undefined;
  /** The subject that it belongs to, which decides the field that it stands in. */
  topic?: string | undefined;
  /** The part of life or work, where it names one itself. */
  area?: string | undefined;
  /** Answered or finished: it holds no place until it waits for the user again. */
  settled?: boolean | undefined;
}

/** One window that belongs to a question, with the name that a model says for it. */
export interface QuestionPartTitle {
  part: string;
  title: string;
  letter?: string | undefined;
}

export interface CanvasPorts {
  db: DatabasePort;
  clock: Clock;
  ids: Identity;
  transaction<T>(work: () => T): T;
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T;
  announce(folder: string, type: FolderEvent['type'], refs: string[], data: JsonValue): void;
  /** Nothing for a reference that names nothing in this folder. */
  subject(folder: string, ref: string): CanvasSubject | undefined;
  /** The topics of decisions and sheets with their areas, in the order in which they were made. */
  topics(folder: string): { topic: string; area?: string | null }[];
  /** The parts of the question that a reference names now. Empty for anything else. */
  parts(folder: string, ref: string): QuestionPartTitle[];
  /** When the running call of the folder began. A number freed since then is not given again. */
  callSince(folder: string): string | undefined;
  orders: CanvasOrders;
}

/** The orders of a folder, as far as the canvas gives them and shows where an item went. */
export interface CanvasOrders {
  give(
    folder: string,
    by: CanvasCaller & { name: string },
    request: {
      to: string;
      text: string;
      items: Pick<OrderItem, 'ref' | 'kind' | 'title' | 'number'>[];
    },
  ): Order;
  withdraw(folder: string, by: CanvasCaller & { name: string }, id: string): Order;
  latest(folder: string, ref: string): CanvasSent | undefined;
  recipients(folder: string): Recipient[];
}

/** Who brings something: the authenticated sender and the name it reports. */
export interface CanvasSender {
  principal: string;
  name?: string | undefined;
}

/** Who gives a command: the authenticated sender, and whether it is the user at a screen or voice. */
export interface CanvasCaller {
  principal: string;
  user: boolean;
}
