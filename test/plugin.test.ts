import { ConfigError, SSOJetClient } from '@ssojet/server-js'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../src/index.js'
import { ssojet } from '../src/index.js'
import { buildApp, logIn, resetServerJsCaches, TEST_OPTIONS } from './helpers.js'
import { createMockIdp, type MockIdp } from './mock-idp.js'

let idp: MockIdp
let restore: () => void
let app: FastifyInstance | undefined

beforeAll(async () => {
  idp = await createMockIdp()
})
beforeEach(() => {
  resetServerJsCaches()
  idp.reset()
  restore = idp.install()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  restore()
  await app?.close()
  app = undefined
})

describe('plugin registration', () => {
  it('exposes the documented public API', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'CallbackError',
        'ConfigError',
        'DEFAULT_AUTH_RATE_LIMIT',
        'SSOJetError',
        'SessionError',
        'TokenError',
        'claimEquals',
        'claimIncludes',
        'getAccessToken',
        'requiresAuth',
        'ssojet',
      ].sort(),
    )
  })

  it('decorates the instance with the SSOJet client', async () => {
    app = await buildApp()
    expect(app.ssojet.client).toBeInstanceOf(SSOJetClient)
    expect(app.ssojet.client.config.issuer).toBe('https://test-tenant.auth.ssojet.com/')
  })

  it('is not encapsulated: routes in child plugins see request.ssojet and the guards work', async () => {
    app = await buildApp()
    app.register(async (child) => {
      child.get('/child', { preHandler: api.requiresAuth() }, async (request) => ({
        sub: request.ssojet.user?.sub,
      }))
    })
    await app.ready()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/child', headers: { cookie } })
    expect(res.json()).toEqual({ sub: 'user-1' })
  })

  it('populates an anonymous request.ssojet on routes and on 404s', async () => {
    app = Fastify()
    await app.register(ssojet, TEST_OPTIONS)
    app.get('/', async (request) => ({ authed: request.ssojet.isAuthenticated }))
    app.setNotFoundHandler(async (request, reply) =>
      reply.code(404).send({ authed: request.ssojet.isAuthenticated }),
    )
    expect((await app.inject('/')).json()).toEqual({ authed: false })
    const nf = await app.inject('/nope')
    expect(nf.statusCode).toBe(404)
    expect(nf.json()).toEqual({ authed: false })
  })

  it('exposes the full session on request.ssojet for authenticated requests', async () => {
    app = await buildApp()
    app.get('/raw', async (request) => ({
      hasSession: request.ssojet.session?.accessToken === 'at-1',
      authed: request.ssojet.isAuthenticated,
    }))
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/raw', headers: { cookie } })
    expect(res.json()).toEqual({ hasSession: true, authed: true })
  })

  it('fails registration with ConfigError naming the missing variables', async () => {
    for (const k of [
      'SSOJET_DOMAIN',
      'SSOJET_CLIENT_ID',
      'SSOJET_CLIENT_SECRET',
      'APP_BASE_URL',
      'SSOJET_SESSION_ENCRYPTION_KEY',
    ]) {
      vi.stubEnv(k, '')
    }
    const bare = Fastify()
    bare.register(ssojet, {})
    await expect(bare.ready()).rejects.toThrow(ConfigError)
    await expect(Fastify().register(ssojet, {}).ready()).rejects.toThrow('SSOJET_DOMAIN')
  })

  it('fails registration on an invalid secret (validated by server-js)', async () => {
    const bare = Fastify()
    bare.register(ssojet, { ...TEST_OPTIONS, sessionSecrets: ['short'] })
    await expect(bare.ready()).rejects.toThrow(ConfigError)
  })

  it('reads its configuration from environment variables', async () => {
    vi.stubEnv('SSOJET_DOMAIN', 'test-tenant.auth.ssojet.com')
    vi.stubEnv('SSOJET_CLIENT_ID', 'client-abc')
    vi.stubEnv('SSOJET_CLIENT_SECRET', 'secret-xyz')
    vi.stubEnv('APP_BASE_URL', 'https://env-app.example.com/')
    vi.stubEnv('SSOJET_SESSION_ENCRYPTION_KEY', 'a-session-secret-at-least-32-characters!!')
    app = Fastify()
    await app.register(ssojet)
    const res = await app.inject('/auth/login')
    expect(res.statusCode).toBe(302)
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.get('redirect_uri')).toBe('https://env-app.example.com/auth/callback')
  })

  it('cannot be registered twice on one instance', async () => {
    app = await buildApp()
    app.register(ssojet, TEST_OPTIONS)
    await expect(app.ready()).rejects.toThrow()
  })

  it('serves the routes at /auth/* (the fixed callback path registered in SSOJet)', async () => {
    app = await buildApp()
    const routes = app.printRoutes({ commonPrefix: false })
    for (const p of ['/auth/login', '/auth/callback', '/auth/logout', '/auth/session']) {
      expect(routes).toContain(p.slice(p.lastIndexOf('/')))
    }
    for (const p of ['/auth/login', '/auth/callback', '/auth/logout', '/auth/session']) {
      const res = await app.inject(p)
      expect(res.statusCode).not.toBe(404)
    }
  })
})

describe('route prefix', () => {
  it('ignores a register() prefix: routes stay at /auth/* so the registered callback URL keeps working', async () => {
    app = Fastify()
    await app.register(ssojet, { ...TEST_OPTIONS, prefix: '/api' } as never)
    expect((await app.inject('/auth/session')).statusCode).toBe(200)
    expect((await app.inject('/api/auth/session')).statusCode).toBe(404)
  })
})
