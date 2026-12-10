import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify'
import type { SSOJetContextValue } from './types.js'

const ANONYMOUS: SSOJetContextValue = { user: null, isAuthenticated: false, session: null }

export function contextOf(request: FastifyRequest): SSOJetContextValue {
  return request.ssojet ?? ANONYMOUS
}

function wantsHtml(request: FastifyRequest): boolean {
  return (request.headers.accept ?? '').includes('text/html')
}

function forbidden(reply: FastifyReply): FastifyReply {
  return reply.code(403).send({ error: 'forbidden' })
}

/**
 * Guards a route (use as `preHandler`). Authenticated: continue. Browser GET/HEAD:
 * redirect to /auth/login with a returnTo. Anything else (APIs, POST): 401 JSON.
 */
export function requiresAuth(): preHandlerAsyncHookHandler {
  return async (request, reply) => {
    if (contextOf(request).isAuthenticated) return
    const navigation = request.method === 'GET' || request.method === 'HEAD'
    if (navigation && wantsHtml(request)) {
      return reply
        .header('cache-control', 'no-store')
        .redirect(`/auth/login?returnTo=${encodeURIComponent(request.url)}`, 302)
    }
    return reply.code(401).send({ error: 'unauthorized' })
  }
}

/** Requires a claim to equal a value. Use after requiresAuth(). */
export function claimEquals(claim: string, value: unknown): preHandlerAsyncHookHandler {
  return async (request, reply) => {
    const user = contextOf(request).user
    if (!user || user[claim] !== value) return forbidden(reply)
  }
}

/**
 * Requires a claim to contain every given value. The claim may be an array or a
 * space-separated string (the OAuth scope style). Use after requiresAuth().
 */
export function claimIncludes(claim: string, ...values: unknown[]): preHandlerAsyncHookHandler {
  return async (request, reply) => {
    const user = contextOf(request).user
    const actual = user?.[claim]
    const list: unknown[] = Array.isArray(actual)
      ? actual
      : typeof actual === 'string'
        ? actual.split(' ')
        : []
    if (!user || !values.every((v) => list.includes(v))) return forbidden(reply)
  }
}
