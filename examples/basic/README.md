# Basic example

A small Fastify app using `@ssojet/fastify`: login, logout, a protected route, a claim guard and an
access-token call.

```bash
cd examples/basic
cp .env.example .env      # fill in your SSOJet domain, client ID and secret
# generate the session key:  openssl rand -base64 32
pnpm install
pnpm start                # http://localhost:3000
```

Add `http://localhost:3000/auth/callback` as an allowed callback URL in the SSOJet dashboard first.
Never commit `.env`.
