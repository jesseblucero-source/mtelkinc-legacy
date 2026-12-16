import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { applicationKey, notifyApplication, inspectApplication, classifyMailError } from '../netlify/lib/application-delivery.mjs';
import { createMailAdmin } from '../netlify/lib/application-mail-admin.mjs';
import schema from '../content/dealer-application.json' with { type: 'json' };

// Deliberately models only the documented create-once/get operations. Tests never
// connect to SMTP, production Blobs, Netlify Forms or any real recipient.
function fixtureStore() {
  const records = new Map();
  return {
    records,
    async get(key, options) {
      assert.equal(options.type, 'json');
      return records.has(key) ? structuredClone(records.get(key)) : null;
    },
    async setJSON(key, value, options) {
      assert.deepEqual(options, { onlyIfNew: true });
      if (records.has(key)) return { modified: false };
      records.set(key, structuredClone(value));
      return { modified: true };
    },
    async delete(key) { assert(key.startsWith('checks/')); records.delete(key); },
  };
}
const base = Object.fromEntries(schema.fields.map(field => [field.name, `Fixture ${field.name}`]));
Object.assign(base, {
  'form-name': 'dealer-application', email: 'applicant@example.com',
  application_reference: 'MTELK-DELIVERY-TEST', application_summary: 'Fixture summary only.',
  signature_name: 'Fixture Signer', signature_device: 'Fixture Device',
  signature_saved_at: '2026-12-15T12:00:00.000Z', ein: '00-0000000',
});
const now = () => new Date('2026-12-15T12:01:00.000Z');
const env = {
  APPLICATION_MAIL_ENABLED: 'true', APPLICATION_MAIL_FROM: 'jesse@mtelkinc.com',
  APPLICATION_SMTP_HOST: 'smtp.example.com', APPLICATION_SMTP_PORT: '587',
  APPLICATION_SMTP_USER: 'fixture', APPLICATION_SMTP_PASSWORD: 'fixture-secret',
  APPLICATION_MAIL_ADMIN_TOKEN: 'fixture-operator-secret-'.repeat(3),
};
const getEnv = key => env[key];
function harness(send = async message => ({ accepted: message.envelope.to })) {
  const store = fixtureStore(); const messages = []; let closed = 0;
  const deps = { getEnv, now, getStore: () => store, createTransport: options => {
    assert(options.requireTLS && options.tls.rejectUnauthorized);
    return { async sendMail(message) { messages.push(message); return send(message); }, close() { closed++; } };
  } };
  return { store, messages, deps, closed: () => closed };
}

const first = harness();
assert.equal((await notifyApplication({ data: base }, first.deps)).status, 'smtp-accepted');
assert.equal(first.messages.length, 3);
assert.equal(first.closed(), 1);
for (const message of first.messages.slice(0, 2)) {
  assert.equal(message.to, 'phillip@elkinc.com'); assert.equal(message.cc, 'jesse@elkinc.com');
  assert.equal(message.from.address, 'jesse@mtelkinc.com');
  assert.equal(message.envelope.to.length, 1);
  for (const field of schema.fields) assert(message.text.includes(base[field.name]));
}
assert.deepEqual(first.messages.map(message => message.envelope.to[0]), ['phillip@elkinc.com', 'jesse@elkinc.com', 'applicant@example.com']);
assert.equal((await notifyApplication({ data: base }, first.deps)).status, 'smtp-accepted');
assert.equal(first.messages.length, 3, 'event replay must not resend');
assert.deepEqual((await inspectApplication(first.store, applicationKey(base))).recipients.map(r => r.status), ['accepted', 'accepted', 'accepted']);
const serialized = JSON.stringify([...first.store.records]);
for (const privateValue of [base.email, base.ein, base.signature_name, base.signature_device, base.application_summary, env.APPLICATION_SMTP_PASSWORD]) assert(!serialized.includes(privateValue));
assert.equal(applicationKey(base), applicationKey(Object.fromEntries(Object.entries(base).reverse())));
assert.equal(applicationKey(base), applicationKey({ ...base, ip: '192.0.2.1', user_agent: 'Provider metadata' }));
assert.equal(applicationKey(base), applicationKey({ ...base, referrer: 'Provider referrer', subject: 'Expanded provider subject', application_form: 'dealer-application' }));
assert.equal(applicationKey(base), applicationKey({ ...base, 'bot-field': '', 'g-recaptcha-response': 'Provider token', retired_optional_field: null, missing_empty_field: '' }));
const platformData = { ...base, application_form: 'dealer-application' }; delete platformData['form-name'];
assert.equal(applicationKey(base), applicationKey(platformData));
const consumedFormName = harness();
assert.equal((await notifyApplication({ data: platformData }, consumedFormName.deps)).status, 'smtp-accepted');
assert.equal((await notifyApplication({ data: { ...platformData, 'form-name': 'dealer-application-es' } }, consumedFormName.deps)).status, 'ignored');
assert.notEqual(applicationKey(base), applicationKey({ ...base, business_name: 'Changed answer' }));

