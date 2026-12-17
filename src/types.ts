import type { RateLimitOptions } from '@fastify/rate-limit'
import type { SessionData, SSOJetClient, SSOJetConfigInput, UserClaims } from '@ssojet/server-js'

/** Value placed on `request.ssojet` for every request. */
export interface SSOJetContextValue {
  /** The verified user claims, or null when not authenticated. */
  user: UserClaims | null
  isAuthenticated: boolean
  /** The full decrypted session (contains tokens, server side only), or null. */
  session: SessionData | null
}

/**
 * Options for the `ssojet` plugin. Every field is optional; anything omitted is
 * read from the environment (SSOJET_DOMAIN, SSOJET_CLIENT_ID, SSOJET_CLIENT_SECRET,
 * APP_BASE_URL, SSOJET_SESSION_ENCRYPTION_KEY). Explicit options always win.
 */
export interface SsojetOptions {
  domain?: string
  clientId?: string
  clientSecret?: string
  /** Public origin of this app, e.g. "https://myapp.com". Must match the callback URL registered in SSOJet. */
  appBaseUrl?: string
  /** One or more session encryption keys. Decryption tries each; encryption uses the first. */
  sessionSecrets?: string[]
  scope?: string
  /**
   * Static authorization parameters merged into every login request (passed
   * through to @ssojet/server-js). A key set here wins over the same key
   * forwarded from the `/auth/login` query (`connection_id`, `login_hint`,
   * `connection`, `organization`, `prompt`).
   */
  authorizationParams?: Record<string, string>
  clockToleranceSec?: number
  sessionTtlSec?: number
  /** How `/auth/logout` may be called. See {@link LogoutOptions}. */
  logout?: LogoutOptions
  /**
   * Opt-in rate limit for `GET /auth/login` and `GET /auth/callback`, enforced
   * with `@fastify/rate-limit`. Off by default: when omitted (or `false`) no
   * limiter is registered. Pass `true` for 60 requests a minute per client IP
   * on each route, or `@fastify/rate-limit` route options (`max`,
   * `timeWindow`, `keyGenerator`, ...); fields left out use those defaults.
   * Over the limit the route answers 429.
   *
   * Behind a proxy or load balancer, set Fastify's `trustProxy` so the limit
   * is per client rather than per proxy. To share counters across instances,
   * register `@fastify/rate-limit` yourself (with a Redis store) before this
   * plugin: its instance then enforces this limit.
   */
  rateLimit?: RateLimitOptions | boolean
}

/**
 * Options for `/auth/logout`. When served, `POST /auth/logout` only accepts
 * requests from the app's own origin or from `trustedOrigins`.
 */
export interface LogoutOptions {
  /**
   * Serve `GET /auth/logout` as well. Defaults to `true` so existing logout
   * links keep working. A GET logout can be triggered by another site (for
   * example with an `<img>` tag), so set this to `false` once the app logs out
   * with a POST form; GET then answers `405` with `Allow: POST`.
   * The next major version will default this to `false`.
   */
  allowGet?: boolean
  /**
   * Print a one-time deprecation warning (per process) the first time
   * `GET /auth/logout` is used. Defaults to `false`, so log output is
   * unchanged for existing apps. Set `true` to be reminded to migrate.
   */
  warnOnGet?: boolean
  /**
   * Serve `POST /auth/logout` (same-origin requests only, `303` redirect).
   * Defaults to `false` in this release, so a POST to that path reaches the
   * app's own route or not-found handler as before. Defaults to `true` when
   * `allowGet` is `false`; `allowGet: false` with `handlePost: false` throws
   * ConfigError at registration. The next major version will default this to `true`.
   */
  handlePost?: boolean
  /**
   * Extra origins allowed to POST to `/auth/logout`, for a single-page app
   * served from another origin than this server, e.g.
   * `['https://app.example.com']`. Exact origins only (`scheme://host[:port]`,
   * no path or trailing slash), https unless the host is localhost. Invalid
   * entries throw ConfigError at registration. CORS for that origin is the
   * app's job (for example with `@fastify/cors`).
   */
  trustedOrigins?: string[]
}

/** Shape of `GET /auth/session`. Never contains tokens. */
export type SessionResponse =
  | {
      isAuthenticated: true
      user: {
        sub: string
        email: string | null
        name: string | null
        claims: Record<string, unknown>
      }
      /** Access token expiry, epoch seconds. */
      expiresAt: number
    }
  | { isAuthenticated: false; user: null }

/** Public handle exposed as `fastify.ssojet`. */
export interface SSOJetDecorator {
  readonly client: SSOJetClient
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the `ssojet` plugin on every request. */
    ssojet: SSOJetContextValue
  }
  interface FastifyInstance {
    ssojet: SSOJetDecorator
  }
}

/** The config shape handed to SSOJetClient. */
export type { SSOJetConfigInput }
