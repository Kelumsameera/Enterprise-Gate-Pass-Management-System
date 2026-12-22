export interface FieldError { field: string; message: string }
import { pageLanguage, say } from '@/i18n';
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details: FieldError[] = [], public requestId = '') {
    super(message);
  }
}
let clockOffset = 0;
/** The server's time now, so a device with a wrong clock still shows the right time left. */
export const serverNow = () => Date.now() + clockOffset;
let csrf = ''; // kept in memory only
export const setCsrf = (t: string) => { csrf = t; };

/** An answer the page asked for before this code had arrived (see app/layout.tsx). Used once, and only while the page is opening. */
function early(method: string, path: string): Promise<Response> | undefined {
  const asked = (window as any).gpmsEarly as Record<string, Promise<Response>> | undefined, found = method === 'GET' && performance.now() < 20_000 ? asked?.[path] : undefined;
  if (asked) delete asked[path];
  return found;
}

const offline = () => new ApiError(0, 'OFFLINE', say('The server cannot be reached. Check the network connection.'));
export interface Result<T> { data: T; meta: any }
export async function request<T = any>(method: string, path: string, body?: unknown, signal?: AbortSignal, background = false): Promise<Result<T>> {
  const file = body instanceof Blob;
  let res: Response;
  try {
    res = await (early(method, path) ?? fetch('/api/v1' + path, {
      method, signal, headers: { 'Accept-Language': pageLanguage(), ...(background && { 'X-Background': '1' }), ...(method !== 'GET' && { 'X-CSRF-Token': csrf }), ...(body !== undefined && { 'Content-Type': file ? 'application/octet-stream' : 'application/json' }) },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body),
    }));
    signal?.throwIfAborted();
  } catch (e) {
    if (signal?.aborted) throw e;
    throw offline();
  }
  const stamp = Date.parse(res.headers.get('date') ?? '');
  if (stamp) clockOffset = Math.abs(stamp - Date.now()) < 2000 ? 0 : stamp - Date.now(); // the header has whole seconds only
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error;
    if (res.status === 401 && e?.code === 'UNAUTHENTICATED') window.dispatchEvent(new Event('gpms-signed-out'));
    throw new ApiError(res.status, e?.code ?? 'UNAVAILABLE', e?.message ?? say('The server is not available right now. Try again shortly.'), e?.details, e?.requestId);
  }
  if (json) return json;
  if (res.status === 204) return { data: undefined as T, meta: undefined };
  // The answer broke off, for example because the page is being left. It must not pass for an empty one.
  signal?.throwIfAborted();
  throw offline();
}
export const api = {
  get: <T = any>(p: string) => request<T>('GET', p).then((r) => r.data),
  post: <T = any>(p: string, b?: unknown) => request<T>('POST', p, b).then((r) => r.data),
  put: <T = any>(p: string, b?: unknown) => request<T>('PUT', p, b).then((r) => r.data),
  patch: <T = any>(p: string, b?: unknown) => request<T>('PATCH', p, b).then((r) => r.data),
  del: (p: string) => request('DELETE', p).then((r) => r.data),
};

/** Photos are made smaller and turned into JPEG on the device. This also removes the place where the photo was taken. */
export async function jpeg(file: Blob, max = 1280): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => { throw new ApiError(422, '', say('This file is not a photo. Choose a JPEG, PNG or WebP file.')); });
  const scale = Math.min(1, max / Math.max(image.width, image.height)), canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new ApiError(422, '', say('The photo could not be read.')))), 'image/jpeg', 0.85));
}

/** Builds a query string, leaving out empty values. */
export const qs = (o: Record<string, unknown>) => {
  const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString();
  return s ? '?' + s : '';
};

/** Downloads through fetch so errors appear in the app instead of a new tab. */
export async function download(path: string) {
  const res = await fetch('/api/v1' + path, { headers: { 'Accept-Language': pageLanguage() } });
  if (!res.ok) {
    const e = (await res.json().catch(() => null))?.error;
    throw new ApiError(res.status, e?.code ?? '', e?.message ?? say('The download failed.'));
  }
  const name = /filename="(.+?)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