const concurrent = harness(async message => { await new Promise(resolve => setTimeout(resolve, 2)); return { accepted: message.envelope.to }; });
await Promise.all(Array.from({ length: 20 }, () => notifyApplication({ data: base }, concurrent.deps)));
assert.equal(concurrent.messages.length, 3, 'concurrent events send once per recipient');
assert.equal((await notifyApplication({ data: base }, concurrent.deps)).status, 'smtp-accepted');

// Staff delivery succeeds, applicant gets an explicit rejection. Only the failed
// envelope may be retried; both staff copies keep their original To/Cc headers.
let failReceipt = true;
const partial = harness(async message => message.envelope.to[0] === base.email && failReceipt
  ? { rejected: [base.email], accepted: [] } : { accepted: message.envelope.to });
let result = await notifyApplication({ data: base }, partial.deps);
assert.equal(result.status, 'needs-review'); assert.equal(partial.messages.length, 3);
await notifyApplication({ data: base }, partial.deps);
assert.equal(partial.messages.length, 3, 'platform replay does not retry failed SMTP sends');
failReceipt = false;
await Promise.all(Array.from({ length: 10 }, () => notifyApplication({ data: base }, { ...partial.deps, retryRejected: true })));
assert.equal(partial.messages.length, 4);
assert.equal(partial.messages[3].envelope.to[0], base.email);
assert.equal((await notifyApplication({ data: base }, partial.deps)).status, 'smtp-accepted');

// Partial staff acceptance: primary was rejected, Cc and applicant succeeded.
let primaryFails = true;
const staffPartial = harness(async message => {
  if (primaryFails && message.envelope.to[0] === 'phillip@elkinc.com') throw Object.assign(new Error('raw secret error'), { responseCode: 451, command: 'DATA' });
  return { accepted: message.envelope.to };
});
await notifyApplication({ data: base }, staffPartial.deps); primaryFails = false;
assert.equal((await notifyApplication({ data: base }, { ...staffPartial.deps, retryRejected: true })).status, 'smtp-accepted');
assert.equal(staffPartial.messages.length, 4);
assert.equal(staffPartial.messages[3].envelope.to[0], 'phillip@elkinc.com');

for (const error of [Object.assign(new Error('raw secret'), { code: 'ETIMEDOUT', command: 'DATA' }), new Error('unknown provider state')]) {
  const uncertain = harness(async () => { throw error; });
  const failure = await notifyApplication({ data: base }, uncertain.deps);
  assert(failure.recipients.every(r => r.status === 'uncertain'));
  assert(!JSON.stringify(failure).includes('raw secret'));
  await notifyApplication({ data: base }, { ...uncertain.deps, retryRejected: true });
  assert.equal(uncertain.messages.length, 3, 'uncertain acceptance must never be retried');
}
const unknownReply = harness(async () => ({}));
await notifyApplication({ data: base }, unknownReply.deps);
await notifyApplication({ data: base }, { ...unknownReply.deps, retryRejected: true });
assert.equal(unknownReply.messages.length, 3);

