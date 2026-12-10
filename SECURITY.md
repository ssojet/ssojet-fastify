# Security Policy

## Supported versions

Only the latest released minor version of `@ssojet/fastify` receives security fixes.

## Reporting a vulnerability

Please do not open a public issue. Report privately through GitHub:
[Report a vulnerability](https://github.com/ssojet/ssojet-fastify/security/advisories/new),
or email support@ssojet.com.

Include what you found, how to reproduce it and the affected version. We aim to acknowledge a
report within 3 business days and will keep you updated until it is fixed and disclosed.

## Scope

This package is a thin adapter. Token, session and redirect protections live in
[`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js); issues there are handled in that repo.
