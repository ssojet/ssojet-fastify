import { TokenError } from '@ssojet/server-js'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../src/index.js'
import { buildApp, cookieHeader, findCookie, logIn, resetServerJsCaches } from './helpers.js'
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
  vi.useRealTimers()
  restore()
  await app?.close()
})

const refreshCalls = () => idp.calls.filter((c) => c.body?.includes('grant_type=refresh_token'))

describe('getAccessToken', () => {
  it('returns the current token without touching the IdP or the cookie while it is fresh', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/token', headers: { cookie } })
    expect(res.json()).toEqual({ accessToken: 'at-1' })
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
    expect(refreshCalls()).toHaveLength(0)
  })

  it('refreshes an expiring token, rewrites the session cookie and keeps it working', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    idp.refreshResponse = { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 }
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600_000 })

    const res = await app.inject({ url: '/token', headers: { cookie } })
    expect(res.json()).toEqual({ accessToken: 'at-2' })
    expect(refreshCalls()).toHaveLength(1)
    expect(refreshCalls()[0]?.body).toContain('refresh_token=rt-1')

    const line = findCookie(res, '__ssojet_session') ?? ''
    expect(line).toMatch(/; HttpOnly/)
    expect(line).toMatch(/; SameSite=Lax/)
    expect(line).toMatch(/; Secure/)

    // The rotated cookie holds the new tokens: no second refresh needed.
    const again = await app.inject({ url: '/token', headers: { cookie: cookieHeader(res) } })
    expect(again.json()).toEqual({ accessToken: 'at-2' })
    expect(refreshCalls()).toHaveLength(1)
  })

  it('fails with a TokenError when expired and there is no refresh token', async () => {
    app = await buildApp()
    delete idp.tokenResponse.refresh_token
    const { cookie } = await logIn(app, idp)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600_000 })
    const res = await app.inject({ url: '/token', headers: { cookie } })
    expect(res.statusCode).toBe(500)
    expect(res.body).toContain('offline_access')
  })

  it('fails when the refresh is rejected by the IdP, without changing the cookie', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    idp.tokenStatus = 400
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600_000 })
    const res = await app.inject({ url: '/token', headers: { cookie } })
    expect(res.statusCode).toBe(500)
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
  })

  it('throws TokenError when there is no session', async () => {
    app = await buildApp()
    const res = await app.inject('/token-unguarded')
    expect(res.statusCode).toBe(500)
    expect(res.json().message).toContain('No authenticated session')
    const direct = api.getAccessToken({ ssojet: undefined } as never, {} as never)
    await expect(direct).rejects.toBeInstanceOf(TokenError)
  })

  it('updates request.ssojet after a refresh so later handlers see the new tokens', async () => {
    app = await buildApp()
    app.get('/two-step', async (request, reply) => {
      const { getAccessToken } = await import('../src/index.js')
      const first = await getAccessToken(request, reply)
      const second = await getAccessToken(request, reply)
      return { first, second, stored: request.ssojet.session?.accessToken }
    })
    const { cookie } = await logIn(app, idp)
    idp.refreshResponse = { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 }
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600_000 })
    const res = await app.inject({ url: '/two-step', headers: { cookie } })
    expect(res.json()).toEqual({ first: 'at-2', second: 'at-2', stored: 'at-2' })
    expect(refreshCalls()).toHaveLength(1)
  })
})