const lostOutcome = harness();
const originalSet = lostOutcome.store.setJSON.bind(lostOutcome.store);
lostOutcome.store.setJSON = async (key, ...rest) => {
  if (key.endsWith('/outcome')) throw new Error('Lost connection while recording SMTP outcome');
  return originalSet(key, ...rest);
};
assert((await notifyApplication({ data: base }, lostOutcome.deps)).recipients.every(row => row.category === 'ledger-unavailable'));
assert.equal(lostOutcome.messages.length, 3);
lostOutcome.store.setJSON = originalSet;
await notifyApplication({ data: base }, { ...lostOutcome.deps, retryRejected: true });
assert.equal(lostOutcome.messages.length, 3, 'do not replay accepted envelopes whose outcomes were lost');
assert.equal((await inspectApplication(lostOutcome.store, applicationKey(base))).recipients[0].status, 'uncertain');

const unavailable = harness();
unavailable.store.get = async () => { throw new Error('Private storage unavailable'); };
assert.equal((await notifyApplication({ data: base }, unavailable.deps)).status, 'needs-review');
assert.equal(unavailable.messages.length, 0, 'fail closed before SMTP if ledger cannot be read');
const disabled = harness();
assert.equal((await notifyApplication({ data: base }, { ...disabled.deps, getEnv: () => undefined })).status, 'disabled');
assert.equal(disabled.messages.length, 0); assert.equal(disabled.store.records.size, 0);
const missing = harness();
assert.equal((await notifyApplication({ data: base }, { ...missing.deps, getEnv: key => key === 'APPLICATION_SMTP_PASSWORD' ? undefined : getEnv(key) })).status, 'needs-review');
assert.equal(missing.messages.length, 0);
assert.equal((await notifyApplication({ data: { 'form-name': 'unrelated' } }, first.deps)).status, 'ignored');
assert.equal(classifyMailError({ code: 'EAUTH' }).status, 'rejected');
assert.equal(classifyMailError({ code: 'ECONNRESET', command: 'DATA' }).status, 'uncertain');

for (const [suffix, phrase, ref] of [['', 'Application received', 'Reference'], ['-fr', 'Candidature reçue', 'Référence'], ['-es', 'Solicitud recibida', 'Referencia'], ['-de', 'Bewerbung eingegangen', 'Referenz']]) {
  const localized = harness();
  assert.equal((await notifyApplication({ data: { ...base, 'form-name': 'dealer-application' + suffix } }, localized.deps)).status, 'smtp-accepted');
  const receipt = localized.messages[2];
  assert(receipt.subject.includes(phrase)); assert(receipt.text.includes(ref + ':'));
  for (const sensitive of [base.ein, base.signature_name, base.signature_device, base.application_summary]) assert(!receipt.text.includes(sensitive));
}
const invalid = harness();
assert.equal((await notifyApplication({ data: { ...base, email: 'bad\r\nBcc: victim@example.com' } }, invalid.deps)).status, 'needs-review');
assert.equal(invalid.messages.length, 2);

// Exercise real MIME headers and envelope separation locally, never via SMTP.
const mimeTransport = nodemailer.createTransport({ streamTransport: true, buffer: true });
for (const message of first.messages.slice(0, 2)) {
  const mime = await mimeTransport.sendMail(message);
  assert(mime.message.toString().includes('To: phillip@elkinc.com'));
  assert(mime.message.toString().includes('Cc: jesse@elkinc.com'));
  assert.deepEqual(mime.envelope.to, message.envelope.to);
}

