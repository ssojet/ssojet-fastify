import rateLimit from '@fastify/rate-limit'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_AUTH_RATE_LIMIT, ssojet } from '../src/index.js'
import { buildApp, logIn, resetServerJsCaches, TEST_OPTIONS } from './helpers.js'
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

async function hit(url: string, times: number, ip = '203.0.113.7') {
  const codes: number[] = []
  for (let i = 0; i < times; i++) {
    codes.push((await app.inject({ url, remoteAddress: ip })).statusCode)
  }
  return codes
}

describe('auth route rate limit', () => {
  it('is off by default: no 429 and no rate-limit headers, however many requests', async () => {
    app = await buildApp()
    for (const url of ['/auth/login', '/auth/callback?code=x&state=y']) {
      for (let i = 0; i < 100; i++) {
        const res = await app.inject({ url, remoteAddress: '203.0.113.7' })
        expect(res.statusCode).not.toBe(429)
        expect(res.headers['retry-after']).toBeUndefined()
        for (const name of Object.keys(res.headers)) {
          expect(name).not.toMatch(/^x-ratelimit-/)
        }
      }
    }
  })

  it('rateLimit: true uses 60 requests a minute per client on each auth route', async () => {
    expect(DEFAULT_AUTH_RATE_LIMIT).toEqual({ max: 60, timeWindow: '1 minute' })
    app = await buildApp({ rateLimit: true })
    const codes = await hit('/auth/login', 61)
    expect(codes.slice(0, 60).every((c) => c === 302)).toBe(true)
    expect(codes[60]).toBe(429)
  })

  it('fills fields left out of a rateLimit object from the defaults', async () => {
    app = await buildApp({ rateLimit: { keyGenerator: () => 'everyone' } })
    const res = await app.inject({ url: '/auth/login', remoteAddress: '203.0.113.7' })
    expect(res.headers['x-ratelimit-limit']).toBe('60')
  })

  it('answers 429 with Retry-After once a client is over the limit', async () => {
    app = await buildApp({ rateLimit: { max: 2, timeWindow: 60_000 } })
    expect(await hit('/auth/login', 2)).toEqual([302, 302])
    const res = await app.inject({ url: '/auth/login', remoteAddress: '203.0.113.7' })
    expect(res.statusCode).toBe(429)
    expect(res.headers['retry-after']).toBeDefined()
    // No transaction cookie and no IdP redirect for a refused request.
    expect(res.headers['set-cookie']).toBeUndefined()
    expect(res.headers.location).toBeUndefined()
  })

  it('limits the callback too', async () => {
    app = await buildApp({ rateLimit: { max: 1, timeWindow: 60_000 } })
    expect(await hit('/auth/callback?code=x&state=y', 2)).toEqual([400, 429])
  })

  it('counts each client separately', async () => {
    app = await buildApp({ rateLimit: { max: 1, timeWindow: 60_000 } })
    expect(await hit('/auth/login', 2, '203.0.113.7')).toEqual([302, 429])
    expect(await hit('/auth/login', 1, '198.51.100.9')).toEqual([302])
  })

  it('leaves the normal login flow working under the limit', async () => {
    app = await buildApp({ rateLimit: { max: 5, timeWindow: 60_000 } })
    const { callback, cookie } = await logIn(app, idp, '/dashboard')
    expect(callback.statusCode).toBe(302)
    expect(callback.headers.location).toBe('/dashboard')
    const profile = await app.inject({ url: '/profile', headers: { cookie } })
    expect(profile.statusCode).toBe(200)
  })

  it('does not limit the app’s own routes or the other auth routes', async () => {
    app = await buildApp({ rateLimit: { max: 1, timeWindow: 60_000 } })
    expect(await hit('/', 5)).toEqual([200, 200, 200, 200, 200])
    expect(await hit('/auth/session', 5)).toEqual([200, 200, 200, 200, 200])
  })

  it('stays off with rateLimit: false', async () => {
    app = await buildApp({ rateLimit: false })
    const codes = await hit('/auth/login', 70)
    expect(codes.every((c) => c === 302)).toBe(true)
  })

  it('accepts a custom key generator', async () => {
    app = await buildApp({
      rateLimit: { max: 1, timeWindow: 60_000, keyGenerator: () => 'everyone' },
    })
    expect(await hit('/auth/login', 1, '203.0.113.7')).toEqual([302])
    expect(await hit('/auth/login', 1, '198.51.100.9')).toEqual([429])
  })

  it('uses an app-registered @fastify/rate-limit instead of adding a second one', async () => {
    app = Fastify()
    let exceeded = 0
    await app.register(rateLimit, { global: false, onExceeded: () => exceeded++ })
    await app.register(ssojet, { ...TEST_OPTIONS, rateLimit: { max: 1, timeWindow: 60_000 } })
    expect(await hit('/auth/login', 2)).toEqual([302, 429])
    // The app's instance (with its hooks and store) enforced the limit.
    expect(exceeded).toBe(1)
  })

  it('does not apply an app-wide global limiter twice to the auth routes', async () => {
    app = Fastify()
    await app.register(rateLimit, { global: true, max: 1000, timeWindow: 60_000 })
    await app.register(ssojet, { ...TEST_OPTIONS, rateLimit: { max: 2, timeWindow: 60_000 } })
    const res = await app.inject({ url: '/auth/login', remoteAddress: '203.0.113.7' })
    expect(res.headers['x-ratelimit-limit']).toBe('2')
    expect(await hit('/auth/login', 2)).toEqual([302, 429])
  })
})
