# MT E.L.K., INC. v1.5.0

This release introduces gated company email delivery for dealer/distributor applications. It preserves Netlify Forms, the existing questionnaire and signatures, PDF tools, application URLs and native staff alerts. One hidden field identifies the form/language reliably after Netlify processes its own special form-name control.

The private delivery service separates Phillip, Jesse and applicant envelopes, keeps true To/Cc staff headers, and produces minimal applicant receipts in English, French, Spanish and German. Immutable per-recipient records suppress concurrent/replayed sends. Explicit SMTP rejection is recoverable through protected operator commands; uncertain delivery is held for review. The private ledger contains hashes, roles and fixed delivery states, not answers or addresses.

Company sending stays disabled until the actual SMTP provider connection, mail DNS and recipient inboxes are verified. Deployment of this infrastructure does not mean that company notifications or applicant confirmations are working. See [Application mail handoff](application-mail-handoff.md) for the activation and recovery procedures.

The public Ecwid identity snapshot was refreshed read-only. Its 57 product IDs, names, descriptions, categories, images and destinations match the previous snapshot. The current public response additionally supplies the company's brand, which is normalized to MT E.L.K., INC. in generated metadata. Prices, stock, checkout, payments and merchant settings remain in the existing live store. The snapshot uses UTC dates; publish-age calculations use the same time basis.

Fixture tests cover mail content, minimal localized receipts, TLS, concurrent events, partial delivery, selective retry, unknown acceptance, lost outcomes, private storage failure and authenticated operations. They send no email. Four application languages passed Chromium and WebKit checks at phone, tablet and desktop widths, with intercepted submission responses and no automated accessibility findings in the tested error/review states. These checks are not physical device certification or evidence of inbox delivery.

Source documents and historical scans remain unchanged. The original v1.0.0 tag is preserved. No new paid provider, database, marketing campaign, merchant configuration or domain migration is introduced.

Hosted acceptance: Node 24 runtime, protected status access, actual create-once/read-back behavior, disabled dispatch without claims, and rejection of unsigned event calls were verified. The protected connection check reports incomplete SMTP setup. No test email or real form submission was sent in this release. A broader retained training check timed out; it is not counted as passed.
