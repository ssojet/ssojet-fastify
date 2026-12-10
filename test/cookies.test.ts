import { MAX_COOKIE_BYTES } from '@ssojet/server-js'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { describe, expect, it } from 'vitest'
import {
  clearSessionCookie,
  clearTransactionCookie,
  readSessionCookie,
  readTransactionCookie,
  writeSessionCookie,
  writeTransactionCookie,
} from '../src/cookies.js'

function req(cookie?: string): FastifyRequest {
  return { headers: cookie === undefined ? {} : { cookie } } as unknown as FastifyRequest
}

function reply(): { reply: FastifyReply; lines: string[] } {
  const lines: string[] = []
  const r = {
    header(name: string, value: string) {
      expect(name).toBe('set-cookie')
      lines.push(value)
      return r
    },
  }
  return { reply: r as unknown as FastifyReply, lines }
}

const names = (lines: string[]) => lines.map((l) => l.split('=')[0])
const opts = { secure: true, ttlSec: 100 }
const BIG = 'a'.repeat(MAX_COOKIE_BYTES * 2 + 10) // three chunks

describe('readSessionCookie', () => {
  it('returns undefined with no Cookie header', () => {
    expect(readSessionCookie(req())).toBeUndefined()
  })
  it('reads a single cookie', () => {
    expect(readSessionCookie(req('__ssojet_session=abc; other=1'))).toBe('abc')
  })
  it('joins chunks in order', () => {
    expect(
      readSessionCookie(req('__ssojet_session.1=B; __ssojet_session.0=A; __ssojet_session.2=C')),
    ).toBe('ABC')
  })
  it('stops at the first missing chunk', () => {
    expect(readSessionCookie(req('__ssojet_session.0=A; __ssojet_session.2=C'))).toBe('A')
  })
  it('ignores an empty value', () => {
    expect(readSessionCookie(req('__ssojet_session='))).toBeUndefined()
  })
})

describe('readTransactionCookie', () => {
  it('reads and ignores empty', () => {
    expect(readTransactionCookie(req('__ssojet_tx=v'))).toBe('v')
    expect(readTransactionCookie(req('__ssojet_tx='))).toBeUndefined()
    expect(readTransactionCookie(req())).toBeUndefined()
  })
})

describe('writeSessionCookie', () => {
  it('writes one cookie for a small value', () => {
    const { reply: r, lines } = reply()
    writeSessionCookie(req(), r, 'small', opts)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(
      /^__ssojet_session=small; Max-Age=100; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    )
  })

  it('clears stale chunk cookies when a small value replaces a chunked one', () => {
    const { reply: r, lines } = reply()
    writeSessionCookie(req('__ssojet_session.0=a; __ssojet_session.1=b'), r, 'small', opts)
    expect(names(lines)).toEqual(['__ssojet_session', '__ssojet_session.0', '__ssojet_session.1'])
    expect(lines[1]).toMatch(/Max-Age=0/)
  })

  it('writes chunk cookies for a big value', () => {
    const { reply: r, lines } = reply()
    writeSessionCookie(req(), r, BIG, opts)
    expect(names(lines)).toEqual(['__ssojet_session.0', '__ssojet_session.1', '__ssojet_session.2'])
    expect(lines.every((l) => /Max-Age=100/.test(l))).toBe(true)
  })

  it('clears the single cookie and surplus chunks when a big value replaces them', () => {
    const { reply: r, lines } = reply()
    const cookie =
      '__ssojet_session=x; __ssojet_session.0=a; __ssojet_session.1=b; __ssojet_session.2=c; __ssojet_session.3=d; __ssojet_session.4=e'
    writeSessionCookie(req(cookie), r, BIG, opts)
    const cleared = lines.filter((l) => /Max-Age=0/.test(l))
    expect(names(cleared)).toEqual(['__ssojet_session', '__ssojet_session.3', '__ssojet_session.4'])
  })

  it('omits Secure when not secure', () => {
    const { reply: r, lines } = reply()
    writeSessionCookie(req(), r, 'small', { secure: false, ttlSec: 5 })
    expect(lines[0]).not.toMatch(/Secure/)
  })
})

describe('clear helpers', () => {
  it('clearSessionCookie clears only cookies that exist, plus the base name', () => {
    const { reply: r, lines } = reply()
    clearSessionCookie(req('__ssojet_session.0=a; foo=bar; __ssojet_session.notanumber=z'), r, true)
    expect(names(lines)).toEqual(['__ssojet_session', '__ssojet_session.0'])
  })

  it('clearTransactionCookie and writeTransactionCookie', () => {
    const w = reply()
    writeTransactionCookie(w.reply, 'v', { secure: true })
    expect(w.lines[0]).toMatch(
      /^__ssojet_tx=v; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    )
    const c = reply()
    clearTransactionCookie(c.reply, false)
    expect(c.lines[0]).toMatch(
      /^__ssojet_tx=; Max-Age=0; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax$/,
    )
  })
})
