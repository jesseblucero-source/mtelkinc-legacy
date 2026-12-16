import { getStore } from '@netlify/blobs';

export const mailStoreName = 'mtelk-application-mail-production-v1';
export function privateMailStore() {
  // Production callers only. No public serving route; no application answers.
  return getStore({ name: mailStoreName, consistency: 'strong' });
}
