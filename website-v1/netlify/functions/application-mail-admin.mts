import type { Config } from '@netlify/functions';
import nodemailer from 'nodemailer';
import { createMailAdmin } from '../lib/application-mail-admin.mjs';
import { privateMailStore } from '../lib/application-mail-store.mjs';

// Operations-only bearer secret, never a client-side token. No public mailbox UI.
export default createMailAdmin({
  getEnv: (key: string) => Netlify.env.get(key),
  createTransport: nodemailer.createTransport,
  getStore: privateMailStore,
});
export const config: Config = {
  rateLimit: { action: 'rate_limit', aggregateBy: ['domain', 'ip'], windowSize: 60, windowLimit: 10 },
};
