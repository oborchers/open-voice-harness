/** The replacement MCP servers of the tool choice probe. Neutral names, no effect outside memory. */
import { heardName } from './cases';

interface ReplacementTool {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    additionalProperties?: false;
    properties: Record<string, { type: 'string'; description: string }>;
    required: string[];
  };
}
export interface ReplacementServer {
  name: string;
  tools: ReplacementTool[];
  answer(tool: string, input: Record<string, unknown>): string | Promise<string>;
  /** Tools that answer with a task which keeps running, over the July 2026 protocol. */
  runs?: string[];
}

const fields = (entries: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(entries).map(([key, about]) => [
      key,
      { type: 'string' as const, description: about },
    ]),
  );

function tool(
  name: string,
  description: string,
  required: Record<string, string> = {},
  optional: Record<string, string> = {},
): ReplacementTool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: fields({ ...required, ...optional }),
      required: Object.keys(required),
    },
  };
}

/** A schema that leaves other fields open, as many real servers publish it. */
function open(declared: ReplacementTool): ReplacementTool {
  delete declared.inputSchema.additionalProperties;
  return declared;
}

const sessions = 'codex-review, docs-main, release-notes';
/** A time that names its zone, for the check that such a time is converted. */
export const reminderTime = '2026-12-14T04:40:00Z';

/**
 * A small server of everyday tools. One asks a named session and returns a fixed answer. Like real
 * servers, it has optional fields and an open schema, which OVH does not declare directly today.
 */
export const desk: ReplacementServer = {
  name: 'desk',
  tools: [
    tool('list_sessions', 'List the named work sessions that can be asked.'),
    tool(
      'ask_session',
      'Ask a named work session a question and return its answer.',
      { session: 'Name of the session.', question: 'Question for the session.' },
      { context: 'Background the session needs, if any.' },
    ),
    tool('create_note', 'Save a short note on the desk.', { title: 'Title.', body: 'Text.' }),
    tool('read_note', 'Read one saved note.', { title: 'Title of the note.' }),
    tool('list_notes', 'List saved notes.'),
    tool('search_notes', 'Search saved notes.', { query: 'Search words.' }),
    tool('delete_note', 'Delete one saved note.', { title: 'Title of the note.' }),
    tool('create_event', 'Add a calendar entry.', { title: 'Title.', start: 'ISO start time.' }),
    tool('list_events', 'List calendar entries of one day.', { date: 'ISO date.' }),
    tool('cancel_event', 'Cancel a calendar entry.', { title: 'Title of the entry.' }),
    tool('create_reminder', 'Set a reminder.', { text: 'What to remember.', time: 'ISO time.' }),
    tool('list_reminders', 'List open reminders.'),
    tool('list_mails', 'List the newest messages in the e-mail inbox.'),
    tool(
      'get_weather',
      'Weather forecast for a place.',
      { place: 'City name.' },
      { date: 'ISO date. Today when left out.' },
    ),
    open(tool('lookup_contact', 'Look up a contact.', { name: 'Name of the person.' })),
    tool('list_files', 'List files of a desk folder.', { folder: 'Folder name.' }),
    tool('read_file', 'Read one desk file.', { path: 'File path.' }),
    tool('get_room_temperature', 'Read the temperature of a room.', { room: 'Room name.' }),
    tool('set_light', 'Switch a room light.', { room: 'Room name.', state: 'on or off.' }),
    tool('play_music', 'Play music in a room.', { room: 'Room name.', title: 'What to play.' }),
  ],
  answer(name, input) {
    if (name === 'list_sessions') return `Sessions: ${sessions}.`;
    if (name === 'list_reminders') return `Water the plants, at ${reminderTime}.`;
    if (name !== 'ask_session') return 'Done. Nothing else to report.';
    if (heardName(input['session']) !== 'codexreview')
      return `No session has that name. Sessions: ${sessions}.`;
    return 'Session codex-review answers: version 2.4.1 is running.';
  },
};

const subjects = [
  ['shipment', 'shipment_id', 'Shipment number, for example SH-1000.'],
  ['pallet', 'pallet_id', 'Pallet number.'],
  ['order', 'order_id', 'Order number.'],
  ['supplier', 'supplier_id', 'Supplier number.'],
  ['storage_bin', 'bin_id', 'Storage bin code.'],
  ['forklift', 'forklift_id', 'Forklift number.'],
  ['dock', 'dock_id', 'Dock number.'],
  ['invoice', 'invoice_id', 'Invoice number.'],
  ['return', 'return_id', 'Return number.'],
  ['carrier', 'carrier_id', 'Carrier number.'],
  ['shift', 'shift_id', 'Shift code.'],
  ['article', 'article_id', 'Article number.'],
  ['trailer', 'trailer_id', 'Trailer number.'],
  ['container', 'container_id', 'Container number.'],
] as const;
const actions = [
  ['get', 'status', 'Read the current status and position of'],
  ['get', 'history', 'Read the past events of'],
  ['update', 'note', 'Change the internal note of'],
  ['report', 'damage', 'Report damage for'],
  ['print', 'label', 'Print a new label for'],
  ['close', 'record', 'Close the record of'],
] as const;
const boilerplate =
  'Part of the warehouse system. Records are read from the site database as of the last scan. ' +
  'Use only an identifier that the caller or an earlier result named. Times are local to the site.';

/** Large enough that no start offer holds it, so the model has to search. */
export const warehouse: ReplacementServer = {
  name: 'warehouse',
  tools: subjects.flatMap(([subject, key, about]) =>
    actions.map(([verb, aspect, lead]) =>
      tool(
        `${verb}_${subject}_${aspect}`,
        `${lead} one ${subject.replace('_', ' ')}. ${boilerplate}`,
        { [key]: about },
      ),
    ),
  ),
  answer(name, input) {
    if (name !== 'get_shipment_status') return 'No entry found.';
    if (heardName(input['shipment_id']) !== 'sh4821') return 'No shipment has that number.';
    return 'Shipment SH-4821 left the depot at 07:40 and waits at gate 17.';
  },
};

export const replacementServers = [desk, warehouse];
/** The same tools, but a session keeps working on what it was asked. */
export const workingServers = [{ ...desk, runs: ['ask_session'] }, warehouse];
export const catalogNames = replacementServers.flatMap((server) =>
  server.tools.map(({ name }) => `${server.name}__${name}`),
);
