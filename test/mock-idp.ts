import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export const DOMAIN = 'test-tenant.auth.ssojet.com'
export const ISSUER = `https://${DOMAIN}/`
export const CLIENT_ID = 'client-abc'
export const CLIENT_SECRET = 'secret-xyz'
export const SESSION_KEY = 'a-session-secret-at-least-32-characters!!'
export const OLD_SESSION_KEY = 'an-older-session-secret-32-chars-long!!'

export interface MockCall {
  url: string
  method: string
  body: string | undefined
}

export interface MockIdp {
  /** Replace global fetch; returns a restore function. */
  install(): () => void
  /** Claims merged into the id_token issued by the token endpoint. */
  idTokenOverrides: Record<string, unknown>
  /** Issuer / audience to put in the id_token (to test rejection). */
  idTokenIssuer: string
  idTokenAudience: string
  calls: MockCall[]
  /** Fields of the token endpoint response (id_token is added automatically). */
  tokenResponse: Record<string, unknown>
  /** Overrides the token response for refresh_token grants. */
  refreshResponse: Record<string, unknown> | undefined
  tokenStatus: number
  supportsEndSession: boolean
  discoveryFails: boolean
  reset(): void
}

export async function createMockIdp(): Promise<MockIdp> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }

  const defaults = () => ({
    idTokenOverrides: {} as Record<string, unknown>,
    idTokenIssuer: ISSUER,
    idTokenAudience: CLIENT_ID,
    calls: [] as MockCall[],
    tokenResponse: {
      access_token: 'at-1',
      refresh_token: 'rt-1',
      token_type: 'Bearer',
      expires_in: 3600,
    } as Record<string, unknown>,
    refreshResponse: undefined as Record<string, unknown> | undefined,
    tokenStatus: 200,
    supportsEndSession: false,
    discoveryFails: false,
  })

  const mock: MockIdp = {
    ...defaults(),
    install: () => () => {},
    reset() {
      Object.assign(mock, defaults())
    },
  }

  async function issueIdToken(overrides: Record<string, unknown>): Promise<string> {
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({
      nonce: 'test-nonce',
      email: 'user@example.com',
      name: 'Test User',
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(mock.idTokenIssuer)
      .setAudience(mock.idTokenAudience)
      .setSubject('user-1')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey)
  }

  mock.install = () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : init?.body?.toString()
      mock.calls.push({ url, method, body })
      const json = (d: unknown, s = 200) =>
        new Response(JSON.stringify(d), {
          status: s,
          headers: { 'content-type': 'application/json' },
        })

      if (url.endsWith('/.well-known/openid-configuration')) {
        if (mock.discoveryFails) return json({ error: 'down' }, 503)
        const doc: Record<string, unknown> = {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}authorize`,
          token_endpoint: `${ISSUER}oauth2/token`,
          userinfo_endpoint: `${ISSUER}userinfo`,
          jwks_uri: `${ISSUER}.well-known/jwks.json`,
          code_challenge_methods_supported: ['S256'],
          id_token_signing_alg_values_supported: ['RS256'],
        }
        if (mock.supportsEndSession) doc.end_session_endpoint = `${ISSUER}oidc/logout`
        return json(doc)
      }
      if (url.endsWith('/.well-known/jwks.json')) return json({ keys: [jwk] })
      if (url.endsWith('/oauth2/token')) {
        if (mock.tokenStatus !== 200) return json({ error: 'invalid_grant' }, mock.tokenStatus)
        const isRefresh = body?.includes('grant_type=refresh_token') ?? false
        const response =
          isRefresh && mock.refreshResponse ? mock.refreshResponse : mock.tokenResponse
        return json({ ...response, id_token: await issueIdToken(mock.idTokenOverrides) })
      }
      return json({ error: 'not_found' }, 404)
    }) as typeof fetch
    return () => {
      globalThis.fetch = original
    }
  }

  return mock
}
