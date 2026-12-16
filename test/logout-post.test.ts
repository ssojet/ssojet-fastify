import type { IncomingMessage } from 'node:http'
import { PassThrough } from 'node:stream'
import { ConfigError } from '@ssojet/server-js'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { type SsojetOptions, ssojet } from '../src/index.js'
import {
  BodyTooLargeError,
  isAllowedLogoutRequest,
  parseTrustedOrigins,
  readLimitedBody,
  resetGetLogoutWarning,
} from '../src/logout.js'
import {
  APP_BASE_URL,
  buildApp,
  findCookie,
  logIn,
  resetServerJsCaches,
  TEST_OPTIONS,
} from './helpers.js'
import { createMockIdp, type MockIdp } from './mock-idp.js'

let idp: MockIdp
let restore: () => void
let app: FastifyInstance
let warn: ReturnType<typeof vi.spyOn>

const CLEARED = /Max-Age=0/
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

beforeAll(async () => {
  idp = await createMockIdp()
})
beforeEach(() => {
  resetServerJsCaches()
  idp.reset()
  restore = idp.install()
  resetGetLogoutWarning()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  restore()
  warn.mockRestore()
  await app?.close()
})

function post(
  url: string,
  headers: Record<string, string> = {},
  payload?: string | Record<string, unknown>,
) {
  return app.inject({ method: 'POST', url, headers, ...(payload !== undefined ? { payload } : {}) })
}

describe('isAllowedLogoutRequest', () => {
  const origin = 'https://myapp.com'
  it.each([
    [{ 'sec-fetch-site': 'same-origin' }, true],
    [{ 'sec-fetch-site': 'none' }, true],
    [{ 'sec-fetch-site': 'same-site' }, false],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ 'sec-fetch-site': 'cross-site', origin }, false],
    [{ origin }, true],
    [{ origin: 'https://myapp.com:443' }, true],
    [{ origin: 'https://evil.com' }, false],
    [{ origin: 'http://myapp.com' }, false],
    [{ origin: 'null' }, false],
    [{ origin: 'https://evil.com', referer: `${origin}/page` }, false],
    [{ referer: `${origin}/settings?x=1` }, true],
    [{ referer: 'https://evil.com/' }, false],
    [{ referer: 'not a url' }, false],
    [{ origin: [origin, origin] }, false],
    [{}, false],
  ])('%j -> %s', (headers, expected) => {
    expect(isAllowedLogoutRequest(headers, origin)).toBe(expected)
  })
})

describe('isAllowedLogoutRequest with trusted origins', () => {
  const origin = 'https://myapp.com'
  const spa = 'https://app.example.com'
  const trusted = new Set([spa])
  it.each([
    [{ 'sec-fetch-site': 'cross-site', origin: spa }, true],
    [{ 'sec-fetch-site': 'same-site', origin: spa }, true],
    [{ 'sec-fetch-site': 'cross-site', origin: 'https://evil.com' }, false],
    [{ 'sec-fetch-site': 'cross-site', origin: 'null' }, false],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ 'sec-fetch-site': 'cross-site', origin }, false],
    [{ 'sec-fetch-site': 'cross-site', referer: `${spa}/x` }, false],
    [{ origin: spa }, true],
    [{ origin: 'https://app.example.com:443' }, true],
    [{ origin }, true],
    [{ origin: 'https://evil.com' }, false],
    [{ referer: `${spa}/account` }, true],
    [{ referer: 'https://evil.com/' }, false],
    [{}, false],
  ])('%j -> %s', (headers, expected) => {
    expect(isAllowedLogoutRequest(headers, origin, trusted)).toBe(expected)
  })
})

describe('parseTrustedOrigins', () => {
  it('accepts https origins and http on localhost', () => {
    expect(
      parseTrustedOrigins([
        'https://app.example.com',
        'https://app.example.com:8443',
        'http://localhost:5173',
        'http://127.0.0.1:3000',
        'http://[::1]:3000',
      ]),
    ).toEqual(
      new Set([
        'https://app.example.com',
        'https://app.example.com:8443',
        'http://localhost:5173',
        'http://127.0.0.1:3000',
        'http://[::1]:3000',
      ]),
    )
    expect(parseTrustedOrigins(undefined)).toEqual(new Set())
    expect(parseTrustedOrigins([])).toEqual(new Set())
  })

  it.each([
    'https://app.example.com/',
    'https://app.example.com/path',
    'https://app.example.com?x=1',
    'https://user:pw@app.example.com',
    'https://APP.example.com',
    'https://app.example.com:443',
    'http://app.example.com',
    'app.example.com',
    'not a url',
    '',
    '*',
  ])('rejects %j with ConfigError naming it', (entry) => {
    expect(() => parseTrustedOrigins([entry])).toThrow(ConfigError)
    expect(() => parseTrustedOrigins([entry])).toThrow(`"${entry}" is not an origin`)
  })
})

