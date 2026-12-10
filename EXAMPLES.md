# Examples

Runnable app: [`examples/basic`](./examples/basic).

## Contents

- [Protect routes](#protect-routes)
- [Role and group checks](#role-and-group-checks)
- [Call an API with the access token](#call-an-api-with-the-access-token)
- [TypeScript](#typescript)
- [Sessions for a single-page app](#sessions-for-a-single-page-app)
- [Explicit configuration](#explicit-configuration)
- [Rotate session keys](#rotate-session-keys)
- [Use the client directly](#use-the-client-directly)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [Handling errors](#handling-errors)

## Protect routes

```ts
import { requiresAuth } from '@ssojet/fastify'

// One route
app.get('/dashboard', { preHandler: requiresAuth() }, async (request) => ({
  hello: request.ssojet.user?.email,
}))

// A group of routes
app.register(async (scope) => {
  scope.addHook('preHandler', requiresAuth())
  scope.get('/settings', async () => ({ page: 'settings' }))
  scope.get('/billing', async () => ({ page: 'billing' }))
})
```

Browsers (`GET` or `HEAD` with `Accept: text/html`) are redirected to
`/auth/login?returnTo=<original url>`. API clients get `401 {"error":"unauthorized"}`.

## Role and group checks

Put `requiresAuth()` first. The claim guards return `403 {"error":"forbidden"}`.

```ts
import { claimEquals, claimIncludes, requiresAuth } from '@ssojet/fastify'

app.get('/admin', { preHandler: [requiresAuth(), claimEquals('role', 'admin')] }, async () => 'ok')

// Every listed value must be present. Works on array claims and on space-separated strings.
app.get('/ops', { preHandler: [requiresAuth(), claimIncludes('groups', 'eng', 'ops')] }, async () => 'ok')
```

Which claims exist depends on what your identity provider sends to SSOJet. Check
`GET /auth/session` while signed in to see yours.

## Call an API with the access token

```ts
import { getAccessToken, requiresAuth } from '@ssojet/fastify'

app.get('/api/orders', { preHandler: requiresAuth() }, async (request, reply) => {
  const token = await getAccessToken(request, reply) // refreshes when close to expiry
  const res = await fetch('https://api.example.com/orders', {
    headers: { authorization: `Bearer ${token}` },
  })
  return res.json()
})
```

When a refresh happens the new session cookie is added to this response. Refresh needs the
`offline_access` scope, which is in the default scope. If it is missing or the refresh token is
rejected, `getAccessToken` throws a `TokenError`: send the user to `/auth/login`.

## TypeScript

Importing the package augments Fastify, so `request.ssojet` is typed with no extra setup.

```ts
import type { SSOJetContextValue } from '@ssojet/fastify'

function displayName(ctx: SSOJetContextValue): string {
  return ctx.user ? String(ctx.user.name ?? ctx.user.sub) : 'guest'
}
```

## Sessions for a single-page app

`GET /auth/session` is the contract used by `@ssojet/react`:

```ts
const res = await fetch('https://api.myapp.com/auth/session', { credentials: 'include' })
const { isAuthenticated, user } = await res.json()
```

If your SPA runs on another origin, allow it with credentials (for example `@fastify/cors` with
`origin: 'https://app.example.com', credentials: true`). Cookies are `SameSite=Lax`, so the SPA and
the API should share a site (for example `app.example.com` and `api.example.com`).

## Explicit configuration

```ts
await app.register(ssojet, {
  domain: 'acme.auth.ssojet.com',
  clientId: process.env.SSOJET_CLIENT_ID,
  clientSecret: process.env.SSOJET_CLIENT_SECRET,
  appBaseUrl: 'https://app.example.com',
  sessionSecrets: [process.env.SESSION_KEY_CURRENT!],
  sessionTtlSec: 60 * 60 * 8,
  authorizationParams: { prompt: 'login' }, // sent on every login
})
```

## Rotate session keys

The first key encrypts, every key decrypts. To rotate: deploy `[newKey, oldKey]`, wait for
`sessionTtlSec` to pass, then deploy `[newKey]`.

```ts
await app.register(ssojet, { sessionSecrets: [process.env.NEW_KEY!, process.env.OLD_KEY!] })
```

## Use the client directly

```ts
const { client } = app.ssojet // SSOJetClient from @ssojet/server-js
console.log(client.config.issuer)
```

## Behind a reverse proxy

`APP_BASE_URL` is the public URL the browser sees (for example `https://app.example.com`), not the
internal address. The plugin uses it for the callback URL and for the cookie `Secure` flag, so it
needs no `trustProxy` setting.

## Handling errors

The routes never leak provider messages. To log or react to failures use Fastify's logger (the
plugin logs a structured `err` at `warn`/`error` level) and catch the exported error classes:

```ts
import { TokenError } from '@ssojet/fastify'

app.setErrorHandler((err, request, reply) => {
  if (err instanceof TokenError) return reply.redirect('/auth/login', 302)
  throw err
})
```
