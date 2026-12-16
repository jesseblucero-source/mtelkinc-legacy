import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applicationKey } from '../netlify/lib/application-delivery.mjs';

// Read-only hosted-storage checks and a deliberately disabled dispatch probe.
// No Forms POST, applicant data, SMTP login or test email is involved.
let stage = 'settings';
try {
  if (process.argv.length !== 2) throw new Error();
  let token = process.env.APPLICATION_MAIL_ADMIN_TOKEN;
  if (!token || token.length < 43) {
    const file = process.env.APPLICATION_MAIL_ADMIN_TOKEN_FILE || fileURLToPath(new URL('../.netlify/application-mail-admin-token', import.meta.url));
    const info = statSync(file); assert(info.isFile() && (info.mode & 0o077) === 0);
    token = readFileSync(file, 'utf8').trim();
  }
  assert(token.length >= 43);
  const endpoint = 'https://www.mtelkinc.com/.netlify/functions/application-mail-admin';
  const fixture = { application_form: 'dealer-application', application_reference: 'MTELK-NO-SEND-RUNTIME-CHECK' };
  const key = applicationKey(fixture);
  const post = (body, auth = true) => fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55000),
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  stage = 'unauthenticated-admin'; assert.equal((await post({ action: 'status', key }, false)).status, 401);
  stage = 'private-status'; const before = await post({ action: 'status', key }); assert.equal(before.status, 200);
  const beforeState = await before.json();
  assert(beforeState.recipients.every(row => row.status === 'unattempted'));
  assert.equal(beforeState.sendingEnabled, false);
  assert(beforeState.runtimeNodeMajor >= 24);
  stage = 'private-ledger-create-once'; const ledger = await post({ action: 'verify-ledger' });
  assert.equal(ledger.status, 200);const ledgerState = await ledger.json();
  assert(ledgerState.createOnce && ledgerState.readBack && ledgerState.emailsSent === 0);
  stage = 'disabled-probe'; const disabled = await post({ action: 'retry-rejected', key, data: fixture });
  assert.equal(disabled.status, 409); assert.equal((await disabled.json()).status, 'disabled');
  stage = 'after-disabled-probe'; const after = await post({ action: 'status', key }); assert.equal(after.status, 200);
  assert((await after.json()).recipients.every(row => row.status === 'unattempted'));
  stage = 'unsigned-event'; const event = await fetch('https://www.mtelkinc.com/.netlify/functions/submission-created', {
    method: 'POST', body: JSON.stringify({ payload: { form_name: 'dealer-application', data: fixture } }),
    headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(55000),
  });
  assert([400, 401, 403, 404, 405].includes(event.status));
  console.log(JSON.stringify({ privateStatusRead: true, unauthenticatedAdminRejected: true,
    privateCreateOnceVerified: true,
    sendingDisabledAtRuntime: true, disabledProbeCreatedNoClaims: true, unsignedEventRejected: true,
    unsignedEventStatus: event.status, runtimeNodeMajor: beforeState.runtimeNodeMajor,
    emailsSent: 0, formSubmissionsSent: 0, inboxDeliveryVerified: false }, null, 2));
} catch {
  console.error('Hosted application mail verification failed at '+stage+'. Credentials, response bodies and applicant data were not printed. No inbox delivery is confirmed.');
  process.exitCode = 1;
}
