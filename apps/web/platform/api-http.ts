export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** The server's own explanation, when it gave one. */
    readonly reason?: string,
    readonly code?: string,
  ) {
    super(reason ?? `Request failed with status ${status}`);
  }
}
export const base = '/v1/conversations';
export const folders = `${base}/folders`;
export const mcpSettings = '/v1/settings/mcp';

export async function failure(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; code?: unknown };
  return new ApiError(
    response.status,
    typeof body.error === 'string' && response.status < 500 ? body.error : undefined,
    typeof body.code === 'string' ? body.code : undefined,
  );
}
export async function jsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) throw await failure(response);
  return (await response.json()) as T;
}
export async function base64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}
