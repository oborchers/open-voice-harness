import type { CallStartMark, IceCandidateKind, IceCandidateSummary } from '@ovh/core/contracts';

function kind(value: unknown): IceCandidateKind | undefined {
  if (value === 'host' || value === 'srflx' || value === 'prflx' || value === 'relay') return value;
}

export function candidateKinds(sdp: string): IceCandidateKind[] {
  const kinds = new Set<IceCandidateKind>();
  for (const match of sdp.matchAll(/^a=candidate:[^\r\n]*? typ (\w+)/gm)) {
    const type = kind(match[1]);
    if (type) kinds.add(type);
  }
  return [...kinds];
}

type StatsRow = { [name: string]: unknown };
function candidate(row?: StatsRow): IceCandidateSummary | undefined {
  const type = kind(row?.['candidateType']);
  if (!type) return;
  const protocol = row!['protocol'];
  const relay = row!['relayProtocol'];
  return {
    kind: type,
    ...(protocol === 'udp' || protocol === 'tcp' ? { protocol } : {}),
    ...(relay === 'udp' || relay === 'tcp' || relay === 'tls' ? { relayProtocol: relay } : {}),
  };
}

export function selectedPair(stats: RTCStatsReport): CallStartMark['selectedPair'] {
  let pairId: string | undefined;
  stats.forEach((row: StatsRow) => {
    if (row['type'] === 'transport' && typeof row['selectedCandidatePairId'] === 'string')
      pairId = row['selectedCandidatePairId'];
  });
  if (!pairId) return;
  const pair = stats.get(pairId) as StatsRow | undefined;
  const local = candidate(stats.get(String(pair?.['localCandidateId'])) as StatsRow | undefined);
  const remote = candidate(stats.get(String(pair?.['remoteCandidateId'])) as StatsRow | undefined);
  if (local && remote) return { local, remote };
}

/** Waits for the local candidates. `cancellable` gets the way to give the wait up. */
export function gatherIce(
  peer: RTCPeerConnection,
  current: () => boolean,
  cancellable: (cancel: (() => void) | undefined) => void,
): Promise<boolean> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ready: boolean) => {
      peer.onicegatheringstatechange = null;
      cancellable(undefined);
      resolve(ready);
    };
    cancellable(() => finish(false));
    peer.onicegatheringstatechange = () => {
      if (peer.iceGatheringState === 'complete') finish(current());
    };
  });
}
