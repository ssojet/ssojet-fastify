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
