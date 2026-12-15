import type { FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp, cookieValue, findCookie, resetServerJsCaches } from './helpers.js'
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

describe('GET /auth/login', () => {
  it('redirects to the IdP authorize endpoint with PKCE, state and nonce', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login')
    expect(res.statusCode).toBe(302)
    const url = new URL(String(res.headers.location))
    expect(`${url.origin}${url.pathname}`).toBe('https://test-tenant.auth.ssojet.com/authorize')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe('client-abc')
    expect(url.searchParams.get('redirect_uri')).toBe('https://myapp.com/auth/callback')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBeTruthy()
    expect(url.searchParams.get('state')).toBeTruthy()
    expect(url.searchParams.get('nonce')).toBeTruthy()
    expect(url.searchParams.get('scope')).toBe('openid profile email offline_access')
  })

  it('is never cached', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login')
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('sets a hardened transaction cookie (HttpOnly, SameSite=Lax, Path=/, Secure, 10 min)', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login')
    const line = findCookie(res, '__ssojet_tx')
    expect(line).toBeDefined()
    expect(line).toMatch(/; HttpOnly/)
    expect(line).toMatch(/; SameSite=Lax/)
    expect(line).toMatch(/; Path=\//)
    expect(line).toMatch(/; Secure/)
    expect(line).toMatch(/Max-Age=600/)
    // The cookie is sealed, not readable plaintext.
    expect(cookieValue(line ?? '')).not.toContain('state')
  })

  it('omits Secure when the app runs on plain http (local development)', async () => {
    app = await buildApp({ appBaseUrl: 'http://localhost:3000' })
    const res = await app.inject('/auth/login')
    expect(findCookie(res, '__ssojet_tx')).not.toMatch(/Secure/)
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3000/auth/callback')
  })

  it('stores a safe returnTo in the sealed transaction', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login?returnTo=%2Fdashboard%3Ftab%3D2')
    const tx = await app.ssojet.client.readTransaction(
      cookieValue(findCookie(res, '__ssojet_tx') ?? ''),
    )
    expect(tx.returnTo).toBe('/dashboard?tab=2')
  })

  it('defaults returnTo to / when absent', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login')
    const tx = await app.ssojet.client.readTransaction(
      cookieValue(findCookie(res, '__ssojet_tx') ?? ''),
    )
    expect(tx.returnTo).toBe('/')
  })

  it.each([
    ['absolute URL', 'https://evil.example/phish'],
    ['protocol-relative', '//evil.example'],
    ['backslash trick', '/\\evil.example'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['data scheme', 'data:text/html,<script>1</script>'],
    ['no leading slash', 'evil.example'],
    ['newline injection', '/ok\r\nSet-Cookie: x=1'],
    ['tab trick', '/\t/evil.example'],
    ['empty string', ''],
  ])('rejects the open-redirect payload (%s) and falls back to /', async (_name, payload) => {
    app = await buildApp()
    const res = await app.inject(`/auth/login?returnTo=${encodeURIComponent(payload)}`)
    expect(res.statusCode).toBe(302)
    const tx = await app.ssojet.client.readTransaction(
      cookieValue(findCookie(res, '__ssojet_tx') ?? ''),
    )
    expect(tx.returnTo).toBe('/')
  })

  it('ignores a repeated returnTo parameter (array) instead of crashing', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login?returnTo=/a&returnTo=/b')
    expect(res.statusCode).toBe(302)
    const tx = await app.ssojet.client.readTransaction(
      cookieValue(findCookie(res, '__ssojet_tx') ?? ''),
    )
    expect(tx.returnTo).toBe('/')
  })

  it('passes configured authorizationParams through to the IdP', async () => {
    app = await buildApp({ authorizationParams: { prompt: 'login', organization: 'org_1' } })
    const res = await app.inject('/auth/login')
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.get('prompt')).toBe('login')
    expect(url.searchParams.get('organization')).toBe('org_1')
  })

  it('forwards connection_id, the parameter SSOJet routes on', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login?connection_id=conn_123')
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.get('connection_id')).toBe('conn_123')
  })

  it('forwards login_hint, connection, organization and prompt', async () => {
    app = await buildApp()
    const res = await app.inject(
      '/auth/login?login_hint=ada%40acme.com&connection=c1&organization=o1&prompt=login',
    )
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.get('login_hint')).toBe('ada@acme.com')
    expect(url.searchParams.get('connection')).toBe('c1')
    expect(url.searchParams.get('organization')).toBe('o1')
    expect(url.searchParams.get('prompt')).toBe('login')
  })

  it('does not forward parameters outside the allowlist', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login?redirect_uri=https://evil.example&foo=1&tenant=t1')
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.get('redirect_uri')).toBe('https://myapp.com/auth/callback')
    expect(url.searchParams.get('foo')).toBeNull()
    expect(url.searchParams.get('tenant')).toBeNull()
  })

  it('ignores a repeated forwarded parameter (array)', async () => {
    app = await buildApp()
    const res = await app.inject('/auth/login?connection_id=a&connection_id=b')
    expect(res.statusCode).toBe(302)
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.has('connection_id')).toBe(false)
  })

  it('lets configured authorizationParams win over a forwarded parameter', async () => {
    app = await buildApp({ authorizationParams: { connection_id: 'pinned' } })
    const res = await app.inject('/auth/login?connection_id=visitor&login_hint=a%40b.c')
    const url = new URL(String(res.headers.location))
    expect(url.searchParams.getAll('connection_id')).toEqual(['pinned'])
    expect(url.searchParams.get('login_hint')).toBe('a@b.c')
  })

  it('returns a generic 500 and sets no cookie when discovery fails', async () => {
    idp.discoveryFails = true
    app = await buildApp()
    const res = await app.inject('/auth/login')
    expect(res.statusCode).toBe(500)
    expect(res.json()).toEqual({ error: 'login_failed' })
    expect(findCookie(res, '__ssojet_tx')).toBeUndefined()
  })

  it('returns a generic 500 when authorizationParams try to override a reserved parameter', async () => {
    app = await buildApp({ authorizationParams: { state: 'forced' } })
    const res = await app.inject('/auth/login')
    expect(res.statusCode).toBe(500)
    expect(res.json()).toEqual({ error: 'login_failed' })
  })
})
