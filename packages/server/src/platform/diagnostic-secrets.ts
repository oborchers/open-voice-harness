import { redactDiagnostic, redactDiagnosticData } from '@ovh/core/contracts';

// Remember credentials resolved by this process, including older values after rotation.
const credentials = new Set<string>();

export function rememberDiagnosticSecret(value: string | undefined): void {
  if (value) credentials.add(value);
}

export const diagnosticSecrets = {
  text: (value: string) => redactDiagnostic(value, credentials),
  data: (value: unknown) => redactDiagnosticData(value, credentials),
};
