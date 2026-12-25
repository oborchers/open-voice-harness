/** The ranking of the one search and what a running call may call directly. */
import { expect, test } from 'bun:test';
import { rankTools } from '../../packages/tools/src/mcp-ranking';

const tool = (server: string, name: string, text = '', fields: string[] = []) => ({
  name: `${server}__${name}`,
  server,
  tool: name,
  fields,
  text,
});
const tools = [
  tool('desk', 'ask_session', 'Ask a running session.', ['session', 'question']),
  tool('desk', 'list_sessions', 'Lists every session.'),
  tool('warehouse', 'getShipmentStatus', 'Where a parcel is.', ['shipment_id']),
  tool('warehouse', 'book_slot', 'Books a delivery slot for a shipment.'),
  tool('warehouse', 'count_stock', 'Counts what is on the shelves.'),
];
const ranked = (query: string) => rankTools(tools, query).map(({ name }) => name);

test('a word in the name counts more than one in the description', () => {
  expect(ranked('where is the shipment')).toEqual([
    'warehouse__getShipmentStatus',
    'warehouse__book_slot',
  ]);
});

test('longer and shorter forms of a word match, and a server name narrows the order', () => {
  expect(ranked('session')[1]).toBe('desk__list_sessions');
  expect(ranked('sessions')[0]).toBe('desk__ask_session');
  expect(ranked('warehouse ship')[0]).toBe('warehouse__getShipmentStatus');
});

test('a copied name comes first', () => {
  expect(ranked('desk__list_sessions')[0]).toBe('desk__list_sessions');
  // Also without the server, although another tool matches the single words better.
  expect(ranked('list_sessions')[0]).toBe('desk__list_sessions');
  expect(ranked('book_slot')[0]).toBe('warehouse__book_slot');
});

test('a word that no tool has, or only filler words, find nothing', () => {
  expect(ranked('Lieferschein')).toEqual([]);
  expect(ranked('where is the')).toEqual([]);
});
