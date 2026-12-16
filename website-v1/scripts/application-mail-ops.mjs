import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { readFileSync, statSync } from 'node:fs';
import { applicationForms, applicationKey } from '../netlify/lib/application-delivery.mjs';

const siteID = '2235167f-7f96-4631-a741-1394bfa6b8d0';
const endpoint = 'https://www.mtelkinc.com/.netlify/functions/application-mail-admin';
const exec = promisify(execFile);

// Read one existing record with CLI-managed authentication. No CLI configuration
// files are read and no applicant answers or credentials are printed or saved.
export async function submissionForRecovery(id, api) {
  if (!/^[a-f0-9]{24}$/i.test(id || '')) throw new Error('A Netlify submission ID is required.');
  const [submission, forms] = await Promise.all([
    api('listFormSubmission', { submission_id: id }), api('listSiteForms', { site_id: siteID }),
  ]);
  if (!submission || Array.isArray(submission) || submission.id !== id || !submission.data) throw new Error('Stored submission not confirmed.');
  const form = forms.find(value => value.id === submission.form_id && applicationForms.has(value.name));
  if (!form || (form.site_id && form.site_id !== siteID)) throw new Error('Submission is not an application for this project.');
  if (submission.spam === true || submission.state === 'spam') throw new Error('Spam submissions cannot be mailed.');
  const data = { ...submission.data, 'form-name': form.name };
  // Old stored applications predate the explicit routing field. The trusted
  // Netlify form ID establishes their route; a conflicting new value is refused.
  if (data.application_form && data.application_form !== form.name) throw new Error('Stored application routing does not match its Netlify form.');
  return { data, key: applicationKey(data) };
}

export async function runMailOps(args, { getEnv = key => process.env[key], api, fetcher = fetch, output = value => console.log(JSON.stringify(value, null, 2)) } = {}) {
  const action = args[0];
  if (action === 'connection' ? args.length !== 1 : !['status', 'retry'].includes(action) || !args[1] || args.some((arg, i) => i > 1 && arg !== '--verified-in-forms')) throw new Error('Use connection, status <submission-id>, or retry <submission-id> --verified-in-forms.');
  if (action === 'retry' && !args.includes('--verified-in-forms')) throw new Error('Check the record is a verified submission in Netlify Forms, then use --verified-in-forms.');
  const token = getEnv('APPLICATION_MAIL_ADMIN_TOKEN');
  if (!token || token.length < 43) throw new Error('Inject the private production APPLICATION_MAIL_ADMIN_TOKEN securely.');
  if (action === 'connection') {
    const response = await fetcher(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'verify-connection' }),
    });
    const result = await response.json();
    if (!['incomplete','invalid-settings','unconfirmed','verified','failed'].includes(result.status) || result.emailsSent !== 0) throw new Error('Connection verification not confirmed.');
    output({ status: result.status, emailsSent: 0, inboxDeliveryVerified: false });
    return response.ok && result.status === 'verified' ? 0 : 1;
  }
  const record = await submissionForRecovery(args[1], api);
  const response = await fetcher(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: action === 'status' ? 'status' : 'retry-rejected', key: record.key, ...(action === 'retry' ? { data: record.data } : {}) }),
  });
  const result = await response.json();
  // Do not echo a changed/intercepted server's arbitrary response body.
  if (result.key !== record.key || !Array.isArray(result.recipients)) throw new Error('Delivery service did not return a verified status.');
  const statuses = new Set(['accepted', 'rejected', 'uncertain', 'unattempted', 'invalid-email']);
  if (result.recipients.some(row => !['phillip', 'jesse', 'applicant'].includes(row.role) || !statuses.has(row.status))) throw new Error('Unrecognized delivery status.');
  output({ key: record.key, recipients: result.recipients.map(row => ({ role: row.role, status: row.status })),
    inboxDeliveryVerified: false, note: 'SMTP acceptance is not inbox delivery. Uncertain attempts require provider/inbox review before any resend.' });
  return response.ok && (action === 'status' || result.recipients.every(row => row.status === 'accepted')) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--help')) {
    console.log('MT E.L.K., INC. private application mail operations\n'
      + 'connection : verify hosted SMTP authentication and TLS without sending\n'
      + 'status <Netlify-submission-id> : inspect only, never sends\n'
      + 'retry <Netlify-submission-id> --verified-in-forms : send unattempted recipients and retry explicit rejections; skip accepted/uncertain\n'
      + 'Run with the production APPLICATION_MAIL_ADMIN_TOKEN injected securely, e.g. through netlify dev:exec --context production.\n'
      + 'Authenticate the Netlify CLI normally. NETLIFY_CLI_JS may select its JS entry point. No secrets in command arguments.');
  } else {
    try {
      // Netlify secret values may be redacted on API reads. A trusted local
      // operator can use an owner-only file outside Git and the publish folder.
      let token = process.env.APPLICATION_MAIL_ADMIN_TOKEN;
      if (!token || token.length < 43) {
        const file = process.env.APPLICATION_MAIL_ADMIN_TOKEN_FILE || fileURLToPath(new URL('../.netlify/application-mail-admin-token', import.meta.url));
        const info = statSync(file);
        if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error('Operator credential file is not private.');
        token = readFileSync(file, 'utf8').trim();
      }
      const api = async (operation, data) => {
        const cli = process.env.NETLIFY_CLI_JS;
        const executable = cli ? process.execPath : 'netlify';
        const args = [...(cli ? [cli] : []), 'api', operation, '--data', JSON.stringify(data)];
        try {
          const { stdout } = await exec(executable, args, { maxBuffer: 8 * 1024 * 1024, timeout: 60000 });
          return JSON.parse(stdout);
        } catch { throw new Error('Authenticated Netlify record lookup failed. No applicant data was printed.'); }
      };
      process.exitCode = await runMailOps(process.argv.slice(2), { api, getEnv: key => key === 'APPLICATION_MAIL_ADMIN_TOKEN' ? token : process.env[key] });
    } catch {
      console.error('Application mail operation did not complete. Check command arguments, verified Forms status, private credentials and service availability. No delivery is confirmed.');
      process.exitCode = 1;
    }
  }
}
