<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://ssojet.com/images/logo-white.png">
    <source media="(prefers-color-scheme: light)" srcset="https://ssojet.com/images/logo-black.png">
    <img alt="SSOJet" src="https://ssojet.com/images/logo-black.png" width="220">
  </picture>

# @ssojet/fastify

**Enterprise SSO and OpenID Connect (OIDC) login for Fastify**

<p>
  <a href="https://www.npmjs.com/package/@ssojet/fastify"><img src="https://img.shields.io/npm/v/%40ssojet%2Ffastify" alt="Release"></a>
  <a href="https://www.npmjs.com/package/@ssojet/fastify"><img src="https://img.shields.io/npm/dm/%40ssojet%2Ffastify" alt="Downloads"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
</p>

📚 [Documentation](https://ssojet.com/docs) - 🚀 [Getting Started](#getting-started) - ✨ [Features](#features) - 💬 [Feedback](#feedback)

</div>

---

`@ssojet/fastify` is the official SSOJet login plugin for [Fastify](https://fastify.dev) 5.
It adds Enterprise SSO (SAML and OIDC through SSOJet), encrypted cookie sessions and route
protection to a Fastify app. It is a thin adapter over
[`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js), which owns all login logic
(PKCE, state, nonce, ID token verification, session encryption, open-redirect protection).

## Documentation

- [SSOJet documentation](https://ssojet.com/docs)
- [Examples](./EXAMPLES.md): guards, access tokens, TypeScript, sessions for a SPA, key rotation
- [Runnable sample app](./examples/basic)
- [`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js): the engine this plugin wraps

## Features

- OpenID Connect Authorization Code flow with PKCE, state and nonce
- Four routes mounted for you: `/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/session`
- Encrypted, `HttpOnly`, `SameSite=Lax` session cookie (no `@fastify/session`, no server-side store)
- `request.ssojet` on every request (typed through module augmentation)
- Route guards for `preHandler`: `requiresAuth`, `claimEquals`, `claimIncludes`
- `getAccessToken()` with automatic refresh and cookie rotation
- Open-redirect safe `returnTo` (enforced in `@ssojet/server-js`)
- ESM and CommonJS builds, full TypeScript types

## Why SSOJet?

Enterprise customers want to sign in with their own identity provider (Okta, Microsoft Entra ID,
Google Workspace, OneLogin, and more). SSOJet handles that for you; this plugin is the few lines
of code that connect your Fastify app to it.

## Getting Started

### Requirements

- Node.js 20 or newer
- Fastify 5 (`^5.0.0`)
- An SSOJet application (domain, client ID, client secret)

### Installation

```bash
npm install @ssojet/fastify fastify
```

### Pre-flight

1. In the SSOJet dashboard, add `https://your-app.com/auth/callback` as an allowed callback URL
   (use `http://localhost:3000/auth/callback` for local development).
2. Generate a session key: `openssl rand -base64 32`.
3. Set the environment:

```bash
SSOJET_DOMAIN=your-tenant.auth.ssojet.com
SSOJET_CLIENT_ID=your-client-id
SSOJET_CLIENT_SECRET=your-client-secret
SSOJET_SESSION_ENCRYPTION_KEY=<output of openssl rand -base64 32>
APP_BASE_URL=https://your-app.com
```

### Quick Start

```ts
import Fastify from 'fastify'
import { requiresAuth, ssojet } from '@ssojet/fastify'

const app = Fastify({ logger: true })

// Reads the SSOJET_* and APP_BASE_URL environment variables.
// handlePost serves the POST /auth/logout used by the form below.
await app.register(ssojet, { logout: { handlePost: true } })

app.get('/', async (request, reply) =>
  reply.type('text/html').send(
    request.ssojet.isAuthenticated
      ? `Welcome ${request.ssojet.user?.name}
         <form method="post" action="/auth/logout"><button>Log out</button></form>`
      : '<a href="/auth/login">Log in</a>',
  ),
)

app.get('/profile', { preHandler: requiresAuth() }, async (request) => request.ssojet.user)

await app.listen({ port: 3000 })
```

Register the plugin on the root instance, before your routes. CommonJS works too:
`const { ssojet } = require('@ssojet/fastify')`.

## How it works

```
Browser  ->  Fastify app + @ssojet/fastify  ->  @ssojet/server-js  ->  SSOJet  ->  your customer's IdP
```

1. `GET /auth/login` redirects to SSOJet and sets a short-lived sealed transaction cookie.
2. SSOJet sends the user back to `GET /auth/callback`. The plugin checks state, exchanges the code
   (with the PKCE verifier), verifies the ID token and sets the sealed session cookie.
3. Every later request has `request.ssojet` filled in from that cookie. Nothing is stored on the server.

## API

| Export | Description |
|---|---|
| `ssojet` | The Fastify plugin. `await app.register(ssojet, options?)` |
| `requiresAuth()` | `preHandler`. Browser GET: redirect to `/auth/login?returnTo=...`. Everything else: `401 { "error": "unauthorized" }` |
| `claimEquals(claim, value)` | `preHandler`. `403 { "error": "forbidden" }` unless `user[claim] === value` |
| `claimIncludes(claim, ...values)` | `preHandler`. Claim (array, or space-separated string) must contain every value, else 403 |
| `getAccessToken(request, reply)` | Returns a valid access token, refreshing it and rotating the cookie when needed |
| `request.ssojet` | `{ user, isAuthenticated, session }`, set on every request |
| `app.ssojet.client` | The underlying `SSOJetClient` from `@ssojet/server-js` |
| `CallbackError`, `ConfigError`, `SessionError`, `SSOJetError`, `TokenError` | Error classes re-exported from `@ssojet/server-js` |

### Routes

| Route | Behaviour |
|---|---|
| `GET /auth/login?returnTo=/path` | Starts login. `returnTo` must be a same-site path; anything else becomes `/`. Also forwards `connection_id`, `login_hint`, `connection`, `organization` and `prompt` (see [Per-customer login](#per-customer-login)) |
| `GET /auth/callback` | Completes login, sets the session cookie, redirects to `returnTo`. Failure: `400` when the callback itself is invalid (the IdP returned an `error`, the login transaction cookie is missing or expired, no `code`, `state` mismatch: a `CallbackError`); `500` when the token exchange or ID token check fails. Both answer `{ "error": "authentication_failed" }`; IdP error text is never echoed |
| `POST /auth/logout` | Opt-in with `logout: { handlePost: true }` (or `allowGet: false`). Clears the cookies and redirects with `303` (to SSOJet's logout endpoint when it advertises one). Same-origin requests only, otherwise `403`. `returnTo` from a form field or the query string. See [Logout](#logout) |
| `GET /auth/logout?returnTo=/path` | **Deprecated.** Same as POST but answers `302` and has no cross-site check. On by default; turn it off with `logout: { allowGet: false }` |
| `GET /auth/session` | Always `200`, never cached, never contains tokens (see below) |

All `/auth/*` responses send `Cache-Control: no-store`. The routes are fixed at `/auth/*` and do
not honour a `prefix` passed to `register()`, because the callback URL is registered in SSOJet.

### `GET /auth/session`

For single-page apps (for example `@ssojet/react`) that need to know who is signed in:

```json
{ "isAuthenticated": true,
  "user": { "sub": "user-1", "email": "user@example.com", "name": "Test User", "claims": { "groups": ["eng"] } },
  "expiresAt": 1730000000 }
```

Signed out: `{ "isAuthenticated": false, "user": null }`. `expiresAt` is the access-token expiry
(Unix seconds). `claims` holds the other verified ID token claims. Tokens are never returned.

### Options

Every option is optional. Missing ones are read from the environment. Options win over the environment.

| Option | Environment variable | Notes |
|---|---|---|
| `domain` | `SSOJET_DOMAIN` | Tenant host, e.g. `acme.auth.ssojet.com` |
| `clientId` | `SSOJET_CLIENT_ID` | |
| `clientSecret` | `SSOJET_CLIENT_SECRET` | |
| `appBaseUrl` | `APP_BASE_URL` | Public origin of your app. `https` turns on the cookie `Secure` flag |
| `sessionSecrets` | `SSOJET_SESSION_ENCRYPTION_KEY` | Array of keys (>= 32 chars). First encrypts, all decrypt. Use two to rotate |
| `scope` | | Default `openid profile email offline_access` |
| `authorizationParams` | | Static extra parameters sent on every login request. A key set here wins over the same key forwarded from the `/auth/login` query |
| `clockToleranceSec` | | Default 60 |
| `sessionTtlSec` | | Default 86400 (24 h) |
| `logout` | | `{ allowGet?: boolean, warnOnGet?: boolean, handlePost?: boolean, trustedOrigins?: string[] }`. `allowGet` defaults to `true`, `warnOnGet` to `false`, `handlePost` to `false` (`true` when `allowGet` is `false`). See [Logout](#logout) |
| `rateLimit` | | Opt-in limit on `/auth/login` and `/auth/callback`. Off by default. `true` allows 60 requests a minute per client IP on each route; or pass `@fastify/rate-limit` route options. Over it the route answers `429`. See [Rate limiting](#rate-limiting) |

A missing required value makes `register()` fail with a `ConfigError` that names the variable.

### Rate limiting

`/auth/login` and `/auth/callback` can be rate limited with
[`@fastify/rate-limit`](https://github.com/fastify/fastify-rate-limit), which is installed with
this package. It is **off by default**: unless you set `rateLimit`, no limiter is registered and
the routes behave exactly as in earlier releases. Once enabled it applies only to those two routes
(your other routes are untouched) and answers `429` with `Retry-After` over the limit.

```ts
await app.register(ssojet, { rateLimit: true }) // 60 requests a minute per client IP, per route
await app.register(ssojet, { rateLimit: { max: 20, timeWindow: '1 minute' } })
```

Fields you leave out of the object use the defaults (`max: 60`, `timeWindow: '1 minute'`).

- Behind a proxy or load balancer, create the app with `Fastify({ trustProxy: true })` (or the
  proxy's address), or every visitor shares the proxy's IP and one counter.
- To share counters across several instances, register `@fastify/rate-limit` yourself with a
  Redis store *before* this plugin. The plugin then uses your instance instead of adding its own.

### Per-customer login

`/auth/login` forwards these query parameters to SSOJet, the same list as `@ssojet/hono`:
`connection_id`, `login_hint`, `connection`, `organization` and `prompt`. Anything else on
the query string is ignored.

- `connection_id` sends the user straight to one customer's identity provider.
- `login_hint` takes the user's email and routes to the organization that owns its domain.

```html
<a href="/auth/login?login_hint=ada%40acme.com&returnTo=/dashboard">Continue with SSO</a>
<a href="/auth/login?connection_id=YOUR_CONNECTION_ID">Sign in with Acme</a>
```

This is what `login({ connectionId, loginHint })` in [`@ssojet/react`](https://github.com/ssojet/ssojet-react) sends.
A value set in `authorizationParams` always wins over the same parameter on the query, so a
visitor cannot change a connection you pinned.

## Supported Runtimes

| | Supported |
|---|---|
| Node.js 20, 22, 24 | Yes (tested in CI) |
| Fastify 5 | Yes (`^5.0.0`) |
| Fastify 4 | No. It reached end of life on 2025-06-30 |
| Bun, Deno, edge runtimes | Not supported by this package. Use [`@ssojet/hono`](https://github.com/ssojet/ssojet-hono) |

## Examples

See [EXAMPLES.md](./EXAMPLES.md) and the runnable app in [`examples/basic`](./examples/basic).

## Troubleshooting

| Problem | Fix |
|---|---|
| Invalid callback URL | `APP_BASE_URL` + `/auth/callback` must match the callback URL in the SSOJet dashboard exactly |
| `Missing SSOJet configuration: ...` | Set the named environment variables or pass the options |
| Session not persisting on `http://localhost` | Set `APP_BASE_URL=http://localhost:3000` (plain http). With `https` the browser will not store a `Secure` cookie over http |
| Login loops back to `/` | Cookies blocked, or the app runs behind a proxy with a different public URL than `APP_BASE_URL` |
| `request.ssojet` is undefined in a route | The plugin must be registered before the route and not inside an encapsulated child |

## Logout

`/auth/logout` clears the local session. When SSOJet advertises an OIDC `end_session_endpoint`,
the same route also ends the SSOJet session, with no SDK change.

Log out with a POST form. The plugin serves `POST /auth/logout` once you opt in with
`logout: { handlePost: true }` (or `allowGet: false`, which implies it). By default a POST to that
path reaches your app as before (its own route, or the not-found handler).

```ts
await app.register(ssojet, { logout: { handlePost: true } })
```

```html
<form method="post" action="/auth/logout">
  <input type="hidden" name="returnTo" value="/goodbye" />
  <button type="submit">Log out</button>
</form>
```

`POST /auth/logout` answers `303 See Other` with the same redirect the GET route gives.
`returnTo` is read from the form field, else from the query string, and goes through the same
open-redirect check as login. The plugin reads the body itself (any content type, at most 4 KB,
larger bodies get `413`), so you need no form-body plugin, and your content-type parsers are
not used or changed.

**Cross-site request protection.** The POST route only accepts requests from your own origin (or
from `logout.trustedOrigins`), using standard origin verification (OWASP CSRF Prevention Cheat Sheet, "Fetch Metadata" and
"Verifying Origin With Standard Headers"):

1. `Sec-Fetch-Site: same-origin` or `none` is accepted. Any other value (`same-site`,
   `cross-site`) is refused unless `Origin` is one of `logout.trustedOrigins`.
2. Without it, `Origin` must equal the origin of `APP_BASE_URL` or a trusted origin.
3. With neither header, `Referer` must be on the origin of `APP_BASE_URL` or a trusted origin.
4. Otherwise the answer is `403` and the session is left alone.

No CSRF token is needed: browsers set these headers and page scripts cannot forge them. Behind a
proxy, `APP_BASE_URL` must be the public URL users see.

**A single-page app on another origin.** If your frontend is served from a different origin than
this server (for example `https://app.example.com` calling `https://api.example.com`), list it so
it can log out with POST once GET is turned off:

```ts
await app.register(ssojet, {
  logout: { allowGet: false, trustedOrigins: ['https://app.example.com'] },
})
```

Entries must be exact origins: `scheme://host[:port]`, no path or trailing slash, and `https`
unless the host is `localhost`, `127.0.0.1` or `[::1]` (for example `http://localhost:5173`). An
invalid entry fails registration with `ConfigError`. A form post from that origin needs no CORS;
a `fetch()` with credentials does, and CORS is the app's job (for example with `@fastify/cors`
and `credentials: true` for that origin only).

### GET logout is deprecated

`GET /auth/logout` still works exactly as before, so existing `<a href="/auth/logout">` links keep
working. It is deprecated because any other site can log your users out with it (for example with
an `<img>` tag). Set `logout: { warnOnGet: true }` to have the first GET logout in a process print
one `console.warn` as a reminder to migrate. It is off by default, so your log output does not
change.

```ts
await app.register(ssojet, {
  logout: {
    allowGet: false, // GET /auth/logout answers 405 with `Allow: POST`
    // warnOnGet: true, // or keep GET and print a one-time reminder
  },
})
```

| Option | Default | Effect |
|---|---|---|
| `logout.allowGet` | `true` | Serve `GET /auth/logout`. When `false`, GET answers `405` with `Allow: POST` |
| `logout.warnOnGet` | `false` | Print a one-time deprecation warning when GET is used |
| `logout.handlePost` | `false` (`true` when `allowGet` is `false`) | Serve `POST /auth/logout`. When `false`, POST reaches your app as before. `allowGet: false` with `handlePost: false` throws at registration |
| `logout.trustedOrigins` | `[]` | Extra exact origins allowed to `POST /auth/logout`, for a frontend on another origin |

**Migrating.** Replace logout links with the form above, then set `logout: { allowGet: false }`.
The next major version will default `allowGet` to `false` and `handlePost` to `true`. A deprecated
link looks like this and
keeps working until then:

```html
<!-- Deprecated: works while logout.allowGet is true (the default in 0.x). -->
<a href="/auth/logout">Log out</a>
```

If your app already registers its own `POST /auth/logout` route, that route keeps working
unchanged, even with `handlePost` on: the plugin only answers `POST /auth/logout` when no app
route matches.

## API Reference

Types ship with the package (`SsojetOptions`, `SSOJetContextValue`, `SessionResponse`,
`SessionData`, `UserClaims`). The source in [`src/`](./src) is small and documented.

## Related SDKs

- [`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js): framework-free login engine
- [`@ssojet/hono`](https://github.com/ssojet/ssojet-hono): Hono middleware

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Please open an issue before a large pull request.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/ssojet/ssojet-fastify/issues).

## Vulnerability Reporting

Please do not open public issues for security problems. Follow [SECURITY.md](./SECURITY.md).

## About SSOJet

SSOJet is a developer-first identity platform that helps B2B SaaS companies add enterprise
authentication (SSO, SCIM, Directory Sync, MFA) without rebuilding their login. Learn more at
[ssojet.com](https://ssojet.com).

## License

MIT, see [LICENSE](./LICENSE).
