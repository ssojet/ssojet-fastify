import rateLimit, { type RateLimitOptions } from '@fastify/rate-limit'
import { CallbackError, ConfigError, SSOJetClient } from '@ssojet/server-js'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import { resolveConfigInput } from './config.js'
import {
  clearSessionCookie,
  clearTransactionCookie,
  readSessionCookie,
  readTransactionCookie,
  writeSessionCookie,
  writeTransactionCookie,
} from './cookies.js'
import {
  BodyTooLargeError,
  isAllowedLogoutRequest,
  isFormContentType,
  MAX_LOGOUT_BODY_BYTES,
  parseTrustedOrigins,
  readLimitedBody,
  returnToFromForm,
  warnGetLogoutOnce,
} from './logout.js'
import type { SessionResponse, SsojetOptions } from './types.js'

/** Claims that are protocol plumbing, not user data. Never sent to the browser. */
const HIDDEN_CLAIMS = new Set(['sub', 'email', 'name', 'nonce', 'at_hash', 'c_hash'])

/**
 * Query params forwarded from /auth/login to SSOJet, the same list as
 * @ssojet/hono. `connection_id` sends the user straight to one customer's
 * identity provider and `login_hint` routes by email domain; these are what
 * `login({ connectionId, loginHint })` in @ssojet/react sends. `connection`
 * and `organization` are kept so existing links pass them through unchanged.
 * Anything else on the query string is ignored.
 */
const FORWARDED_LOGIN_PARAMS = [
  'connection_id',
  'connection',
  'organization',
  'login_hint',
  'prompt',
] as const

/** First value of a query parameter, only if it is a plain string. */
function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * The allow-listed login params present on the query, minus any key the app
 * set in `authorizationParams` (the app's value wins). Repeated values
 * (arrays) are ignored, like a repeated `returnTo`.
 */
function forwardedLoginParams(
  query: Record<string, unknown>,
  configured: Record<string, string> | undefined,
): Record<string, string> {
  const params: Record<string, string> = {}
  for (const key of FORWARDED_LOGIN_PARAMS) {
    const value = str(query[key])
    if (value !== undefined && !(configured && key in configured)) params[key] = value
  }
  return params
}

/**
 * Limit used on `/auth/login` and `/auth/callback` once `rateLimit` is set
 * (`true`, or an object that leaves fields out): 60 requests a minute
 * per client IP, counted separately for each route. Generous enough for a
 * company signing in from behind one NAT address, low enough to stop a
 * single client from hammering the IdP round trip and token exchange.
 */
export const DEFAULT_AUTH_RATE_LIMIT = { max: 60, timeWindow: '1 minute' } as const

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header('cache-control', 'no-store')
}

