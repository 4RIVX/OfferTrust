export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type TokenGetter = () => Promise<string | null>;

let activeTokenGetter: TokenGetter = async () => null;

export function registerTokenGetter(getter: TokenGetter) {
  activeTokenGetter = getter;
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const token = await activeTokenGetter();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    throw new ApiClientError(
      body?.error || `Request failed with status ${response.status}`,
      response.status,
      body?.code || 'REQUEST_FAILED',
      body?.details,
    );
  }

  return body as T;
}

export async function downloadPrivateDocument(documentId: string, fallbackFileName = 'offer-letter.pdf') {
  const token = await activeTokenGetter();
  const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}/download`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => null);
    throw new ApiClientError(
      errBody?.error || 'Unable to download private document.',
      response.status,
      errBody?.code || 'DOWNLOAD_FAILED',
    );
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fallbackFileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
