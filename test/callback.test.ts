import type { FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  buildApp,
  cookieHeader,
  cookieValue,
  findCookie,
  logIn,
  resetServerJsCaches,
  setCookies,
} from './helpers.js'
import { createMockIdp, type MockIdp } from './mock-idp.js'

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
  restore()
  await app?.close()
})

async function startLogin() {
  const login = await app.inject('/auth/login')
  const state = new URL(String(login.headers.location)).searchParams.get('state') ?? ''
  const tx = await app.ssojet.client.readTransaction(
    cookieValue(findCookie(login, '__ssojet_tx') ?? ''),
  )
  idp.idTokenOverrides = { nonce: tx.nonce }
  return { login, state, tx }
}

describe('GET /auth/callback: success', () => {
  it('exchanges the code, sets the session cookie and redirects to returnTo', async () => {
    app = await buildApp()
    const { callback } = await logIn(app, idp, '/dashboard')
    expect(callback.statusCode).toBe(302)
    expect(callback.headers.location).toBe('/dashboard')
    expect(callback.headers['cache-control']).toBe('no-store')
    expect(findCookie(callback, '__ssojet_session')).toBeDefined()
  })

  it('hardens the session cookie (HttpOnly, SameSite=Lax, Path=/, Secure, Max-Age = session TTL)', async () => {
    app = await buildApp({ sessionTtlSec: 1234 })
    const { callback } = await logIn(app, idp)
    const line = findCookie(callback, '__ssojet_session') ?? ''
    expect(line).toMatch(/; HttpOnly/)
    expect(line).toMatch(/; SameSite=Lax/)
    expect(line).toMatch(/; Path=\//)
    expect(line).toMatch(/; Secure/)
    expect(line).toMatch(/Max-Age=1234/)
  })

  it('omits Secure on an http app base URL', async () => {
    app = await buildApp({ appBaseUrl: 'http://localhost:3000' })
    const { callback } = await logIn(app, idp)
    expect(findCookie(callback, '__ssojet_session')).not.toMatch(/Secure/)
  })

  it('clears the transaction cookie after success', async () => {
    app = await buildApp()
    const { callback } = await logIn(app, idp)
    const tx = findCookie(callback, '__ssojet_tx') ?? ''
    expect(tx).toMatch(/Max-Age=0/)
    expect(tx).toMatch(/Expires=Thu, 01 Jan 1970/)
    expect(tx).toMatch(/; HttpOnly/)
  })

  it('sends the client credentials and PKCE verifier to the token endpoint', async () => {
    app = await buildApp()
    await logIn(app, idp)
    const call = idp.calls.find((c) => c.url.endsWith('/oauth2/token'))
    expect(call?.method).toBe('POST')
    expect(call?.body).toContain('grant_type=authorization_code')
    expect(call?.body).toContain('code_verifier=')
    expect(call?.body).toContain('code=abc')
    expect(call?.body).toContain('redirect_uri=https%3A%2F%2Fmyapp.com%2Fauth%2Fcallback')
  })

  it('splits an oversized session across chunk cookies and reads it back', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { groups: Array.from({ length: 800 }, (_, i) => `group-number-${i}`) }
    const { callback, cookie } = await logIn(app, idp)
    const names = setCookies(callback).map((c) => c.split('=')[0])
    expect(names).not.toContain('__ssojet_session')
    expect(names).toContain('__ssojet_session.0')
    expect(names).toContain('__ssojet_session.1')
    const res = await app.inject({ url: '/', headers: { cookie } })
    expect(res.json()).toEqual({ isAuthenticated: true, sub: 'user-1' })
  })
})

describe('GET /auth/callback: failures', () => {
  const generic = { error: 'authentication_failed' }

  it('rejects a mismatched state (CSRF) with 400 and clears the transaction cookie', async () => {
    app = await buildApp()
    const { login } = await startLogin()
    const res = await app.inject({
      url: '/auth/callback?code=abc&state=forged',
      headers: { cookie: cookieHeader(login) },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual(generic)
    expect(findCookie(res, '__ssojet_tx')).toMatch(/Max-Age=0/)
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
    expect(idp.calls.some((c) => c.url.endsWith('/oauth2/token'))).toBe(false)
  })

  it('rejects a missing state with 400', async () => {
    app = await buildApp()
    const { login } = await startLogin()
    const res = await app.inject({
      url: '/auth/callback?code=abc',
      headers: { cookie: cookieHeader(login) },
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejects a callback with no transaction cookie', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/callback?code=abc&state=xyz')
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual(generic)
  })

  it('rejects a forged / garbage transaction cookie', async () => {
    app = await buildApp()
    const res = await app.inject({
      url: '/auth/callback?code=abc&state=xyz',
      headers: { cookie: '__ssojet_tx=not-a-real-jwe' },
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejects a callback with no code', async () => {
    app = await buildApp()
    const { login, state } = await startLogin()
    const res = await app.inject({
      url: `/auth/callback?state=${state}`,
      headers: { cookie: cookieHeader(login) },
    })
    expect(res.statusCode).toBe(400)
  })

  it('treats an IdP error as 400 and never echoes the attacker-controlled text', async () => {
    app = await buildApp()
    const payload = '<script>alert(1)</script>'
    const res = await app.inject(
      `/auth/callback?error=access_denied&error_description=${encodeURIComponent(payload)}`,
    )
    expect(res.statusCode).toBe(400)
    expect(res.body).not.toContain('script')
    expect(res.body).not.toContain('access_denied')
    expect(res.json()).toEqual(generic)
    expect(res.headers['content-type']).toMatch(/application\/json/)
  })

  it('returns 500 when the token endpoint rejects the code', async () => {
    app = await buildApp()
    const { login, state } = await startLogin()
    idp.tokenStatus = 400
    const res = await app.inject({
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie: cookieHeader(login) },
    })
    expect(res.statusCode).toBe(500)
    expect(res.json()).toEqual(generic)
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
    expect(findCookie(res, '__ssojet_tx')).toMatch(/Max-Age=0/)
  })

  it.each([
    ['wrong audience', { idTokenAudience: 'someone-else' }],
    ['wrong issuer', { idTokenIssuer: 'https://evil.example/' }],
  ])('rejects an ID token with the %s', async (_name, patch) => {
    app = await buildApp()
    const { login, state } = await startLogin()
    Object.assign(idp, patch)
    const res = await app.inject({
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie: cookieHeader(login) },
    })
    expect(res.statusCode).toBe(500)
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
  })

  it('rejects an ID token with the wrong nonce', async () => {
    app = await buildApp()
    const { login, state } = await startLogin()
    idp.idTokenOverrides = { nonce: 'attacker-nonce' }
    const res = await app.inject({
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie: cookieHeader(login) },
    })
    expect(res.statusCode).toBe(500)
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
  })

  it('does not leak error details in the body', async () => {
    app = await buildApp()
    const { login, state } = await startLogin()
    idp.tokenStatus = 400
    const res = await app.inject({
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie: cookieHeader(login) },
    })
    expect(res.body).toBe('{"error":"authentication_failed"}')
  })

  it('cannot replay the same callback once the transaction cookie was cleared by the browser', async () => {
    app = await buildApp()
    const { login, state } = await startLogin()
    const ok = await app.inject({
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie: cookieHeader(login) },
    })
    expect(ok.statusCode).toBe(302)
    // A browser honours the Max-Age=0 and drops the cookie, so a replay carries none.
    const replay = await app.inject(`/auth/callback?code=abc&state=${state}`)
    expect(replay.statusCode).toBe(400)
  })
})
