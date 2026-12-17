# Design notes: @ssojet/fastify

Written for review. Decisions use real data gathered on 2026-12-10. Delete this file (or move it to
`docs/`) once approved.

## Facts checked

| Fact | Source |
|---|---|
| Fastify `latest` = 5.12.8; `four` = 4.29.1; `next` = 6.0.0-alpha.6 | `npm view fastify dist-tags` |
| Fastify 4 LTS ended 2025-06-30. Fastify 5 supports Node 20, 22, 24, 26. Fastify 6 is not released (needs Node 24+) | fastify `docs/Reference/LTS.md` |
| `register()` options such as `prefix` are ignored for plugins wrapped with fastify-plugin | fastify `docs/Reference/Plugins.md`, and test `route prefix` |
| `@ssojet/fastify` and `ssojet/ssojet-fastify` are free (npm 404, GitHub 404) | `npm view`, `gh api` |
| `@ssojet/server-js` latest = 0.2.0 (ESM + CJS) | `npm view` |
| `cookie` 2.x is ESM-only and needs Node >= 22, `cookie` 1.1.1 is CJS, Node >= 18, ships types | `npm view cookie@2.0.2 engines type` |
| vitest 5 needs Node >= 22.12 (not 20), vitest 4.1.12 supports Node 20 | `npm view vitest@5.1.2 engines` |
| org team `ssojet/sdk-maintainers` exists (used in CODEOWNERS) | `gh api orgs/ssojet/teams` |

## Decisions

