import {libraryHeaders} from './libraryScope';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, payload === undefined ? {signal,headers:libraryHeaders()} : {
    method: 'POST', headers: {...libraryHeaders(),'Content-Type':'application/json', 'X-Wiki-Request':'agent-wiki'},
    body: JSON.stringify(payload), signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(data.error || `HTTP ${response.status}`, response.status);
  }
  return await response.json() as T;
}
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
export const isAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError';
