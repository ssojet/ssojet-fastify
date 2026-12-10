# Contributing

Thanks for helping. Open an issue first for anything larger than a small fix.

## Setup

Requires Node.js 20.19+ (the package runs on 20.0+, the test tooling needs 20.19+) and pnpm 10.24.0 (`corepack enable` picks it from `package.json`).

```bash
pnpm install --frozen-lockfile
```

## Before you open a pull request

```bash
pnpm check          # biome lint + format check
pnpm typecheck
pnpm test:coverage  # coverage thresholds are enforced
pnpm build
pnpm check:cjs && pnpm check:esm
pnpm check:package  # publint + are-the-types-wrong
```

Use `pnpm format` to fix formatting. Add tests for every behaviour change. The mock identity
provider is in `test/mock-idp.ts`.

## Commits and pull requests

- Pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/):
  `feat: ...`, `fix: ...`, `docs: ...`, `chore: ...`, `ci: ...`, `test: ...`.
- `feat` releases a minor, `fix` a patch. `docs`, `chore`, `ci` and `test` do not release.
- Releases are cut by release-please. Never publish from a laptop.

## Scope

Login logic belongs in `@ssojet/server-js`, not here. Do not add a dependency on any SSOJet
management SDK.
