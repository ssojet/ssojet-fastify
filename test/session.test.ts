import type { SessionData } from '@ssojet/server-js'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp, logIn, resetServerJsCaches } from './helpers.js'
import { createMockIdp, ISSUER, type MockIdp, OLD_SESSION_KEY } from './mock-idp.js'

let idp: MockIdp
let restore: () => void
let app: FastifyInstance

beforeAll(async () => {
  idp = await createMockIdp()
})
beforeEach(() => {
  resetServerJsCaches()
  idp.reset()
  restore = idp.install()
})
afterEach(async () => {
  vi.useRealTimers()
  restore()
  await app?.close()
})

const LOGGED_OUT = { isAuthenticated: false, user: null }

function fakeSession(overrides: Partial<SessionData['user']> = {}): SessionData {
  return {
    user: { sub: 'u-9', iss: ISSUER, email: 'x@y.z', name: 'X', ...overrides },
    accessToken: 'at-secret',
    refreshToken: 'rt-secret',
    idToken: 'idt-secret',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  }
}

describe('GET /auth/session', () => {
  it('returns the logged-out shape with 200 and no caching when there is no cookie', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/session')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual(LOGGED_OUT)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['content-type']).toMatch(/application\/json/)
  })

  it('returns the logged-in shape: sub, email, name, claims, expiresAt', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { groups: ['eng'], role: 'admin' }
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/session', headers: { cookie } })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    const body = res.json()
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'isAuthenticated', 'user'])
    expect(body.isAuthenticated).toBe(true)
    expect(Object.keys(body.user).sort()).toEqual(['claims', 'email', 'name', 'sub'])
    expect(body.user).toMatchObject({
      sub: 'user-1',
      email: 'user@example.com',
      name: 'Test User',
    })
    expect(body.user.claims).toMatchObject({ groups: ['eng'], role: 'admin', iss: ISSUER })
    expect(typeof body.expiresAt).toBe('number')
    const now = Math.floor(Date.now() / 1000)
    expect(body.expiresAt).toBeGreaterThan(now + 3500)
    expect(body.expiresAt).toBeLessThanOrEqual(now + 3600)
  })

  it('never returns tokens (access, refresh or id) anywhere in the body', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/session', headers: { cookie } })
    const session = await app.ssojet.client.readSession(
      decodeURIComponent(cookie.split('=').slice(1).join('=')),
    )
    for (const secret of ['at-1', 'rt-1', session.idToken]) {
      expect(res.body).not.toContain(secret)
    }
    expect(res.body).not.toMatch(
      /access_token|refresh_token|id_token|accessToken|refreshToken|idToken/,
    )
    expect(res.body).not.toContain('nonce')
  })

  it('uses null for a missing or non-string email and name', async () => {
    app = await buildApp()
    const cookie = `__ssojet_session=${encodeURIComponent(
      await app.ssojet.client.sealSession(fakeSession({ email: undefined, name: 42 })),
    )}`
    const res = await app.inject({ url: '/auth/session', headers: { cookie } })
    expect(res.json().user).toMatchObject({ sub: 'u-9', email: null, name: null })
  })

  it('treats a tampered cookie as logged out (still 200)', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/session', headers: { cookie: `${cookie}x` } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual(LOGGED_OUT)
  })

  it('treats a garbage cookie as logged out', async () => {
    app = await buildApp()
    const res = await app.inject({
      url: '/auth/session',
      headers: { cookie: '__ssojet_session=garbage' },
    })
    expect(res.json()).toEqual(LOGGED_OUT)
  })

  it('treats an expired session as logged out', async () => {
    app = await buildApp({ sessionTtlSec: 60 })
    const { cookie } = await logIn(app, idp)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 })
    const res = await app.inject({ url: '/auth/session', headers: { cookie } })
    expect(res.json()).toEqual(LOGGED_OUT)
  })

  it('treats a session sealed for a different tenant (issuer) as logged out', async () => {
    app = await buildApp()
    const sealed = await app.ssojet.client.sealSession(
      fakeSession({ iss: 'https://other.auth.ssojet.com/' }),
    )
    const res = await app.inject({
      url: '/auth/session',
      headers: { cookie: `__ssojet_session=${encodeURIComponent(sealed)}` },
    })
    expect(res.json()).toEqual(LOGGED_OUT)
  })

  it('treats a session sealed with an unknown key as logged out', async () => {
    const other = await buildApp({ sessionSecrets: [OLD_SESSION_KEY] })
    const sealed = await other.ssojet.client.sealSession(fakeSession())
    await other.close()
    app = await buildApp()
    const res = await app.inject({
      url: '/auth/session',
      headers: { cookie: `__ssojet_session=${encodeURIComponent(sealed)}` },
    })
    expect(res.json()).toEqual(LOGGED_OUT)
  })

  it('still accepts sessions sealed with a retired key during rotation', async () => {
    const old = await buildApp({ sessionSecrets: [OLD_SESSION_KEY] })
    const sealed = await old.ssojet.client.sealSession(fakeSession())
    await old.close()
    app = await buildApp({
      sessionSecrets: [(await import('./mock-idp.js')).SESSION_KEY, OLD_SESSION_KEY],
    })
    const res = await app.inject({
      url: '/auth/session',
      headers: { cookie: `__ssojet_session=${encodeURIComponent(sealed)}` },
    })
    expect(res.json().isAuthenticated).toBe(true)
  })

  it('ignores an empty session cookie value', async () => {
    app = await buildApp()
    const res = await app.inject({ url: '/auth/session', headers: { cookie: '__ssojet_session=' } })
    expect(res.json()).toEqual(LOGGED_OUT)
  })

  it('does not call the IdP', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    idp.calls.length = 0
    await app.inject({ url: '/auth/session', headers: { cookie } })
    expect(idp.calls).toEqual([])
  })

  it('only answers GET', async () => {
    app = await buildApp()
    const res = await app.inject({ method: 'POST', url: '/auth/session' })
    expect(res.statusCode).toBe(404)
  })
})
