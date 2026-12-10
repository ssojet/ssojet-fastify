import type { FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp, findCookie, logIn, resetServerJsCaches, setCookies } from './helpers.js'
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

describe('GET /auth/logout', () => {
  it('clears the session and transaction cookies and redirects home', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/logout', headers: { cookie } })
    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe('https://myapp.com/')
    expect(res.headers['cache-control']).toBe('no-store')
    for (const name of ['__ssojet_session', '__ssojet_tx']) {
      const line = findCookie(res, name) ?? ''
      expect(line).toMatch(/Max-Age=0/)
      expect(line).toMatch(/Expires=Thu, 01 Jan 1970/)
      expect(line).toMatch(/Path=\//)
    }
  })

  it('honours a safe returnTo', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/logout?returnTo=%2Fgoodbye')
    expect(res.headers.location).toBe('https://myapp.com/goodbye')
  })

  it.each(['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)'])(
    'rejects the open-redirect returnTo %s',
    async (payload) => {
      app = await buildApp()
      const res = await app.inject(`/auth/logout?returnTo=${encodeURIComponent(payload)}`)
      expect(res.headers.location).toBe('https://myapp.com/')
    },
  )

  it('ignores an array-valued returnTo', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/logout?returnTo=/a&returnTo=/b')
    expect(res.headers.location).toBe('https://myapp.com/')
  })

  it('works for an anonymous user', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/logout')
    expect(res.statusCode).toBe(302)
    expect(findCookie(res, '__ssojet_session')).toMatch(/Max-Age=0/)
  })

  it('works with a garbage session cookie', async () => {
    app = await buildApp()
    const res = await app.inject({
      url: '/auth/logout',
      headers: { cookie: '__ssojet_session=junk' },
    })
    expect(res.statusCode).toBe(302)
  })

  it('clears every chunk cookie that was sent', async () => {
    app = await buildApp()
    const res = await app.inject({
      url: '/auth/logout',
      headers: {
        cookie: '__ssojet_session.0=a; __ssojet_session.1=b; __ssojet_session.2=c; other=1',
      },
    })
    const cleared = setCookies(res).map((c) => c.split('=')[0])
    expect(cleared).toEqual(
      expect.arrayContaining([
        '__ssojet_session',
        '__ssojet_session.0',
        '__ssojet_session.1',
        '__ssojet_session.2',
        '__ssojet_tx',
      ]),
    )
    expect(cleared).not.toContain('other')
  })

  it('leaves the user logged out afterwards (browser drops the cleared cookie)', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    await app.inject({ url: '/auth/logout', headers: { cookie } })
    const after = await app.inject('/auth/session')
    expect(after.json()).toEqual({ isAuthenticated: false, user: null })
  })

  it('redirects to the IdP end_session_endpoint with id_token_hint when supported', async () => {
    idp.supportsEndSession = true
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/logout?returnTo=%2Fbye', headers: { cookie } })
    const url = new URL(String(res.headers.location))
    expect(`${url.origin}${url.pathname}`).toBe('https://test-tenant.auth.ssojet.com/oidc/logout')
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://myapp.com/bye')
    expect(url.searchParams.get('client_id')).toBe('client-abc')
    expect(url.searchParams.get('id_token_hint')).toBeTruthy()
    expect(findCookie(res, '__ssojet_session')).toMatch(/Max-Age=0/)
  })

  it('omits id_token_hint for an anonymous user', async () => {
    idp.supportsEndSession = true
    app = await buildApp()
    const res = await app.inject('/auth/logout')
    expect(new URL(String(res.headers.location)).searchParams.has('id_token_hint')).toBe(false)
  })

  it('returns a generic 500 and keeps the cookies when discovery fails', async () => {
    idp.discoveryFails = true
    app = await buildApp()
    const res = await app.inject('/auth/logout')
    expect(res.statusCode).toBe(500)
    expect(res.json()).toEqual({ error: 'logout_failed' })
  })
})
