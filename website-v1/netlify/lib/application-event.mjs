import { notifyApplication } from './application-delivery.mjs';

// Netlify's reserved submission-created event route enforces the platform JWS
// before invocation. Keep the handler a callable Request/Context function: the
// currently hosted bootstrap rejects the newer default event-object shape.
export function createSubmissionHandler(dependencies) {
  return async (request, context) => {
    if (context?.deploy?.context !== 'production') return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    let payload;
    try { ({ payload } = await request.json()); } catch { return new Response(null, { status: 400 }); }
    if (!payload?.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) return new Response(null, { status: 400 });
    const form = payload.form_name || payload.data.application_form;
    const result = await notifyApplication({ data: { ...payload.data, 'form-name': form } }, dependencies);
    const record = { service: 'application-mail', ...result };
    if (/^[a-f0-9]{24}$/i.test(payload.id || '')) record.submissionID = payload.id;
    dependencies.log(record, result.status === 'needs-review');
    return new Response(null, { status: 204 });
  };
}
