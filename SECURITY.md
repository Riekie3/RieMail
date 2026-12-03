# Security Policy

## Reporting a vulnerability

Please do not report security problems in public issues. Open a [private security advisory](https://github.com/Riekie3/RieMail/security/advisories/new) instead.

Include a description, steps to reproduce and the possible impact.

## Supported versions

Only the latest release receives fixes.

## Security model

- Mail, settings and credentials are stored in a local SQLite database. RieMail runs no backend servers.
- Passwords, tokens and API keys are encrypted with AES-256-GCM. The key file is stored on the same PC.
- HTML email is sanitized with DOMPurify and shown in a sandboxed iframe without scripts.
- Remote images are blocked by default.
- No telemetry or analytics.