| # | Decision | Reason |
|---|---|---|
| 1 | Fastify 5 only: `peerDependencies: { "fastify": "^5.0.0" }`, `fastify-plugin` `fastify: '5.x'` | v4 is end of life; v6 is not released. Widen to `^5 \|\| ^6` after v6 is stable and tested |
| 2 | Plugin API: `await app.register(ssojet, options?)`. Named export `ssojet`, no default export | Same names as `@ssojet/hono`. A named export avoids CJS/ESM default-export problems that attw flags |
| 3 | Wrapped with `fastify-plugin` | Fastify docs: otherwise decorators and hooks stay encapsulated and your routes would not see `request.ssojet`. Side effect: `prefix` is ignored, routes are always `/auth/*`. This is wanted, the callback URL is fixed. Tested |
| 4 | Options = same fields as `@ssojet/hono` (`domain`, `clientId`, `clientSecret`, `appBaseUrl`, `sessionSecrets`, `scope`, `authorizationParams`, `clockToleranceSec`, `sessionTtlSec`), env fallback `SSOJET_*` / `APP_BASE_URL` | Mirror hono. Config is validated at `register()` time so a wrong setup fails on boot, not on first login |
| 5 | One `SSOJetClient` per registered plugin instance, no module-level cache | Hono caches globally because Workers pass env per request. In Fastify config is static, so no global state, and tests are isolated |
| 6 | `request.ssojet = { user, isAuthenticated, session }` via `decorateRequest` + `onRequest` hook, typed by `declare module 'fastify'` augmentation. `app.ssojet.client` exposes the client | Mirrors hono's `c.var.ssojet`. Not named `request.user`, to avoid clashing with `@fastify/passport`, `@fastify/jwt`. Guards find the client through `request.server.ssojet`, so no hidden global |
| 7 | Cookies: use the `cookie` package (1.x) for parse/serialize and write `Set-Cookie` with `reply.header`. No `@fastify/cookie`, no `@fastify/session` | server-js already seals the whole session into an encrypted cookie, so a session store adds nothing. `@fastify/cookie` registered inside our plugin would conflict (`decorator already present`) with apps that register it too. `cookie` 1.x is CJS and Node 18+ |
| 8 | Same cookie names and flags as hono: `__ssojet_session` / `__ssojet_tx`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `appBaseUrl` is https, chunking above 3800 chars. Only chunk cookies the browser sent are cleared | Identical behaviour across adapters |
| 9 | Guards are `preHandler` hooks (they need the session from the plugin's `onRequest`). `requiresAuth` redirects only `GET`/`HEAD` requests with `Accept: text/html`; everything else gets `401 {"error":"unauthorized"}` | Redirecting a POST to login loses the body and is confusing. Hono redirects any method; this is stricter |
| 10 | `getAccessToken(request, reply)` (Hono: `getAccessToken(c)`) | Fastify needs the reply to set the rotated cookie |
| 11 | `GET /auth/session` is a plain handler, `Cache-Control: no-store`, tokens never serialized. Email and name become `null` if absent. `claims` = verified ID-token claims except `sub`, `email`, `name`, `nonce`, `at_hash`, `c_hash` | Contract from `developer-brief-react.md`. Tested that no token string appears in the body |
| 12 | `/auth/login`, `/callback`, `/logout` (GET and POST) also send `no-store`. Failures return generic JSON (`login_failed`, `authentication_failed`, `logout_failed`) and log the real error with `request.log` | Never echo attacker-controlled IdP text; same as hono for callback. Hono lets login/logout errors bubble to a default 500; here they are generic and logged |
| 13 | Build: tsup ESM + CJS, `platform: node`, runtime deps external (`@ssojet/server-js`, `cookie`, `fastify-plugin`). No bundling of jose: server-js 0.2.0 already ships CJS with jose inside | publint and attw (node16) are clean |
| 14 | Single-package layout (repo root is the package), `version` `0.0.0` in `package.json` and manifest so release-please's first `feat` produces 0.1.0 | Matches server-js layout and the brief |
| 15 | Dev tooling: vitest 4.1.12 (not 5), typescript 5.x (not 7), tsup 8 (not 9), `fastify-plugin` 5.1.0 (not 6.0.1), `@types/node` 20 | vitest 5 drops Node 20. TS 7, tsup 9 and fastify-plugin 6 are new majors; server-js and hono use the older lines and they were not evaluated. Revisit with Dependabot |
| 16 | Developing and testing needs Node >= 20.19 (vitest 4 uses Vite 8 / rolldown, and Fastify's `inject()` pulls the ESM-only `cookie` 2, both need `require(esm)`). The published package itself still has `engines.node >= 20` and does not need either | On Node 20.18.0 a fresh install cannot load rolldown, and `inject()` fails on `require(cookie)`. CI uses the newest 20.x, so it is fine. I first added a `pnpm.overrides` for `cookie`, then removed it because it is not needed on 20.19+ |
| 17 | `/auth/login` forwards Hono's allow-list (`connection_id`, `connection`, `organization`, `login_hint`, `prompt`), string values only. A key in `authorizationParams` wins over the forwarded one | SSOJet routes on `connection_id` and `login_hint`, and `@ssojet/react` sends them. The app's value wins so a visitor cannot override a pinned connection |
| 18 | `examples/basic` runnable app; `sample-fastify.md` (in `ssojet-growth/`, outside this repo) is the user guide to run it | Per task |
| 19 | `POST /auth/logout` with same-origin verification (`Sec-Fetch-Site`, else `Origin`, else `Referer`, against `appBaseUrl` and `logout.trustedOrigins`; `same-site`/`cross-site` pass only with a trusted `Origin`); `303`. `trustedOrigins` entries are validated at registration (exact origin, https unless localhost); CORS stays the app's job. Opt-in with `logout.handlePost` (implied by `allowGet: false`; `allowGet: false` with `handlePost: false` is a ConfigError), so by default a POST reaches the app or its not-found handler as before. Not a registered route: the plugin's `onRequest` hook serves it only when no app route matched (`request.routeOptions.url` undefined), so an app's own `POST /auth/logout` keeps working and never collides at startup. The origin check runs first, then the body is read from `request.raw` with a 4 KB cap (`413` above it); app content-type parsers never run. `GET /auth/logout` stays and is silent by default (`logout.warnOnGet: true` warns once), `logout.allowGet: false` makes it `405` | Logout CSRF (a cross-site `<img>` could log users out). GET kept for existing links; default flips in the next major. Serving it from the hook keeps every existing app starting and behaving as before |

## Decisions needing user confirmation

(Where the prompt said ASK, the most conservative option was chosen.)

| # | Question | Chosen (conservative) default | What I need |
|---|---|---|---|
| A | Package and repo names | `@ssojet/fastify`, `ssojet/ssojet-fastify` (both free today) | Confirm, or give another name |
| B | Fastify 4 support | Not supported (EOL) | Confirm. Adding it would mean testing two majors |
| C | `expiresAt` in `/auth/session` | Access-token expiry (the only expiry server-js stores). It is NOT the cookie/session expiry (`sessionTtlSec`) | Confirm this is what `@ssojet/react` expects |
| D | `claims` contents | All verified ID-token claims except `sub/email/name/nonce/at_hash/c_hash` (includes `iss`, `aud`, `exp`, `iat`, groups, roles...) | Confirm that no claim is too sensitive for the browser |
| E | Per-customer login parameter | Resolved: `connection_id` and `login_hint`, forwarded from `/auth/login` | None |
| F | First npm publish and Trusted Publisher | Nothing done. The `release.yml` publishes through OIDC only, so the package must already exist on npm with a Trusted Publisher configured. I did not read npm's answer for a brand-new package; it is unverified | How the first 0.1.0 gets published (user decides) |
| G | Public PKCE client support in SSOJet | Not assumed. The plugin always uses the confidential client secret | Backend answer |
| H | CODEOWNERS | `* @ssojet/sdk-maintainers` (team exists). Not verified that the team has write access to the new repo | Confirm owner |
| I | SECURITY contact | `support@ssojet.com` + GitHub advisories, copied from `ssojet/.github` SECURITY.md | Confirm |
| J | Action versions in workflows | Copied from server-js (checkout v7, setup-node v7, pnpm/action-setup v6, codeql v4, release-please v5; all exist as tags) plus `amannn/action-semantic-pull-request` pinned to the SHA WorkOS uses (v6) | Nothing, FYI |
| K | `RELEASE_PLEASE_TOKEN` secret | Workflow falls back to `github.token`, so Release PRs will not trigger CI | A PAT or app token if you want CI on release PRs |
| L | `GET /auth/session` and `request.ssojet.session` | `request.ssojet.session` includes tokens (server-side only, like hono). They are never serialized | FYI |

## Upstream notes (not fixed here)

- server-js caches OIDC discovery without TTL (documented in its source). A long-running Fastify process will not notice an IdP endpoint migration until restart.
- `@ssojet/hono` still lacks `/auth/session` and has no `.github` CODEOWNERS/SECURITY; not touched.