describe('readLimitedBody', () => {
  function stream(headers: Record<string, string> = {}) {
    const s = new PassThrough() as PassThrough & { headers: Record<string, string> }
    s.headers = headers
    return s
  }
  const read = (s: ReturnType<typeof stream>, limit: number) =>
    readLimitedBody(s as unknown as IncomingMessage, limit)

  it('reads a body under the limit', async () => {
    const s = stream()
    const body = read(s, 10)
    s.end('abc')
    await expect(body).resolves.toBe('abc')
  })

  it('rejects a declared Content-Length over the limit without reading', async () => {
    await expect(read(stream({ 'content-length': '11' }), 10)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    )
  })

  it('rejects a streamed (chunked) body once it passes the limit', async () => {
    const s = stream()
    const body = read(s, 10)
    s.write('123456')
    s.write('7890123')
    await expect(body).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  it('rejects on a stream error', async () => {
    const s = stream()
    const body = read(s, 10)
    s.destroy(new Error('aborted'))
    await expect(body).rejects.toThrow('aborted')
  })
})

const POST_OPTIONS: SsojetOptions = { ...TEST_OPTIONS, logout: { handlePost: true } }

/** buildApp with the SDK's POST /auth/logout turned on. */
function postApp(options: SsojetOptions = {}): Promise<FastifyInstance> {
  return buildApp({ ...options, logout: { handlePost: true, ...options.logout } })
}

describe('POST /auth/logout', () => {
  it.each([
    ['Sec-Fetch-Site: same-origin', { 'sec-fetch-site': 'same-origin' }],
    ['Sec-Fetch-Site: none', { 'sec-fetch-site': 'none' }],
    ['a same-origin Origin', { origin: APP_BASE_URL }],
    ['a same-origin Referer', { referer: `${APP_BASE_URL}/account` }],
  ])('logs out and redirects 303 with %s', async (_name, headers) => {
    app = await postApp()
    const { cookie } = await logIn(app, idp)
    const res = await post('/auth/logout', { ...headers, cookie })
    expect(res.statusCode).toBe(303)
    expect(res.headers.location).toBe(`${APP_BASE_URL}/`)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(findCookie(res, '__ssojet_session')).toMatch(CLEARED)
    expect(findCookie(res, '__ssojet_tx')).toMatch(CLEARED)
  })

  it.each([
    ['a cross-site Origin', { origin: 'https://evil.com' }],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { 'sec-fetch-site': 'same-site' }],
    ['Origin: null', { origin: 'null' }],
    ['a cross-site Referer', { referer: 'https://evil.com/page' }],
    ['no origin headers', {}],
  ])('refuses %s with 403 and leaves the session alone', async (_name, headers) => {
    app = await postApp()
    const { cookie } = await logIn(app, idp)
    const res = await post('/auth/logout', { ...headers, ...FORM, cookie }, 'returnTo=%2Fbye')
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: 'forbidden' })
    expect(res.headers.location).toBeUndefined()
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
    const me = await app.inject({ url: '/auth/session', headers: { cookie } })
    expect(me.json().isAuthenticated).toBe(true)
  })

  it('reads returnTo from a urlencoded form field', async () => {
    app = await postApp()
    const res = await post('/auth/logout', { origin: APP_BASE_URL, ...FORM }, 'returnTo=%2Fgoodbye')
    expect(res.statusCode).toBe(303)
    expect(res.headers.location).toBe(`${APP_BASE_URL}/goodbye`)
  })

  it('reads returnTo from the query string', async () => {
    app = await postApp()
    const res = await post('/auth/logout?returnTo=%2Fgoodbye', { origin: APP_BASE_URL })
    expect(res.headers.location).toBe(`${APP_BASE_URL}/goodbye`)
  })

  it('prefers the form field over the query string', async () => {
    app = await postApp()
    const res = await post(
      '/auth/logout?returnTo=%2Fquery',
      { origin: APP_BASE_URL, ...FORM },
      'returnTo=%2Fform',
    )
    expect(res.headers.location).toBe(`${APP_BASE_URL}/form`)
  })

  it.each(['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)'])(
    'collapses a hostile returnTo (%s) to /',
    async (returnTo) => {
      app = await postApp()
      const form = await post(
        '/auth/logout',
        { origin: APP_BASE_URL, ...FORM },
        new URLSearchParams({ returnTo }).toString(),
      )
      expect(form.statusCode).toBe(303)
      expect(form.headers.location).toBe(`${APP_BASE_URL}/`)
      const query = await post(`/auth/logout?returnTo=${encodeURIComponent(returnTo)}`, {
        origin: APP_BASE_URL,
      })
      expect(query.headers.location).toBe(`${APP_BASE_URL}/`)
    },
  )

  it('ignores a repeated returnTo form field', async () => {
    app = await postApp()
    const res = await post(
      '/auth/logout',
      { origin: APP_BASE_URL, ...FORM },
      'returnTo=%2Fa&returnTo=%2Fb',
    )
    expect(res.headers.location).toBe(`${APP_BASE_URL}/`)
  })

  it('accepts an empty body, an empty form and other content types', async () => {
    app = await postApp()
    expect((await post('/auth/logout', { origin: APP_BASE_URL })).statusCode).toBe(303)
    expect((await post('/auth/logout', { origin: APP_BASE_URL, ...FORM }, '')).statusCode).toBe(303)
    const json = await post('/auth/logout', { origin: APP_BASE_URL }, { returnTo: '/ignored' })
    expect(json.statusCode).toBe(303)
    expect(json.headers.location).toBe(`${APP_BASE_URL}/`)
    const multipart = await post(
      '/auth/logout',
      { origin: APP_BASE_URL, 'content-type': 'multipart/form-data; boundary=x' },
      '--x--',
    )
    expect(multipart.statusCode).toBe(303)
  })

  it('refuses a body over the size cap with 413', async () => {
    app = await postApp()
    const { cookie } = await logIn(app, idp)
    const res = await post(
      '/auth/logout',
      { origin: APP_BASE_URL, ...FORM, cookie },
      `returnTo=%2Fx&pad=${'a'.repeat(5000)}`,
    )
    expect(res.statusCode).toBe(413)
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
  })

  it('leaves body parsing on the app’s own routes unchanged', async () => {
    app = Fastify()
    await app.register(ssojet, POST_OPTIONS)
    // Answers the parsed body's size, not the body itself.
    app.post('/echo', async (request) => ({
      padLength: (request.body as { pad: string }).pad.length,
    }))
    const big = { pad: 'a'.repeat(10_000) }
    const res = await app.inject({ method: 'POST', url: '/echo', payload: big })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ padLength: 10_000 })
    const form = await app.inject({ method: 'POST', url: '/echo', headers: FORM, payload: 'a=1' })
    expect(form.statusCode).toBe(415)
  })

  it('leaves an app-registered POST /auth/logout in charge: the app starts and its handler answers', async () => {
    app = Fastify()
    await app.register(ssojet, POST_OPTIONS)
    app.post('/auth/logout', async () => ({ handledBy: 'app' }))
    await app.ready()
    const res = await post('/auth/logout', { origin: 'https://evil.com' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ handledBy: 'app' })
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
  })

  it('runs before any app content-type parser and before a custom not-found handler', async () => {
    app = Fastify()
    let parsed = 0
    let notFound = 0
    app.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string' },
      (_request, body, done) => {
        parsed++
        done(null, body)
      },
    )
    app.setNotFoundHandler((_request, reply) => {
      notFound++
      return reply.code(404).send({ custom: true })
    })
    await app.register(ssojet, POST_OPTIONS)
    const res = await post('/auth/logout?x=1', { origin: APP_BASE_URL, ...FORM }, 'returnTo=%2Fbye')
    expect(res.statusCode).toBe(303)
    expect(res.headers.location).toBe(`${APP_BASE_URL}/bye`)
    expect(parsed).toBe(0)
    expect(notFound).toBe(0)
  })

  it('does not handle other paths or methods', async () => {
    app = await postApp()
    expect((await post('/auth/logout/x', { origin: APP_BASE_URL })).statusCode).toBe(404)
    const put = await app.inject({
      method: 'PUT',
      url: '/auth/logout',
      headers: { origin: APP_BASE_URL },
    })
    expect(put.statusCode).toBe(404)
  })

  it('redirects to the IdP end_session_endpoint when advertised', async () => {
    idp.supportsEndSession = true
    app = await postApp()
    const { cookie } = await logIn(app, idp)
    const res = await post(
      '/auth/logout',
      { origin: APP_BASE_URL, ...FORM, cookie },
      'returnTo=%2Fbye',
    )
    expect(res.statusCode).toBe(303)
    const url = new URL(String(res.headers.location))
    expect(`${url.origin}${url.pathname}`).toBe('https://test-tenant.auth.ssojet.com/oidc/logout')
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${APP_BASE_URL}/bye`)
    expect(url.searchParams.get('client_id')).toBe('client-abc')
    expect(url.searchParams.get('id_token_hint')).toBeTruthy()
  })

  it('returns a generic 500 when discovery fails', async () => {
    idp.discoveryFails = true
    app = await postApp()
    const res = await post('/auth/logout', { origin: APP_BASE_URL })
    expect(res.statusCode).toBe(500)
    expect(res.json()).toEqual({ error: 'logout_failed' })
  })

  describe('logout.trustedOrigins', () => {
    const SPA = 'https://app.example.com'

    it('fails registration with ConfigError for an invalid entry', async () => {
      await expect(
        postApp({ logout: { trustedOrigins: ['https://app.example.com/'] } }),
      ).rejects.toThrow(ConfigError)
      await expect(
        postApp({ logout: { trustedOrigins: ['http://app.example.com'] } }),
      ).rejects.toThrow('logout.trustedOrigins: "http://app.example.com" is not an origin')
    })

    it.each([
      [
        'Sec-Fetch-Site: cross-site and a trusted Origin',
        { 'sec-fetch-site': 'cross-site', origin: SPA },
      ],
      [
        'Sec-Fetch-Site: same-site and a trusted Origin',
        { 'sec-fetch-site': 'same-site', origin: SPA },
      ],
      ['a trusted Origin only', { origin: SPA }],
      ['a trusted Referer only', { referer: `${SPA}/account` }],
    ])('logs out and redirects 303 with %s', async (_name, headers) => {
      app = await buildApp({ logout: { allowGet: false, trustedOrigins: [SPA] } })
      const { cookie } = await logIn(app, idp)
      const res = await post('/auth/logout', { ...headers, ...FORM, cookie }, 'returnTo=%2Fbye')
      expect(res.statusCode).toBe(303)
      expect(res.headers.location).toBe(`${APP_BASE_URL}/bye`)
      expect(findCookie(res, '__ssojet_session')).toMatch(CLEARED)
    })

    it.each([
      ['an untrusted Origin', { 'sec-fetch-site': 'cross-site', origin: 'https://evil.com' }],
      ['an untrusted Origin without Sec-Fetch-Site', { origin: 'https://evil.com' }],
      ['Sec-Fetch-Site: cross-site without Origin', { 'sec-fetch-site': 'cross-site' }],
      [
        'Sec-Fetch-Site: cross-site with only a trusted Referer',
        { 'sec-fetch-site': 'cross-site', referer: `${SPA}/x` },
      ],
    ])('refuses %s with 403 and leaves the session alone', async (_name, headers) => {
      app = await postApp({ logout: { trustedOrigins: [SPA] } })
      const { cookie } = await logIn(app, idp)
      const res = await post('/auth/logout', { ...headers, cookie })
      expect(res.statusCode).toBe(403)
      expect(findCookie(res, '__ssojet_session')).toBeUndefined()
    })

    it('still accepts the app’s own origin', async () => {
      app = await postApp({ logout: { trustedOrigins: [SPA] } })
      expect((await post('/auth/logout', { origin: APP_BASE_URL })).statusCode).toBe(303)
    })
  })

  it('is served when GET logout is disabled', async () => {
    app = await buildApp({ logout: { allowGet: false } })
    expect((await post('/auth/logout', { origin: APP_BASE_URL })).statusCode).toBe(303)
  })

  it('does not print the GET deprecation warning', async () => {
    app = await postApp({ logout: { warnOnGet: true } })
    await post('/auth/logout', { origin: APP_BASE_URL })
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('POST /auth/logout with default options', () => {
  async function notFoundOnMain() {
    const bare = Fastify()
    const res = await bare.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { origin: APP_BASE_URL },
    })
    await bare.close()
    return res
  }

  it('backward compatibility: reaches Fastify’s not-found handler, as without the plugin', async () => {
    const expected = await notFoundOnMain()
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await post(
      '/auth/logout',
      { origin: APP_BASE_URL, ...FORM, cookie },
      'returnTo=%2Fbye',
    )
    expect(res.statusCode).toBe(404)
    expect(res.statusCode).toBe(expected.statusCode)
    expect(res.json()).toEqual(expected.json())
    expect(res.headers['set-cookie']).toBeUndefined()
    const me = await app.inject({ url: '/auth/session', headers: { cookie } })
    expect(me.json().isAuthenticated).toBe(true)
  })

  it('reaches the app’s custom not-found handler', async () => {
    app = Fastify()
    app.setNotFoundHandler((_request, reply) => reply.code(404).send({ custom: true }))
    await app.register(ssojet, TEST_OPTIONS)
    const res = await post('/auth/logout', { origin: APP_BASE_URL })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ custom: true })
  })

  it('leaves an app-registered POST /auth/logout in charge', async () => {
    app = Fastify()
    await app.register(ssojet, TEST_OPTIONS)
    app.post('/auth/logout', async () => ({ handledBy: 'app' }))
    const res = await post('/auth/logout', { origin: APP_BASE_URL })
    expect(res.json()).toEqual({ handledBy: 'app' })
  })

  it('stays off with handlePost: false', async () => {
    app = await buildApp({ logout: { handlePost: false } })
    expect((await post('/auth/logout', { origin: APP_BASE_URL })).statusCode).toBe(404)
  })

  it('is served with allowGet: false and an explicit handlePost: true', async () => {
    app = await buildApp({ logout: { allowGet: false, handlePost: true } })
    expect((await post('/auth/logout', { origin: APP_BASE_URL })).statusCode).toBe(303)
  })

  it('refuses allowGet: false with handlePost: false at registration', async () => {
    await expect(buildApp({ logout: { allowGet: false, handlePost: false } })).rejects.toThrow(
      ConfigError,
    )
  })
})

describe('GET /auth/logout', () => {
  it('backward compatibility: still logs out by default', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/logout?returnTo=%2Fbye', headers: { cookie } })
    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe(`${APP_BASE_URL}/bye`)
    expect(findCookie(res, '__ssojet_session')).toMatch(CLEARED)
  })

  it('answers 405 with Allow: POST when allowGet is false, leaving the session alone', async () => {
    app = await buildApp({ logout: { allowGet: false } })
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/logout', headers: { cookie } })
    expect(res.statusCode).toBe(405)
    expect(res.headers.allow).toBe('POST')
    expect(res.headers.location).toBeUndefined()
    expect(findCookie(res, '__ssojet_session')).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })

  it('prints nothing by default', async () => {
    app = await buildApp()
    const { cookie } = await logIn(app, idp)
    const res = await app.inject({ url: '/auth/logout', headers: { cookie } })
    expect(res.statusCode).toBe(302)
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns once per process with warnOnGet: true, with no user data', async () => {
    app = await buildApp({ logout: { warnOnGet: true } })
    const { cookie } = await logIn(app, idp)
    await app.inject({ url: '/auth/logout?returnTo=%2Fsecret-path', headers: { cookie } })
    await app.inject('/auth/logout')
    const second = await buildApp({ logout: { warnOnGet: true } })
    await second.inject('/auth/logout')
    await second.close()
    expect(warn).toHaveBeenCalledTimes(1)
    const message = String(warn.mock.calls[0]?.[0])
    expect(message).toContain('deprecated')
    expect(message).toContain('allowGet: false')
    expect(message).not.toContain('secret-path')
    expect(message).not.toContain('__ssojet_session')
  })

  it('stays silent with warnOnGet: false', async () => {
    app = await buildApp({ logout: { warnOnGet: false } })
    const res = await app.inject('/auth/logout')
    expect(res.statusCode).toBe(302)
    expect(warn).not.toHaveBeenCalled()
  })
})
