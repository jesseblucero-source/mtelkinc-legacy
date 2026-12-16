import { createHash } from 'node:crypto';
import { buildNotification, buildApplicantReceipt, smtpSettings } from './application-notification.mjs';

export const applicationForms = new Set(['dealer-application', 'dealer-application-fr', 'dealer-application-es', 'dealer-application-de']);
const digest = value => createHash('sha256').update(value).digest('hex');
const providerFields = new Set(['ip', 'user_agent', 'referrer', 'subject', 'application_form', 'bot-field', 'g-recaptcha-response']);
const roles = ['phillip', 'jesse', 'applicant'];
const domain = 'mtelkinc.com';

// The same submitted answers produce the same private delivery key on event replay.
// Do not use an applicant-chosen reference alone as an idempotency key.
export function normalizeApplication(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const name = data.application_form || data['form-name'];
  if (!applicationForms.has(name) || (data['form-name'] && data['form-name'] !== name)) return null;
  return { ...data, 'form-name': name };
}

export function applicationKey(input) {
  const data = normalizeApplication(input);
  if (!data) throw new Error('Unsupported application.');
  return digest(JSON.stringify(Object.entries(data).filter(([key, value]) => !providerFields.has(key) && value != null && value !== '')
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
}

function prefixFor(key, role) {
  if (!/^[a-f0-9]{64}$/.test(key) || !roles.includes(role)) throw new Error('Invalid delivery key.');
  return `v1/${key}/${role}`;
}
const successor = attempt => digest(`${attempt}/retry-after-explicit-rejection`);

// Immutable create-once claim and outcome objects. No mutable locks, counters,
// expirations, overwrites or read/modify/write blob records. A missing outcome
// stays uncertain, even after a process crash; it is never reclaimed by a timer.
export async function inspectRecipient(store, key, role) {
  const prefix = prefixFor(key, role);
  let attempt = 'first';
  for (let depth = 0; depth < 32; depth++) {
    const claim = await store.get(`${prefix}/${attempt}/claim`, { type: 'json' });
    if (!claim) return { role, status: 'unattempted', attempt };
    const outcome = await store.get(`${prefix}/${attempt}/outcome`, { type: 'json' });
    if (!outcome) return { role, status: 'uncertain', attempt, category: 'no-durable-outcome' };
    if (outcome.version !== 1 || !['accepted', 'rejected', 'uncertain'].includes(outcome.status)) {
      throw new Error('Invalid private delivery outcome.');
    }
    if (outcome.status !== 'rejected') return { role, attempt, ...outcome };
    const next = successor(attempt);
    if (!await store.get(`${prefix}/${next}/claim`, { type: 'json' })) {
      return { role, attempt, ...outcome, nextAttempt: next };
    }
    attempt = next;
  }
  return { role, status: 'uncertain', category: 'attempt-limit' };
}

export async function inspectApplication(store, key) {
  return { key, recipients: await Promise.all(roles.map(role => inspectRecipient(store, key, role))) };
}

// SMTP acceptance is not inbox delivery. Only explicit nonacceptance is retryable.
// A DATA timeout, socket loss, unexpected reply or lost outcome is uncertain.
export function classifyMailError(error) {
  const responseCode = Number(error?.responseCode);
  if (responseCode >= 400 && responseCode <= 599) return { status: 'rejected', category: 'smtp-rejected' };
  if (['EAUTH', 'EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETLS',
    'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(error?.code)) {
    return { status: 'rejected', category: 'connection-not-accepted' };
  }
  return { status: 'uncertain', category: 'acceptance-unknown' };
}

async function deliverRecipient(store, key, role, message, address, transport, now, retryRejected) {
  const previous = await inspectRecipient(store, key, role);
  if (previous.status === 'accepted' || previous.status === 'uncertain') return previous;
  if (previous.status === 'rejected' && !retryRejected) return previous;
  const attempt = previous.status === 'rejected' ? previous.nextAttempt : previous.attempt;
  const prefix = `${prefixFor(key, role)}/${attempt}`;
  const claim = await store.setJSON(`${prefix}/claim`, { version: 1, startedAt: now().toISOString() }, { onlyIfNew: true });
  if (!claim.modified) return inspectRecipient(store, key, role);
  let outcome;
  try {
    // A separate envelope per recipient prevents a partial RCPT acceptance from
    // replaying a message to the recipient already accepted. To/Cc headers remain.
    const result = await transport.sendMail({
      ...message,
      messageId: `<${key}-${role}@${domain}>`,
      envelope: { from: message.from.address, to: [address] },
    });
    const accepted = result.accepted?.some(value => String(value).toLowerCase() === address.toLowerCase());
    const rejected = result.rejected?.some(value => String(value).toLowerCase() === address.toLowerCase());
    outcome = accepted ? { status: 'accepted', category: 'smtp-accepted' }
      : rejected ? { status: 'rejected', category: 'recipient-rejected' }
        : { status: 'uncertain', category: 'acceptance-unknown' };
  } catch (error) {
    outcome = classifyMailError(error);
  }
  // Persist before moving on. If this write fails, the permanent claim prevents
  // a later invocation from guessing that it is safe to send again.
  const receipt = { version: 1, ...outcome, recordedAt: now().toISOString() };
  const saved = await store.setJSON(`${prefix}/outcome`, receipt, { onlyIfNew: true });
  if (!saved.modified) throw new Error('Private delivery outcome conflict.');
  return { role, attempt, ...receipt };
}

export async function notifyApplication(event, { getEnv, createTransport, getStore, now = () => new Date(), retryRejected = false }) {
  const data = normalizeApplication(event?.data);
  if (!data) return { status: 'ignored' };
  if (getEnv('APPLICATION_MAIL_ENABLED') !== 'true') return { status: 'disabled' };
  const key = applicationKey(data);
  let transport;
  try {
    const settings = smtpSettings(getEnv);
    const store = getStore(); // Must be a private, strongly consistent site store.
    const staff = buildNotification(data, settings.from, now());
    const applicant = buildApplicantReceipt(data, settings.from);
    const plan = [
      ['phillip', staff, 'phillip@elkinc.com'],
      ['jesse', staff, 'jesse@elkinc.com'],
      ...(applicant ? [['applicant', applicant, applicant.to]] : []),
    ];
    transport = createTransport(settings.transport);
    // Only three envelopes, in parallel, so the operator endpoint does not wait
    // through three sequential provider connection timeouts. Await every lane,
    // including failed ledger writes, before closing the transport.
    const settled = await Promise.allSettled(plan.map(([role, message, address]) =>
      deliverRecipient(store, key, role, message, address, transport, now, retryRejected)));
    const recipients = settled.map((result, i) => result.status === 'fulfilled' ? result.value
      : { role: plan[i][0], status: 'uncertain', category: 'ledger-unavailable' });
    if (!applicant) recipients.push({ role: 'applicant', status: 'invalid-email' });
    return { key, status: recipients.every(item => item.status === 'accepted') ? 'smtp-accepted' : 'needs-review', recipients };
  } catch {
    // No raw error, answers, email addresses, tax IDs or credentials in logs.
    return { key, status: 'needs-review', category: 'configuration-or-ledger-failure' };
  } finally {
    try { transport?.close?.(); } catch { /* Redact provider errors. */ }
  }
}
