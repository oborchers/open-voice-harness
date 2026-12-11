import type { LiveSocket, LiveSocketEvents, WebRtcProvider } from '@ovh/core/contracts';

type Session = Awaited<ReturnType<WebRtcProvider['create']>>;
/** Join a pending attach during finalization instead of opening a competing sideband. */
export function singleAttachment(session: Pick<Session, 'attach'>, events: LiveSocketEvents) {
  let socket: LiveSocket | undefined;
  let pending: Promise<LiveSocket> | undefined;
  return {
    get current() {
      return socket;
    },
    open(): Promise<LiveSocket> {
      if (socket) return Promise.resolve(socket);
      pending ??= session
        .attach(events)
        .then((value) => {
          socket = value;
          return value;
        })
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
    drop(): void {
      socket?.close();
      socket = undefined;
    },
  };
}

/** usage.seconds is cumulative. Replay and periodic snapshots must not be added together. */
export function activeUsageCost(events: { type?: unknown; usage?: unknown }[]) {
  let reportedSeconds: number | null = null;
  for (const event of events) {
    if (!['session.usage.updated', 'session.closed'].includes(String(event.type))) continue;
    const usage = event.usage;
    if (!usage || typeof usage !== 'object') continue;
    const seconds: unknown = Reflect.get(usage, 'seconds');
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0)
      reportedSeconds = Math.max(reportedSeconds ?? 0, seconds);
  }
  return {
    reportedSeconds,
    estimatedLiveUsd: reportedSeconds === null ? null : (reportedSeconds * 0.05) / 60,
    activeUsdPerMinute: 0.05,
    source: 'Provider usage.seconds, active-only probe; backend charges excluded',
  };
}
