import { clearDiscoveryCache, clearJwksCache } from '@ssojet/server-js'
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify'
import {
  claimEquals,
  claimIncludes,
  getAccessToken,
  requiresAuth,
  type SsojetOptions,
  ssojet,
} from '../src/index.js'
import { CLIENT_ID, CLIENT_SECRET, DOMAIN, SESSION_KEY } from './mock-idp.js'

export const APP_BASE_URL = 'https://myapp.com'

export const TEST_OPTIONS: SsojetOptions = {
  domain: DOMAIN,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  appBaseUrl: APP_BASE_URL,
  sessionSecrets: [SESSION_KEY],
}

export function resetServerJsCaches(): void {
  clearDiscoveryCache()
  clearJwksCache()
}

/** An app with the plugin plus a handful of routes exercising every guard. */
export async function buildApp(options: SsojetOptions = {}): Promise<FastifyInstance> {
  const app = Fastify()
  await app.register(ssojet, { ...TEST_OPTIONS, ...options })

  app.get('/', async (request) => ({
    isAuthenticated: request.ssojet.isAuthenticated,
    sub: request.ssojet.user?.sub ?? null,
  }))
  app.get('/profile', { preHandler: requiresAuth() }, async (request) => request.ssojet.user)
  app.post('/submit', { preHandler: requiresAuth() }, async () => ({ ok: true }))
  app.get('/admin', { preHandler: [requiresAuth(), claimEquals('role', 'admin')] }, async () => ({
    ok: true,
  }))
  app.get(
    '/groups',
    { preHandler: [requiresAuth(), claimIncludes('groups', 'eng', 'ops')] },
    async () => ({ ok: true }),
  )
  app.get(
    '/scopes',
    { preHandler: [requiresAuth(), claimIncludes('scope', 'read', 'write')] },
    async () => ({ ok: true }),
  )
  app.get('/token', { preHandler: requiresAuth() }, async (request, reply) => ({
    accessToken: await getAccessToken(request, reply),
  }))
  app.get('/token-unguarded', async (request, reply) => ({
    accessToken: await getAccessToken(request, reply),
  }))
  return app
}

/** All Set-Cookie header values of a response. */
export function setCookies(res: LightMyRequestResponse): string[] {
  const v = res.headers['set-cookie']
  return v === undefined ? [] : Array.isArray(v) ? v : [String(v)]
}

/** The Set-Cookie line for one cookie name, or undefined. */
export function findCookie(res: LightMyRequestResponse, name: string): string | undefined {
  return setCookies(res).find((c) => c.startsWith(`${name}=`))
}

/** Value of a cookie from a Set-Cookie line. */
export function cookieValue(line: string): string {
  return decodeURIComponent((line.split(';')[0] ?? '').split('=').slice(1).join('='))
}

/** Turn a response's Set-Cookie headers into a request Cookie header (skips cleared cookies). */
export function cookieHeader(res: LightMyRequestResponse): string {
  return setCookies(res)
    .filter((c) => !/Max-Age=0/i.test(c))
    .map((c) => c.split(';')[0])
    .join('; ')
}

export interface LoggedIn {
  /** Cookie header to send on later requests. */
  cookie: string
  login: LightMyRequestResponse
  callback: LightMyRequestResponse
}

/** Runs /auth/login then /auth/callback against the mock IdP. */
export async function logIn(
  app: FastifyInstance,
  idp: { idTokenOverrides: Record<string, unknown> },
  returnTo?: string,
): Promise<LoggedIn> {
  const login = await app.inject({
    method: 'GET',
    url: returnTo ? `/auth/login?returnTo=${encodeURIComponent(returnTo)}` : '/auth/login',
  })
  const location = new URL(String(login.headers.location))
  const state = location.searchParams.get('state') ?? ''
  const txLine = findCookie(login, '__ssojet_tx')
  if (!txLine) throw new Error('login did not set the transaction cookie')
  const tx = await app.ssojet.client.readTransaction(cookieValue(txLine))
  idp.idTokenOverrides = { ...idp.idTokenOverrides, nonce: tx.nonce }
  const callback = await app.inject({
    method: 'GET',
    url: `/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
    headers: { cookie: cookieHeader(login) },
  })
  return { cookie: cookieHeader(callback), login, callback }
}
