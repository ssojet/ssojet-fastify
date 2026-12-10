import { chunkValue, joinChunks } from '@ssojet/server-js'
import { parse, serialize } from 'cookie'
import type { FastifyReply, FastifyRequest } from 'fastify'

export const SESSION_COOKIE = '__ssojet_session'
export const TX_COOKIE = '__ssojet_tx'
const TX_MAX_AGE_SEC = 600
const CHUNK_RE = /^__ssojet_session\.(\d+)$/

function parseCookies(request: FastifyRequest): Record<string, string | undefined> {
  const header = request.headers.cookie
  return header ? parse(header) : {}
}

function append(reply: FastifyReply, cookie: string): void {
  // Fastify accumulates repeated set-cookie headers into an array.
  reply.header('set-cookie', cookie)
}

function set(
  reply: FastifyReply,
  name: string,
  value: string,
  opts: { secure: boolean; maxAge: number },
): void {
  append(
    reply,
    serialize(name, value, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: opts.secure,
      maxAge: opts.maxAge,
    }),
  )
}

function remove(reply: FastifyReply, name: string, secure: boolean): void {
  append(
    reply,
    serialize(name, '', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure,
      maxAge: 0,
      expires: new Date(0),
    }),
  )
}

/** Indices of chunk cookies the browser actually sent. We only clear cookies that are present. */
function presentChunkIndices(cookies: Record<string, string | undefined>): number[] {
  const out: number[] = []
  for (const name of Object.keys(cookies)) {
    const m = CHUNK_RE.exec(name)
    if (m?.[1] !== undefined) out.push(Number(m[1]))
  }
  return out
}

export function readSessionCookie(request: FastifyRequest): string | undefined {
  const all = parseCookies(request)
  const solo = all[SESSION_COOKIE]
  if (solo !== undefined && solo !== '') return solo
  const chunks: string[] = []
  for (let i = 0; ; i++) {
    const part = all[`${SESSION_COOKIE}.${i}`]
    if (part === undefined) break
    chunks.push(part)
  }
  return chunks.length > 0 ? joinChunks(chunks) : undefined
}

export function writeSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  sealed: string,
  opts: { secure: boolean; ttlSec: number },
): void {
  const all = parseCookies(request)
  const present = presentChunkIndices(all)
  const chunks = chunkValue(sealed)
  const cookieOpts = { secure: opts.secure, maxAge: opts.ttlSec }

  const [first] = chunks
  if (chunks.length === 1 && first !== undefined) {
    set(reply, SESSION_COOKIE, first, cookieOpts)
    for (const i of present) remove(reply, `${SESSION_COOKIE}.${i}`, opts.secure)
    return
  }

  if (all[SESSION_COOKIE] !== undefined) remove(reply, SESSION_COOKIE, opts.secure)
  chunks.forEach((chunk, i) => {
    set(reply, `${SESSION_COOKIE}.${i}`, chunk, cookieOpts)
  })
  for (const i of present) {
    if (i >= chunks.length) remove(reply, `${SESSION_COOKIE}.${i}`, opts.secure)
  }
}

export function clearSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  secure: boolean,
): void {
  remove(reply, SESSION_COOKIE, secure)
  for (const i of presentChunkIndices(parseCookies(request))) {
    remove(reply, `${SESSION_COOKIE}.${i}`, secure)
  }
}

export function readTransactionCookie(request: FastifyRequest): string | undefined {
  const v = parseCookies(request)[TX_COOKIE]
  return v === '' ? undefined : v
}

export function writeTransactionCookie(
  reply: FastifyReply,
  sealed: string,
  opts: { secure: boolean },
): void {
  set(reply, TX_COOKIE, sealed, { secure: opts.secure, maxAge: TX_MAX_AGE_SEC })
}

export function clearTransactionCookie(reply: FastifyReply, secure: boolean): void {
  remove(reply, TX_COOKIE, secure)
}