const ssojetPlugin: FastifyPluginAsync<SsojetOptions> = async (fastify, options) => {
  const client = new SSOJetClient(resolveConfigInput(options, process.env))
  const trustedOrigins = parseTrustedOrigins(options.logout?.trustedOrigins)
  const allowGetLogout = options.logout?.allowGet ?? true
  const warnOnGetLogout = options.logout?.warnOnGet ?? false
  // Off by default in 0.x so POST /auth/logout reaches the app (or its
  // not-found handler) exactly as before. Turning GET off without saying
  // otherwise implies the POST route.
  const servePostLogout = options.logout?.handlePost ?? !allowGetLogout
  if (!allowGetLogout && !servePostLogout) {
    throw new ConfigError(
      'logout.allowGet: false with logout.handlePost: false leaves no logout route. ' +
        'Set logout.handlePost to true.',
    )
  }
  const secure = client.config.appBaseUrl.startsWith('https:')

  fastify.decorate('ssojet', { client })
  fastify.decorateRequest('ssojet')

  // Populate request.ssojet. Invalid, expired or foreign-tenant sessions count as anonymous.
  async function populate(request: FastifyRequest): Promise<void> {
    request.ssojet = { user: null, isAuthenticated: false, session: null }
    const cookie = readSessionCookie(request)
    if (!cookie) return
    try {
      const session = await client.readSession(cookie)
      request.ssojet = { user: session.user, isAuthenticated: true, session }
    } catch {
      // Stay anonymous.
    }
  }

  fastify.addHook('onRequest', async (request, reply) => {
    await populate(request)
    // POST /auth/logout is served here rather than as a route, and only when
    // no app route matched (routeOptions.url is undefined on a 404). An app
    // that already declares its own POST /auth/logout keeps it, and does not
    // hit a duplicate-route error at startup. onRequest runs before any
    // content-type parser, so the body is read here, capped.
    if (
      servePostLogout &&
      request.method === 'POST' &&
      request.routeOptions.url === undefined &&
      request.url.split('?')[0] === '/auth/logout'
    ) {
      return postLogout(request, reply)
    }
  })

  // Login and callback can be rate limited with @fastify/rate-limit. It is
  // opt-in: with no `rateLimit` option no limiter is registered and these
  // routes behave exactly as in earlier releases. When enabled it lives in its
  // own encapsulated context so it never touches the app's other routes. If
  // the app already registered @fastify/rate-limit (for example with a shared
  // Redis store), its instance enforces our per-route limit instead.
  const limit: RateLimitOptions | false =
    options.rateLimit === true
      ? { ...DEFAULT_AUTH_RATE_LIMIT }
      : typeof options.rateLimit === 'object' && options.rateLimit !== null
        ? { ...DEFAULT_AUTH_RATE_LIMIT, ...options.rateLimit }
        : false
  await fastify.register(async (auth) => {
    if (limit && !auth.hasDecorator('rateLimit')) {
      await auth.register(rateLimit, { global: false })
    }
    const routeOptions = limit ? { config: { rateLimit: limit } } : {}

    auth.get('/auth/login', routeOptions, async (request, reply) => {
      const query = request.query as Record<string, unknown>
      const returnTo = str(query.returnTo)
      const authorizationParams = forwardedLoginParams(query, options.authorizationParams)
      try {
        const { authorizationUrl, transactionCookie } = await client.startLogin({
          ...(returnTo ? { returnTo } : {}),
          ...(Object.keys(authorizationParams).length > 0 ? { authorizationParams } : {}),
        })
        writeTransactionCookie(reply, transactionCookie, { secure })
        return noStore(reply).redirect(authorizationUrl, 302)
      } catch (err) {
        request.log.error({ err }, 'ssojet: could not start login')
        return noStore(reply).code(500).send({ error: 'login_failed' })
      }
    })

    auth.get('/auth/callback', routeOptions, async (request, reply) => {
      const query = request.query as Record<string, unknown>
      try {
        const { sessionCookie, returnTo } = await client.handleCallback({
          code: str(query.code),
          state: str(query.state),
          transactionCookie: readTransactionCookie(request),
          error: str(query.error),
          error_description: str(query.error_description),
        })
        writeSessionCookie(request, reply, sessionCookie, {
          secure,
          ttlSec: client.config.sessionTtlSec,
        })
        clearTransactionCookie(reply, secure)
        return noStore(reply).redirect(returnTo, 302)
      } catch (err) {
        // Never echo IdP-supplied text: error_description is attacker-controllable.
        request.log.warn({ err }, 'ssojet: callback failed')
        clearTransactionCookie(reply, secure)
        const status = err instanceof CallbackError ? 400 : 500
        return noStore(reply).code(status).send({ error: 'authentication_failed' })
      }
    })
  })

  const appOrigin = new URL(client.config.appBaseUrl).origin

  async function logout(
    request: FastifyRequest,
    reply: FastifyReply,
    returnTo: string | undefined,
    status: 302 | 303,
  ) {
    try {
      const idToken = request.ssojet.session?.idToken
      const { redirectTo } = await client.logout({
        ...(returnTo ? { returnTo } : {}),
        ...(idToken ? { idToken } : {}),
      })
      clearSessionCookie(request, reply, secure)
      clearTransactionCookie(reply, secure)
      return noStore(reply).redirect(redirectTo, status)
    } catch (err) {
      request.log.error({ err }, 'ssojet: logout failed')
      return noStore(reply).code(500).send({ error: 'logout_failed' })
    }
  }

  fastify.get('/auth/logout', async (request, reply) => {
    if (!allowGetLogout) {
      return noStore(reply).header('allow', 'POST').code(405).send({ error: 'method_not_allowed' })
    }
    if (warnOnGetLogout) warnGetLogoutOnce()
    const query = request.query as Record<string, unknown>
    return logout(request, reply, str(query.returnTo), 302)
  })

  /**
   * POST /auth/logout. Same-origin or trusted origins only (see logout.ts for the rules), checked
   * before the body is read; a refused request leaves the cookies untouched.
   * `returnTo` comes from a urlencoded form field, else the query string.
   * Bodies of any other type are accepted and ignored; any body over
   * MAX_LOGOUT_BODY_BYTES gets 413.
   */
  async function postLogout(request: FastifyRequest, reply: FastifyReply) {
    if (!isAllowedLogoutRequest(request.headers, appOrigin, trustedOrigins)) {
      return noStore(reply).code(403).send({ error: 'forbidden' })
    }
    let body: string
    try {
      body = await readLimitedBody(request.raw, MAX_LOGOUT_BODY_BYTES)
    } catch (err) {
      if (!(err instanceof BodyTooLargeError)) throw err
      return noStore(reply)
        .header('connection', 'close')
        .code(413)
        .send({ error: 'payload_too_large' })
    }
    const fromForm = isFormContentType(request.headers['content-type'])
      ? returnToFromForm(body)
      : undefined
    const query = request.query as Record<string, unknown>
    return logout(request, reply, fromForm ?? str(query.returnTo), 303)
  }

  fastify.get('/auth/session', async (request, reply): Promise<SessionResponse> => {
    noStore(reply)
    const { session } = request.ssojet
    if (!session) return { isAuthenticated: false, user: null }
    const { user } = session
    const claims: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(user)) {
      if (!HIDDEN_CLAIMS.has(k)) claims[k] = v
    }
    return {
      isAuthenticated: true,
      user: {
        sub: user.sub,
        email: typeof user.email === 'string' ? user.email : null,
        name: typeof user.name === 'string' ? user.name : null,
        claims,
      },
      expiresAt: session.expiresAt,
    }
  })
}

/**
 * Fastify plugin. Register once on the root instance:
 * `await app.register(ssojet, { ... })`.
 * Wrapped with fastify-plugin so the `request.ssojet` decorator and hooks apply
 * to your routes (they are not encapsulated).
 */
export const ssojet = fp(ssojetPlugin, {
  name: '@ssojet/fastify',
  fastify: '5.x',
})
