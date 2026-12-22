/** The Worker: security headers, allowed websites, rate limits and body size. */
import { createApi, HttpError, MAX_BODY_BYTES, parseJson, type LimitKind } from './api';
import { clientKey } from './clientKey';
import { D1CloudDb } from './db';
import { HEADERS } from './headers';

const PREFLIGHT = {
  'Access-Control-Allow-Methods': 'POST',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Max-Age': '86400',
};

async function readJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) throw new HttpError(413, 'Request too large.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body as ReadableStream<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request too large.');
      chunks.push(chunk);
    }
  }
  return parseJson(new TextDecoder().decode(await new Blob(chunks).arrayBuffer()));
}

export default {
  async fetch(request, env): Promise<Response> {
    // Browsers always name the calling website; the desktop app has none.
    const origin = request.headers.get('origin');
    const headers = { ...HEADERS };
    if (origin !== null) {
      if (!env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).includes(origin)) {
        return Response.json({ error: 'This website is not allowed.' }, { status: 403, headers });
      }
      headers['Access-Control-Allow-Origin'] = origin;
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, ...PREFLIGHT } });
    }

    const limiters: Record<LimitKind, RateLimit> = {
      create: env.LIMIT_CREATE, join: env.LIMIT_JOIN, upload: env.LIMIT_UPLOAD, request: env.LIMIT_REQUEST,
    };
    const api = createApi(new D1CloudDb(env.KEVU_D1_DB), {
      allow: async (kind, key) => (await limiters[kind].limit({ key })).success,
      maxVaultBytes: env.MAX_VAULT_BYTES,
      maxDbBytes: env.MAX_DB_BYTES,
      maxUploadsPerDay: env.MAX_UPLOADS_PER_DAY,
      maxNewVaultsPerDay: env.MAX_NEW_VAULTS_PER_DAY,
      // The message only: never the body, token or address of the request.
      onError: (path, error) => console.error(JSON.stringify({ path, error: error instanceof Error ? error.message : 'unknown' })),
    });
    const { status, body } = await api({
      method: request.method, pathname: new URL(request.url).pathname, authorization: request.headers.get('authorization'),
      ip: clientKey(request.headers.get('cf-connecting-ip')), json: () => readJson(request),
    });
    return Response.json(body, { status, headers });
  },
} satisfies ExportedHandler<Env>;
