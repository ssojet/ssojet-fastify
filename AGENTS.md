# AGENTS.md

Guidance for AI coding agents working in this repository.

## What this is

`@ssojet/fastify`: a Fastify 5 plugin that adds SSOJet login (OIDC) to a Fastify app. It is a thin
adapter over `@ssojet/server-js`. Node.js 20 or newer. One package, repo root is the package.

## Layout

```
src/plugin.ts    # the plugin: hooks and the four /auth/* routes
src/guards.ts    # requiresAuth, claimEquals, claimIncludes (preHandler hooks)
src/token.ts     # getAccessToken (refresh + cookie rotation)
src/cookies.ts   # session/transaction cookie read, write, clear (chunking)
src/config.ts    # options + environment -> SSOJetConfigInput
src/types.ts     # public types and the Fastify module augmentation
test/            # vitest + fastify.inject() against a mock IdP (test/mock-idp.ts)
examples/basic/  # runnable sample app
```

## Commands

```bash
pnpm install --frozen-lockfile
pnpm check            # biome lint + format check
pnpm typecheck
pnpm test:coverage
pnpm build            # tsup, ESM + CJS
pnpm check:cjs && pnpm check:esm
pnpm check:package    # publint + attw
```

## Rules

- Never copy login logic here. Never import a management SDK. Fix login behaviour in `@ssojet/server-js`.
- Never return tokens from `/auth/session`. Never echo IdP-supplied error text in a response.
- Do not weaken the cookie flags (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` on https) or the `returnTo` handling.
- Route paths are fixed (`/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/session`) and identical in every SSOJet adapter.
- `POST /auth/logout` is opt-in (`logout.handlePost`, implied by `allowGet: false`) and accepts same-origin requests only, plus exact origins in `logout.trustedOrigins` (Sec-Fetch-Site, then Origin, then Referer; see `src/logout.ts`). Do not loosen it. `GET /auth/logout` stays on by default until the next major.
- `/auth/login` forwards only `connection_id`, `connection`, `organization`, `login_hint` and `prompt` (the `@ssojet/hono` list). Do not widen it.
- Add tests for every behaviour change. Coverage thresholds are enforced.
- Conventional Commits. Changes by pull request. Never publish from a laptop.
