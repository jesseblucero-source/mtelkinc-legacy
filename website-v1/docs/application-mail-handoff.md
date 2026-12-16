# MT E.L.K., INC. application email handoff

## Release state

Version 1.5.0 prepares private mail delivery infrastructure. The event entrypoint uses Netlify’s documented reserved submission-created filename with a callable Request/Context handler; the hosted bootstrap rejected the newer event-object shape. Unsigned external calls must be rejected by Netlify before activation. Production sending must remain explicitly disabled until the company mailbox connection, sender authentication and actual inbox delivery are verified. A passing fixture test or SMTP acceptance is not inbox delivery. The original V1 tag is preserved.

Netlify Forms remains the application system of record. The 67 questions, EIN handling, eight signature fields, conditional review, PDF/download tools and existing receipt routes remain. One hidden `application_form` field makes language/form routing explicit, bringing each form to 85 registered fields. It does not collect additional personal information. Older records can be routed using their authenticated Netlify form ID.

## Routing and privacy

From: Jesse | MT E.L.K., INC. <jesse@mtelkinc.com>. Staff headers: To phillip@elkinc.com; Cc jesse@elkinc.com. The full submitted application, including signature metadata, is in the staff message. Each staff recipient gets an independent SMTP envelope with the original To/Cc headers so a rejected recipient can be retried independently.

The applicant receives a minimal receipt in the application's English, French, Spanish or German language. Receipts contain the reference and localized support link, not EIN, device details or questionnaire answers. Submission is not approval. SMTP credentials, raw errors and answers never enter delivery logs.

The private site-scoped Netlify Blobs store `mtelk-application-mail-production-v1` holds only hashed delivery identifiers, recipient roles, timestamps and fixed status categories. It never stores the application body or email addresses. There is no public blob-serving route. Preview/non-production functions do not access the production store.

## Replay and recovery

Create-once claims deduplicate each recipient. Claims and outcomes are immutable; no mutable locks, counters, expiring claims or read/modify/write blob updates are used. Explicit rejection can create a new deterministic attempt claim; concurrent retries contend for that same create-once key. Accepted recipients are skipped. Platform event replay alone does not initiate a rejected-recipient retry.

A timeout during DATA, socket loss, missing provider acknowledgement, or crash before an outcome is recorded remains uncertain. The claim is never reclaimed on a timer. Check provider logs and inboxes before any manual resend. Deterministic Message-ID values aid tracing but cannot guarantee exactly-once delivery or inbox placement with SMTP.

The operations endpoint requires a private bearer credential of at least 43 characters, production context, POST JSON, a matching delivery fingerprint, bounded request size and an IP rate limit. It uses no cookies or cross-origin access. Keep APPLICATION_MAIL_ADMIN_TOKEN in production Functions scope and inject it securely for trusted operator commands. Netlify may redact secret values on API reads; the operator CLI also supports an owner-only .netlify/application-mail-admin-token file or APPLICATION_MAIL_ADMIN_TOKEN_FILE. The local file is ignored by Git and excluded from publication. Never put it in website JavaScript, chat, command arguments or Git.

Authenticate the Netlify CLI normally. In the linked project, with the operator credential securely available:

```sh
netlify dev:exec --context production node scripts/application-mail-ops.mjs status <submission-id>
netlify dev:exec --context production node scripts/application-mail-ops.mjs retry <submission-id> --verified-in-forms
```

The status command never sends mail. Recovery reads one exact stored submission through authenticated CLI API operations and checks its form against the site's current registered forms. Before a retry, confirm it is in Verified submissions in Netlify, not Spam. The retry command sends unattempted recipients and explicit rejections, and skips accepted or uncertain attempts. It prints only roles/statuses and a private fingerprint. It cannot prove inbox placement.

Use Netlify Functions logs for `service: application-mail`, and Data & Storage → Blobs for private attempt records. Treat `needs-review`, `uncertain`, `invalid-email` and configuration/ledger failures as unresolved work. Native Netlify staff notifications remain the fallback; do not remove them until company delivery is proven and duplicate-alert preferences are settled.

## Activation and acceptance

1. Confirm Jesse's actual mailbox provider. Add APPLICATION_SMTP_HOST, APPLICATION_SMTP_PORT (465 or 587) and APPLICATION_SMTP_PASSWORD securely in Netlify, production Functions scope. The From and SMTP username already exist; verify them without printing credentials.
2. Confirm incoming MX and provider-required SPF/DKIM/DMARC. Do not guess a host from another domain or publish guessed DNS records. Verify the authorized From address and reply handling with the actual provider.
3. Run `node scripts/application-mail-ops.mjs connection` against the disabled hosted deployment after redeploying to capture the newly entered Functions-scoped SMTP settings. This keeps the password inside Netlify. `pnpm verify:mail` remains available in a trusted local environment with settings injected securely. It authenticates with TLS and sends no message. A verified connection alone does not validate From permission or delivery.
4. Run `pnpm test:mail`, the four-language browser suite and the retained public-site checks. Refresh/review the public Ecwid catalog when the seven-day publish guard requires it. Source facts remain in Ecwid; do not change checkout or merchant settings.
5. `python3 scripts/package-application-mail.py --stage-disabled` can prepare infrastructure with sending disabled. An active package requires APPLICATION_MAIL_ENABLED=true, the private operator credential and a passing SMTP preflight. Inside releases/application-mail run pnpm install --prod --frozen-lockfile --ignore-scripts before publishing. Runtime dependencies must be inside that deploy base; do not link node_modules from its parent. Publish from this wrapper, with both private functions, not the static-only release wrapper. Use current Netlify CLI 27.29.0 or newer. For prepared artifacts use --prod --no-build --skip-functions-cache, then verify actual hosted environment and runtime. For a local build, select --context production. The prepared wrapper runs verify-package.mjs as its local build command, which validates the already generated public files without rebuilding the website. Current CLI rejects combining --no-build with --context. Manual CLI deploy context otherwise defaults to dev. Configure AWS_LAMBDA_JS_RUNTIME=nodejs24.x in production Builds and Functions scope, and verify the actual hosted runtime. Environment values are frozen per deployment; verify production scope before deploying.
6. Retain native alerts. With a specifically authorized labeled test and approved applicant address, submit through the real form. Confirm the exact Netlify record contains all applicable answers, signature metadata, reference and route; check Spam if missing. Verify the platform event produces the same fingerprint as the authenticated saved record.
7. Inspect actual recipient inboxes: Phillip's full application and headers, Jesse's Cc copy, and the applicant's selected-language receipt. Record Message-ID and Received evidence privately, without publishing application data. Check provider acceptance, bounce handling and sender authentication separately. Verify selective recovery using controlled failures, not an unannounced real applicant resend.

Only after these checks may company notifications and applicant confirmations be called working. Live test emails require authorization; ordinary fixture tests send none. Do not change paid infrastructure or payment operations.

Netlify's active production Git source is separate from the GitHub snapshot. A later production-source push can replace a manual deploy. Keep that source reconciliation/locking decision visible; do not silently reconnect repositories or restore an older deploy.

## Repeatable checks

`pnpm test:mail` covers full staff content, safe HTML/headers, four receipt languages, TLS/preflight failures, concurrent duplicate events, partial acceptance, selective retries, missing outcomes, unavailable private storage, redacted records, protected operations and real local MIME generation. These checks use fixture storage and fake transports. Bundle both .mts entrypoints with esbuild as a separate check. Hosted Blobs and platform-event behavior require deployment verification; inbox delivery requires actual recipient evidence.
