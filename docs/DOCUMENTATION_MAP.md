# Documentation map

Use the following sources according to their purpose. Design and historical plans are not evidence of shipped functionality.

| Purpose | Authoritative source |
| --- | --- |
| Product overview and setup | [README](../README.md) |
| Engineering contribution process | [CONTRIBUTING](../CONTRIBUTING.md) |
| Architecture and lifecycle | [Architecture pillars](../ARCHITECTURE_PILLARS.md), [software architecture lifecycle](SOFTWARE_ARCHITECTURE_LIFECYCLE.md) |
| Current remediation implementation queue | [CURRENT_REMEDIATION_TODO](CURRENT_REMEDIATION_TODO.md) |
| Original remediation acceptance criteria and historical checklist | [REMEDIATION_TODO](REMEDIATION_TODO.md) |
| Dated implementation evidence and validation | [REMEDIATION_PROGRESS](REMEDIATION_PROGRESS.md) |
| Safety and engineering protocols | [Anti-Flaws](../Anti-Flaws.md), [Anti-Flop](../anti_flop.md), [Anti-Hallucination](../anti_hallucination.md) |
| Additional integration backlog | [TODO_INTEGRATIONS](../TODO_INTEGRATIONS.md) |
| Deployment procedures | [Deployment automation](../deployment_automation.md) |
| Marketing claim evidence | [Video claim checklist](../VIDEO_AD_CLAIM_SUBSTANTIATION_CHECKLIST.md) |
| Coding-agent conventions | [CLAUDE](../CLAUDE.md), [KARPATHY_RULES](../KARPATHY_RULES.md) |

## Compatibility aliases

The root paths `anti_flaws.md`, `anti_hullicination.md`, and `software_architecture_lifecycle.md` are Git symlinks, not separately maintained documents. Keep them while existing tooling and links depend on them; edit the canonical target only.

## Historical and planning material

The root `backend_audit_report.md`, `implementation_plan.md`, `implementation_plan_realworld_seed_e2e.md`, `implementation_plan_signup_prices_admin.md`, and `walkthrough.md` are historical reports/plans, not the current release acceptance ledger. Their content may still be useful, but a status claim must be verified against code, exact-head CI and the remediation ledger.

## Maintainability remediation policy

- Reduce existing size/type exceptions through behavior-preserving refactoring; do not expand baselines to conceal debt.
- Prefer migration-backed integration fixtures and a migrated CI database. Isolated synthetic race fixtures remain useful, but their differences must be explicit.
- Log failure classes safely (no private data in SQL parameters or driver detail); distinguish expected denials from operational errors.
- Do not remove tenant isolation, consent, erasure, rollback or advisory safety guarantees for simplicity.
- Treat English fallback detection and native-language acceptance separately. Prioritize Luganda and other pilot languages; native speakers must review farmer-facing safety, instructions and operational terminology. Do not mark machine-generated translations as reviewed.
- Small reviewable changes and independent acceptance precede deployment; freeze feature expansion when regressions remain.
