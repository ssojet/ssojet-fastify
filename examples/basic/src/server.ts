import { claimIncludes, getAccessToken, requiresAuth, ssojet } from '@ssojet/fastify'
import Fastify from 'fastify'

const app = Fastify({ logger: true })

// Reads SSOJET_DOMAIN, SSOJET_CLIENT_ID, SSOJET_CLIENT_SECRET,
// SSOJET_SESSION_ENCRYPTION_KEY and APP_BASE_URL from the environment.
// handlePost serves the POST /auth/logout used by the form below.
await app.register(ssojet, { logout: { handlePost: true } })

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

app.get('/', async (request, reply) => {
  const { user, isAuthenticated } = request.ssojet
  const body = isAuthenticated
    ? `<p>Hello ${escapeHtml(String(user?.name ?? user?.email ?? user?.sub))}</p>
       <p><a href="/profile">Profile (JSON)</a> | <a href="/token-info">Token info</a> | <a href="/auth/session">/auth/session</a></p>
       <form method="post" action="/auth/logout"><button>Log out</button></form>`
    : '<p><a href="/auth/login">Log in with SSO</a></p>'
  return reply.type('text/html').send(`<!doctype html><title>SSOJet Fastify</title>${body}`)
})

// Browsers are sent to /auth/login and back; API clients get a 401.
app.get('/profile', { preHandler: requiresAuth() }, async (request) => request.ssojet.user)

// Example of a claim guard. Adjust the claim to what your IdP sends.
app.get(
  '/admin',
  { preHandler: [requiresAuth(), claimIncludes('groups', 'admins')] },
  async () => ({ ok: true }),
)

// Never send the token to the browser: use it server side to call an API.
app.get('/token-info', { preHandler: requiresAuth() }, async (request, reply) => {
  const token = await getAccessToken(request, reply)
  return { hasAccessToken: token.length > 0 }
})

const port = Number(process.env.PORT ?? 3000)
await app.listen({ port, host: '127.0.0.1' })
