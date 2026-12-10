import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { claimEquals, claimIncludes, requiresAuth } from '../src/index.js'
import { buildApp, logIn, resetServerJsCaches } from './helpers.js'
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

const HTML = { accept: 'text/html,application/xhtml+xml' }

describe('requiresAuth', () => {
  it('redirects an anonymous browser to /auth/login with an encoded returnTo', async () => {
    app = await buildApp()
    const res = await app.inject({ url: '/profile?tab=2&x=a b', headers: HTML })
    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe('/auth/login?returnTo=%2Fprofile%3Ftab%3D2%26x%3Da%2520b')
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('returns 401 JSON to an API client', async () => {
    app = await buildApp()
    const res = await app.inject({ url: '/profile', headers: { accept: 'application/json' } })
    expect(res.statusCode).toBe(401)
    expect(res.json()).toEqual({ error: 'unauthorized' })
  })

  it('returns 401 when there is no Accept header at all', async () => {
    app = await buildApp()
    const res = await app.inject('/profile')
    expect(res.statusCode).toBe(401)
  })

  it('returns 401 (not a redirect) for a non-GET request from a browser', async () => {
    app = await buildApp()
    const res = await app.inject({ method: 'POST', url: '/submit', headers: HTML })
    expect(res.statusCode).toBe(401)
  })

  it('lets an authenticated user through and exposes the user on request.ssojet', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/profile', headers: { cookie } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ sub: 'user-1', email: 'user@example.com' })
  })

  it('treats a tampered cookie as anonymous', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/profile', headers: { cookie: `${cookie}zz` } })
    expect(res.statusCode).toBe(401)
  })

  it('is safe on a server where the plugin was never registered (always anonymous)', async () => {
    app = Fastify()
    app.get('/p', { preHandler: requiresAuth() }, async () => ({ ok: true }))
    const res = await app.inject('/p')
    expect(res.statusCode).toBe(401)
  })
})

describe('claimEquals', () => {
  it('allows a matching claim', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { role: 'admin' }
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/admin', headers: { cookie } })
    expect(res.statusCode).toBe(200)
  })

  it('returns 403 for a different value', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { role: 'viewer' }
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/admin', headers: { cookie } })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: 'forbidden' })
  })

  it('returns 403 when the claim is absent', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    expect((await app.inject({ url: '/admin', headers: { cookie } })).statusCode).toBe(403)
  })

  it('returns 401 (from requiresAuth) before checking claims when anonymous', async () => {
    app = await buildApp()
    expect((await app.inject('/admin')).statusCode).toBe(401)
  })

  it('returns 403 on its own when used without requiresAuth and anonymous', async () => {
    app = Fastify()
    app.get('/p', { preHandler: claimEquals('role', 'admin') }, async () => ({ ok: true }))
    expect((await app.inject('/p')).statusCode).toBe(403)
  })
})

describe('claimIncludes', () => {
  it('allows when an array claim contains all values', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { groups: ['eng', 'ops', 'sales'] }
    const { cookie } = await logIn(app, idp)
    expect((await app.inject({ url: '/groups', headers: { cookie } })).statusCode).toBe(200)
  })

  it('returns 403 when one value is missing', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { groups: ['eng'] }
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/groups', headers: { cookie } })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: 'forbidden' })
  })

  it('supports a space-separated string claim', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { scope: 'read write admin' }
    const { cookie } = await logIn(app, idp)
    expect((await app.inject({ url: '/scopes', headers: { cookie } })).statusCode).toBe(200)
  })

  it('returns 403 for a string claim missing a value', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { scope: 'read' }
    const { cookie } = await logIn(app, idp)
    expect((await app.inject({ url: '/scopes', headers: { cookie } })).statusCode).toBe(403)
  })

  it('returns 403 for a claim that is neither array nor string', async () => {
    app = await buildApp()
    idp.idTokenOverrides = { groups: 5 }
    const { cookie } = await logIn(app, idp)
    expect((await app.inject({ url: '/groups', headers: { cookie } })).statusCode).toBe(403)
  })

  it('returns 403 when the claim is absent', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    expect((await app.inject({ url: '/groups', headers: { cookie } })).statusCode).toBe(403)
  })

  it('returns 403 when anonymous and used alone', async () => {
    app = Fastify()
    app.get('/p', { preHandler: claimIncludes('groups', 'a') }, async () => ({ ok: true }))
    expect((await app.inject('/p')).statusCode).toBe(403)
  })
})