const admin = createMailAdmin(first.deps);
const context = { deploy: { context: 'production' } };
const request = (body, overrides = {}) => new Request('https://www.mtelkinc.com/.netlify/functions/application-mail-admin', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.APPLICATION_MAIL_ADMIN_TOKEN}` },
  body: JSON.stringify(body), ...overrides,
});
const statusBody = { action: 'status', key: applicationKey(base) };
assert.equal((await admin(request(statusBody), context)).status, 200);
assert.equal((await admin(request(statusBody), { deploy: { context: 'deploy-preview' } })).status, 404);
assert.equal((await admin(request(statusBody), undefined)).status, 404);
assert.equal((await admin(request(statusBody, { headers: { 'content-type': 'application/json' } }), context)).status, 401);
assert.equal((await admin(request(statusBody, { headers: { authorization: 'Bearer wrong' } }), context)).status, 401);
assert.equal((await admin(request(statusBody, { method: 'GET', body: undefined }), context)).status, 405);
assert.equal((await admin(request({ action: 'retry-rejected', key: applicationKey(base), data: { ...base, business_name: 'tampered' } }), context)).status, 400);
assert.equal((await admin(request({ ...statusBody, key: '../../private' }), context)).status, 400);
assert.equal((await admin(request({ ...statusBody, padding: 'x'.repeat(1048577) }), context)).status, 413);
assert.equal((await admin(request({ action: 'retry-rejected', key: applicationKey(base), data: base }), context)).status, 200);
assert.equal(first.messages.length, 3, 'authenticated retry also skips accepted recipients');
const response = await admin(request(statusBody), context);
assert.equal(response.headers.get('cache-control'), 'no-store');
assert(!response.headers.has('access-control-allow-origin'));
assert(!JSON.stringify(await response.json()).includes(base.email));
const beforeDiagnostic = first.store.records.size;
const diagnostic = await admin(request({ action: 'verify-ledger' }), context);
assert.equal(diagnostic.status, 200);assert.equal((await diagnostic.json()).createOnce, true);
assert.equal(first.store.records.size, beforeDiagnostic);assert.equal(first.messages.length, 3);
let verified = 0, connectionSends = 0;
const connectionAdmin = createMailAdmin({ ...first.deps, createTransport: () => ({ async verify() { verified++; return true; }, async sendMail() { connectionSends++; throw new Error('No sending allowed'); }, close() {} }) });
const connection = await connectionAdmin(request({ action: 'verify-connection' }), { deploy: { context: 'production', id: 'fixture-deploy' } });
assert.equal(connection.status, 200);assert.equal((await connection.json()).deployID, 'fixture-deploy');
assert.equal(verified, 1);assert.equal(connectionSends, 0);
const missingConnection = createMailAdmin({ ...first.deps, getEnv: key => key === 'APPLICATION_SMTP_PASSWORD' ? undefined : getEnv(key) });
const incomplete = await missingConnection(request({ action: 'verify-connection' }), context);
assert.equal(incomplete.status, 409);assert.equal((await incomplete.json()).status, 'incomplete');
console.log('PASS: per-recipient To/Cc delivery, 67 answers, four receipt languages, concurrent replay, selective retries, SMTP ambiguity, lost outcomes, storage failures, no PII in ledger, MIME envelopes and protected operations. No email sent.');

const { createSubmissionHandler } = await import('../netlify/lib/application-event.mjs');
const eventHarness = harness();const eventLogs = [];
const receiver = createSubmissionHandler({ ...eventHarness.deps, log: row => eventLogs.push(row) });
const eventRequest = () => new Request('https://www.mtelkinc.com/.netlify/functions/submission-created', { method: 'POST', body: JSON.stringify({ payload: { id: '000000000000000000000001', form_name: 'dealer-application', data: base } }) });
assert.equal((await receiver(eventRequest(), context)).status, 204);
assert.equal(eventHarness.messages.length, 3);assert.equal(eventLogs[0].submissionID, '000000000000000000000001');
assert(!JSON.stringify(eventLogs).includes(base.email));
assert.equal((await receiver(eventRequest(), { deploy: { context: 'deploy-preview' } })).status, 404);
assert.equal((await receiver(new Request('https://www.mtelkinc.com'), context)).status, 405);
assert.equal((await receiver(new Request('https://www.mtelkinc.com', { method: 'POST', body: '{}' }), context)).status, 400);
assert.equal(eventHarness.messages.length, 3);
console.log('PASS reserved event payload routing, private record correlation, preview isolation and malformed-event guards. Platform JWS enforcement is checked separately on the host.');
