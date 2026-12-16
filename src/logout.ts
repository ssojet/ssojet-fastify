/**
 * Logout request checks shared by the GET and POST `/auth/logout` routes.
 *
 * POST logout is protected against cross-site request forgery by origin
 * verification, the standard defence described in the OWASP CSRF Prevention
 * Cheat Sheet ("Verifying Origin With Standard Headers" and "Fetch Metadata"):
 *
 * 1. `Sec-Fetch-Site`, set by the browser and not settable by page script.
 *    `same-origin` (a form on this app) and `none` (typed or bookmarked by the
 *    user) are accepted. Any other value (`same-site`, `cross-site`) is refused.
 * 2. Otherwise `Origin`, which must equal the origin of the configured app base
 *    URL. `Origin: null` (sandboxed frames, some redirects) is refused.
 * 3. Only when both are absent (older browsers), `Referer` must be same-origin.
 * 4. Anything else is refused with 403 and the session is left untouched.
 *
 * A logout needs no token or JSON body, so a plain HTML form works.
 */

/** Largest body accepted on POST /auth/logout. Larger bodies get 413. */
export const MAX_LOGOUT_BODY_BYTES = 4096

type HeaderValue = string | string[] | undefined

function single(value: HeaderValue): string | undefined {
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined
  return value
}

function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

/**
 * True when the request comes from the app's own origin. `appOrigin` is the
 * origin of the configured `appBaseUrl`.
 */
export function isSameOriginRequest(
  headers: Record<string, HeaderValue>,
  appOrigin: string,
): boolean {
  const fetchSite = single(headers['sec-fetch-site'])
  if (fetchSite !== undefined) {
    return fetchSite === 'same-origin' || fetchSite === 'none'
  }
  const origin = single(headers.origin)
  if (origin !== undefined) {
    return origin !== 'null' && originOf(origin) === appOrigin
  }
  const referer = single(headers.referer)
  if (referer !== undefined) {
    return originOf(referer) === appOrigin
  }
  return false
}

let getWarningShown = false

/**
 * Warns once per process that `GET /auth/logout` is deprecated. Contains no
 * request or user data.
 */
export function warnGetLogoutOnce(): void {
  if (getWarningShown) return
  getWarningShown = true
  console.warn(
    '[@ssojet/fastify] GET /auth/logout is deprecated and will be disabled by default in the ' +
      'next major version. Log out with a POST form instead, then set ' +
      '`logout: { allowGet: false }`. To hide this message set `logout: { warnOnGet: false }`.',
  )
}

/** Test hook: forget that the warning was shown. Not exported from the package. */
export function resetGetLogoutWarning(): void {
  getWarningShown = false
}

/**
 * The single `returnTo` value in a urlencoded form body, or undefined when it
 * is absent or repeated (a repeated value is ignored, as on the query string).
 */
export function returnToFromForm(body: string): string | undefined {
  const values = new URLSearchParams(body).getAll('returnTo')
  return values.length === 1 ? values[0] : undefined
}

/** True when the content type is `application/x-www-form-urlencoded`. */
export function isFormContentType(contentType: string | undefined): boolean {
  if (!contentType) return false
  return contentType.split(';')[0]?.trim().toLowerCase() === 'application/x-www-form-urlencoded'
}
