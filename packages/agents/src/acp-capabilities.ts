/**
 * What every ACP agent can do, as far as it is known before one runs. Whether a running agent takes
 * added text, only its own initialize answer tells.
 */
export const acpCapabilities = {
  steer: false,
  cancel: true,
  permissions: true,
  inputRequests: true,
  recovery: 'lost',
  protocolRevision: 'acp.v1',
  effectGuarantee: 'opaque',
  operationIdempotency: { submit: 'connection', steer: 'none', cancel: 'none', answer: 'none' },
} as const;
