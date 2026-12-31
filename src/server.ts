import http from 'http';
import { FreeFireAPI } from './lib/api';
import { getErrorMessage } from './types';

const PORT = Number(process.env.PORT) || 8080;
/** Optional: when set, data routes require it in `x-api-key` or `?key=`. */
const API_KEY = process.env.API_KEY;

const api = new FreeFireAPI();
let loggingIn: Promise<unknown> | null = null;

/** Shares one login between concurrent requests. */
async function ensureSession(): Promise<void> {
  if (api.session.token) return;
  loggingIn ??= api.loginWithRandomCredential().finally(() => { loggingIn = null; });
  await loggingIn;
}

const HOME = `<!doctype html>
<html lang="ar" dir="rtl">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FreeFire API</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.9}code{direction:ltr;display:inline-block}</style>
<h1>FreeFire API</h1>
<p>غيّر الاسم أو رقم اللاعب (UID) في الرابط:</p>
<ul>
<li>بحث بالاسم: <a href="/search?name=FannBot"><code>/search?name=FannBot</code></a></li>
<li>البروفايل: <a href="/players/7825606148"><code>/players/{uid}</code></a></li>
<li>الإحصائيات: <a href="/players/7825606148/stats"><code>/players/{uid}/stats?mode=br&amp;type=career</code></a></li>
<li>الأدوات: <a href="/players/7825606148/items"><code>/players/{uid}/items</code></a></li>
</ul>
</html>`;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function pick<T extends string>(value: string | null, allowed: readonly T[], name: string): T {
  if (value === null) return allowed[0];
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new HttpError(400, `${name} must be one of: ${allowed.join(', ')}`);
}

async function route(url: URL): Promise<unknown> {
  if (url.pathname === '/search') {
    const name = url.searchParams.get('name') ?? '';
    if (name.length < 3) throw new HttpError(400, 'name must be at least 3 characters');
    await ensureSession();
    return api.searchAccount(name);
  }

  const match = url.pathname.match(/^\/players\/(\d{1,20})(?:\/(stats|items))?$/);
  if (!match) throw new HttpError(404, 'Not found');
  const [, uid, section] = match;

  if (section === 'stats') {
    const mode = pick(url.searchParams.get('mode'), ['br', 'cs'] as const, 'mode');
    const type = pick(url.searchParams.get('type'), ['career', 'ranked', 'normal'] as const, 'type');
    await ensureSession();
    return api.getPlayerStats(uid, mode, type);
  }

  await ensureSession();
  return section === 'items' ? api.getPlayerItems(uid) : api.getPlayerProfile(uid);
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET') throw new HttpError(405, 'Only GET is supported');
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return void res.end(HOME);
    }
    if (API_KEY && (req.headers['x-api-key'] ?? url.searchParams.get('key')) !== API_KEY) {
      throw new HttpError(401, 'Missing or wrong API key');
    }
    send(res, 200, await route(url));
  } catch (error) {
    if (error instanceof HttpError) return send(res, error.status, { error: error.message });
    // An expired session is dropped so the next request logs in again.
    if (getErrorMessage(error).includes('401')) api.session.token = null;
    console.error('[server]', getErrorMessage(error));
    send(res, 502, { error: getErrorMessage(error) });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`[server] listening on ${PORT}`));
