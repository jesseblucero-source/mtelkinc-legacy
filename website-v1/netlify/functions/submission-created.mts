import nodemailer from 'nodemailer';
import { createSubmissionHandler } from '../lib/application-event.mjs';
import { privateMailStore } from '../lib/application-mail-store.mjs';

// Reserved event name: Netlify rejects unsigned external invocations.
export default createSubmissionHandler({
  getEnv: (key: string) => Netlify.env.get(key),
  createTransport: nodemailer.createTransport,
  getStore: privateMailStore,
  log: (record: object, failed: boolean) => (failed ? console.error : console.log)(JSON.stringify(record)),
});
