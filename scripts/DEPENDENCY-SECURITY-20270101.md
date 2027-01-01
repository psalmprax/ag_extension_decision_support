# Dependency security remediation (2027-01-01)

Scope: root workspace, standalone backend and browser-extension lockfiles; no application semantics, security gate threshold, or advisory exceptions were weakened.

Official npm metadata and exact regenerated lockfiles select Axios 1.23.0, ws 8.23.4, tar 8.2.4, js-yaml 3.15.3 and 4.3.3, domutils 4.1.2, htmlparser2 11.0.0, jsdom 30.1.3 and parse5 8.1.1. GSD tooling 1.24.3 no longer requires extract-zip; the obsolete, expired extract-zip exemption is removed rather than renewed. Because neither the domutils 3.x nor parse5 7.x lines supply a fix, the linkedom-specific parser override and jsdom parent upgrade are tested against actual DOM operations; the older YAML 3.x API is retained for its consumer. ws overrides are scoped to the 8.x API. The jsdom release requires Node >=22.22.2 within Node 22.x (or >=24.15.0 within Node 24.x); CI already selects the current Node 22 line.

Fresh npm audit snapshots after regeneration (no forced upgrades, no filtering):

| Scope | Critical | High | Moderate | Low |
|---|---:|---:|---:|---:|
| Root before | 0 | 34 | 158 | 1 |
| Root after | 0 | 0 | 22 | 1 |
| Root production only | 0 | 0 | 8 | 0 |
| Standalone backend | 0 | 0 | 13 | 0 |
| Standalone browser extension | 0 | 0 | 4 | 0 |
| Standalone shared | 0 | 0 | 0 | 0 |

Reproduce the smoke with `npm ci` and `node scripts/dependency-security-smoke.cjs`. A clean local `npm ci --ignore-scripts` succeeded with Node 24.24.0; the smoke, frontend targeted regression (8 suites, 65 tests), backend targeted regression (6 suites, 43 tests), frontend and extension typechecks, frontend and backend lint and browser extension security checks passed. Prisma generation and the backend shared-API sync are needed before standalone backend typecheck. CI under Node 22 and container vulnerability assessment are separate verification steps; this audit snapshot is not a permanent guarantee against future advisories and remaining moderate/low advisories are not considered resolved.
