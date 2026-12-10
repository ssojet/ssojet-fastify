import { TokenError } from '@ssojet/server-js'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { writeSessionCookie } from './cookies.js'

/**
 * Returns a valid access token for the current session, refreshing if needed.
 * On refresh, the rotated session is re-sealed and the session cookie is
 * rewritten on this response. Throws TokenError when there is no authenticated
 * session, or when the token expired and cannot be refreshed.
 */
export async function getAccessToken(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<string> {
  const session = request.ssojet?.session
  if (!session) {
    throw new TokenError('No authenticated session; call getAccessToken only behind requiresAuth')
  }
  const { client } = request.server.ssojet
  const result = await client.getAccessToken(session)
  if (result.changed) {
    writeSessionCookie(request, reply, await client.sealSession(result.session), {
      secure: client.config.appBaseUrl.startsWith('https:'),
      ttlSec: client.config.sessionTtlSec,
    })
    request.ssojet = { user: result.session.user, isAuthenticated: true, session: result.session }
  }
  return result.accessToken
}
