import { ConfigError } from '@ssojet/server-js'
import { describe, expect, it } from 'vitest'
import { resolveConfigInput } from '../src/config.js'

const ENV = {
  SSOJET_DOMAIN: 'env.auth.ssojet.com',
  SSOJET_CLIENT_ID: 'env-id',
  SSOJET_CLIENT_SECRET: 'env-secret',
  APP_BASE_URL: 'https://env.example.com',
  SSOJET_SESSION_ENCRYPTION_KEY: `${'k'.repeat(10)}abcdefghijklmnopqrstuvwxyz`,
}

describe('resolveConfigInput', () => {
  it('reads everything from the environment', () => {
    expect(resolveConfigInput({}, ENV)).toEqual({
      domain: 'env.auth.ssojet.com',
      clientId: 'env-id',
      clientSecret: 'env-secret',
      appBaseUrl: 'https://env.example.com',
      sessionSecrets: [ENV.SSOJET_SESSION_ENCRYPTION_KEY],
    })
  })

  it('lets options win over the environment', () => {
    const out = resolveConfigInput(
      { domain: 'opt.auth.ssojet.com', clientId: 'opt-id', sessionSecrets: ['a', 'b'] },
      ENV,
    )
    expect(out.domain).toBe('opt.auth.ssojet.com')
    expect(out.clientId).toBe('opt-id')
    expect(out.clientSecret).toBe('env-secret')
    expect(out.sessionSecrets).toEqual(['a', 'b'])
  })

  it('passes optional settings through, including falsy numbers', () => {
    const out = resolveConfigInput(
      {
        scope: 'openid',
        authorizationParams: { prompt: 'login' },
        clockToleranceSec: 0,
        sessionTtlSec: 120,
      },
      ENV,
    )
    expect(out).toMatchObject({
      scope: 'openid',
      authorizationParams: { prompt: 'login' },
      clockToleranceSec: 0,
      sessionTtlSec: 120,
    })
  })

  it('omits optional settings that were not given', () => {
    const out = resolveConfigInput({}, ENV)
    for (const k of ['scope', 'authorizationParams', 'clockToleranceSec', 'sessionTtlSec']) {
      expect(out).not.toHaveProperty(k)
    }
  })

  it('names every missing environment variable', () => {
    const run = () => resolveConfigInput({}, {})
    expect(run).toThrow(ConfigError)
    for (const name of [
      'SSOJET_DOMAIN',
      'SSOJET_CLIENT_ID',
      'SSOJET_CLIENT_SECRET',
      'APP_BASE_URL',
      'SSOJET_SESSION_ENCRYPTION_KEY',
    ]) {
      expect(run).toThrow(name)
    }
  })

  it('treats an empty sessionSecrets array as missing', () => {
    expect(() =>
      resolveConfigInput(
        { sessionSecrets: [] },
        { ...ENV, SSOJET_SESSION_ENCRYPTION_KEY: undefined },
      ),
    ).toThrow('SSOJET_SESSION_ENCRYPTION_KEY')
  })
})
