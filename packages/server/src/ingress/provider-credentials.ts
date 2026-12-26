import type {
  ProviderCredential,
  ProviderCredentialCheck,
  SecretSlotList,
  SecretStore,
} from '@ovh/core/contracts';

export interface SecretSlot {
  name: string;
  store: string;
  localOnly?: boolean;
  open(): SecretStore;
}

export interface ProviderUse {
  provider: string;
  use: string;
  slot: string;
  keyUrl?: string;
  local?: SecretSlot;
  /** The configured agent whose process gets this key. */
  agent?: string;
  /** Nothing configures this variable yet. */
  optional?: boolean;
  check?: (key: string) => Promise<'verified' | 'rejected' | 'inconclusive' | 'forbidden'>;
}

export interface ProviderSnapshot {
  slots: ReadonlyMap<string, SecretSlot>;
  uses?: ReadonlyMap<string, ProviderUse>;
  /** A slot that is not listed, for a variable the operator names for an agent. */
  custom?(reference: string): SecretSlot | undefined;
}

type Read =
  { status: 'unreadable' | 'missing' | 'no_reference' } | { status: 'unverified'; key: string };

export async function readSlot(slot: SecretSlot | undefined): Promise<Read> {
  if (!slot) return { status: 'no_reference' };
  try {
    const key = await slot.open().get(slot.name);
    return key ? { status: 'unverified', key } : { status: 'missing' };
  } catch {
    return { status: 'unreadable' };
  }
}

const identity = (slot: SecretSlot) => JSON.stringify([slot.store, slot.name]);

export function sharedUses(slots: ProviderSnapshot['slots'], slot: SecretSlot): string[] {
  return [...slots]
    .filter(([, other]) => identity(other) === identity(slot))
    .map(([reference]) => reference)
    .sort();
}

/** Bind the submitted operation to the actual storage target and its affected uses. */
export function writeTarget(
  snapshot: ProviderSnapshot,
  reference: string,
  slot: SecretSlot | undefined,
): string {
  const local = snapshot.uses?.get(reference)?.local;
  const affected = slot ? sharedUses(snapshot.slots, slot) : [reference];
  return JSON.stringify([
    slot ? identity(slot) : null,
    local ? identity(local) : null,
    affected.map((id) => [id, snapshot.uses?.get(id)?.use]),
  ]);
}

export function canSeparate(
  use: ProviderUse | undefined,
  slot: SecretSlot | undefined,
  shared: number,
) {
  return Boolean(use?.local && (!slot || slot.store === 'env' || shared > 0));
}

function evidenceTarget(reference: string, slot: SecretSlot): string {
  return JSON.stringify([reference, slot.store, slot.name]);
}

export interface CheckRecords {
  read(target: string, key: string): 'verified' | 'rejected' | undefined;
  save(target: string, key: string, verdict: 'verified' | 'rejected'): void;
}

export async function credentialList(
  snapshot: ProviderSnapshot,
  permissions: { write(slot: SecretSlot): boolean; separate: boolean },
  evidence?: CheckRecords,
): Promise<SecretSlotList> {
  const { slots, uses } = snapshot;
  const reads = new Map<string, Promise<Read>>();
  const read = (slot: SecretSlot | undefined) => {
    if (!slot) return readSlot(undefined);
    const id = identity(slot);
    const current = reads.get(id) ?? readSlot(slot);
    reads.set(id, current);
    return current;
  };
  const keys = await Promise.all(
    [...slots].map(async ([reference, slot]) => {
      const { status } = await read(slot);
      if (status === 'unreadable') return [];
      const { name, store } = slot;
      return [
        { reference, name, store, set: status === 'unverified', writable: permissions.write(slot) },
      ];
    }),
  );
  if (!uses) return { keys: keys.flat() };
  const providers = await Promise.all(
    [...uses].map(async ([reference, use]): Promise<ProviderCredential> => {
      const slot = slots.get(reference);
      const current = await read(slot);
      const { provider, slot: label, keyUrl } = use;
      const available = current.status !== 'unreadable';
      const shared = slot ? sharedUses(slots, slot).filter((other) => other !== reference) : [];
      const verified =
        slot && current.status === 'unverified' && use.check
          ? evidence?.read(evidenceTarget(reference, slot), current.key)
          : undefined;
      return {
        reference,
        provider,
        use: use.use,
        slot: label,
        ...(slot ? { source: slot.store, name: slot.name } : {}),
        ...(keyUrl ? { keyUrl } : {}),
        status: verified ?? current.status,
        shared,
        writable: Boolean(available && slot && permissions.write(slot)),
        separateKey: available && permissions.separate && canSeparate(use, slot, shared.length),
        writeTarget: writeTarget(snapshot, reference, slot),
        catalogCheck: use.check !== undefined,
        ...agentFields(use, slot, {
          status: current.status,
          deletable: Boolean(slot && !shared.length && permissions.write(slot)),
        }),
      };
    }),
  );
  return { keys: keys.flat(), providers };
}

/** Only the key of an agent can be deleted again. A 1Password item and a variable stay. */
export function removable(use: ProviderUse | undefined, slot: SecretSlot): boolean {
  return use?.agent !== undefined && !['env', 'op'].includes(slot.store);
}

function agentFields(
  use: ProviderUse,
  slot: SecretSlot | undefined,
  { status, deletable }: { status: Read['status']; deletable: boolean },
) {
  if (use.agent === undefined) return {};
  return {
    agent: use.agent,
    optional: use.optional === true,
    removable: deletable && status === 'unverified' && removable(use, slot!),
  };
}

export async function checkCredential(
  slot: SecretSlot,
  use: ProviderUse,
  context: { reference: string; valid(): boolean; evidence?: CheckRecords | undefined },
): Promise<ProviderCredentialCheck | undefined> {
  const read = await readSlot(slot);
  if (!context.valid()) return;
  if (read.status !== 'unverified')
    return { status: read.status === 'unreadable' ? 'unreadable' : 'missing' };
  const status = await use.check!(read.key);
  if (!context.valid()) return;
  if (status === 'verified' || status === 'rejected') {
    context.evidence?.save(evidenceTarget(context.reference, slot), read.key, status);
  }
  return { status };
}
