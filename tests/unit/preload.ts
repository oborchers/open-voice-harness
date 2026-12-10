import { mock } from 'bun:test';
import * as net from 'node:net';
import * as tls from 'node:tls';
import * as http from 'node:http';
import * as https from 'node:https';
import * as dgram from 'node:dgram';
import * as dns from 'node:dns';

const blocked = () => {
  throw new Error('Network access is forbidden in unit tests');
};
globalThis.fetch = Object.assign(blocked, { preconnect: blocked });
globalThis.WebSocket = class {
  constructor() {
    blocked();
  }
} as unknown as typeof WebSocket;
await mock.module('node:net', () => ({
  ...net,
  connect: blocked,
  createConnection: blocked,
  Socket: class {
    connect() {
      blocked();
    }
  },
}));
await mock.module('node:tls', () => ({ ...tls, connect: blocked }));
await mock.module('node:http', () => ({ ...http, request: blocked, get: blocked }));
await mock.module('node:https', () => ({ ...https, request: blocked, get: blocked }));
await mock.module('node:dgram', () => ({ ...dgram, createSocket: blocked }));
await mock.module('node:dns', () => ({
  ...dns,
  lookup: blocked,
  resolve: blocked,
  promises: { lookup: blocked, resolve: blocked },
}));
Bun.connect = blocked;
Bun.listen = blocked;
Bun.udpSocket = blocked;
Bun.serve = blocked;
