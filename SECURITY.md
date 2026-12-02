# Security

The project is experimental and has no long-term support release or guaranteed response time. Use the latest published version and review its known limitations before relying on it.

## Reporting a vulnerability

On GitHub, use **Security → Advisories → Report a vulnerability** if private vulnerability reporting is enabled. If that entry is unavailable, open a public issue asking for a private reporting channel without including exploit details, sensitive logs, credentials, or captured pixels. Wait for a private channel before sending those details.

A useful private report includes the affected version, reproduction conditions, impact, and a minimal generated fixture. Do not attach another person's screen content. Do not use public issues for confidential vulnerability details.

## Scope

Screen capture processes potentially sensitive pixels. Diagnostic files can contain display geometry, timing, and local paths; inspect them before sharing. Do not assume window-capture exclusion is effective merely because an API property was set. See [capture-exclusion limits and checks](Docs/CaptureExclusion.md).

Dependency advisories and license compliance are separate checks. Maintainers should run `pnpm audit` and review the Electron security releases before each release; a clean audit result is not a security guarantee.
