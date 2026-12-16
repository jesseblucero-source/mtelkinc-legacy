import { timingSafeEqual, randomUUID } from 'node:crypto';
import { applicationKey, inspectApplication, notifyApplication } from './application-delivery.mjs';
import { verifyApplicationMail } from './application-mail-preflight.mjs';

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const reply = (value, status = 200) => Response.json(value, { status, headers });
const authorized = (request, secret) => {
  if (typeof secret !== 'string' || secret.length < 43) return false;
  const actual = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

export function createMailAdmin(dependencies) {
  return async (request, context) => {
    if (context?.deploy?.context !== 'production') return reply({ status: 'not-production' }, 404);
    if (request.method !== 'POST') return reply({ status: 'method-not-allowed' }, 405);
    if (!authorized(request, dependencies.getEnv('APPLICATION_MAIL_ADMIN_TOKEN'))) return reply({ status: 'unauthorized' }, 401);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ status: 'json-required' }, 415);
    if (Number(request.headers.get('content-length')) > 1048576) return reply({ status: 'request-too-large' }, 413);
    let body;
    try {
      const reader = request.body?.getReader();
      if (!reader) return reply({ status: 'invalid-request' }, 400);
      const chunks = []; let bytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 1048576) { await reader.cancel(); return reply({ status: 'request-too-large' }, 413); }
        chunks.push(value);
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body?.action === 'verify-ledger') {
        const store = dependencies.getStore();
        const key = `checks/${randomUUID()}`; let created = false;
        try {
          const first = await store.setJSON(key, { version: 1, diagnostic: true }, { onlyIfNew: true });
          created = first.modified;
          const second = await store.setJSON(key, { overwritten: true }, { onlyIfNew: true });
          const saved = await store.get(key, { type: 'json' });
          if (!created || second.modified || saved?.diagnostic !== true || saved?.overwritten) throw new Error();
          return reply({ status: 'verified', createOnce: true, readBack: true, emailsSent: 0 });
        } finally { if (created) await store.delete(key); }
      }
      if (body?.action === 'verify-connection') {
        const result = await verifyApplicationMail(dependencies);
        return reply({ ...result, deployID: context.deploy.id, inboxDeliveryVerified: false }, result.status === 'verified' ? 200 : 409);
      }
      if (!body || !/^[a-f0-9]{64}$/.test(body.key)) throw new Error();
      if (body.action === 'status') return reply({ ...await inspectApplication(dependencies.getStore(), body.key),
        sendingEnabled: dependencies.getEnv('APPLICATION_MAIL_ENABLED') === 'true', runtimeNodeMajor: Number(process.versions.node.split('.')[0]) });
      if (body.action !== 'retry-rejected' || !body.data || applicationKey(body.data) !== body.key) throw new Error();
    } catch { return reply({ status: 'invalid-request-or-ledger-unavailable' }, 400); }
    const result = await notifyApplication({ data: body.data }, { ...dependencies, retryRejected: true });
    return reply(result, result.status === 'smtp-accepted' ? 200 : 409);
  };
}
