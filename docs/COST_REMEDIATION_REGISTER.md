# Cost-aware intelligence — deferred implementation and acceptance register

> Historical snapshot and acceptance criteria. For active scheduling after PR #286 merged, use [CURRENT_REMEDIATION_TODO.md](CURRENT_REMEDIATION_TODO.md). Original acceptance gates remain in force.


Date: 2026-12-15. AG-023 / AG-018, R1. User-directed decision: document and defer the cost workstream and proceed to other R1 TODOs. None of COST-01–07 is formally accepted. Do not equate implementation with actual savings.

| ID | Implemented / candidate evidence | Remaining code and acceptance work |
|---|---|---|
| COST-01 | External retrieval counters and successful-coalescing attribution (743976eb); Redis readiness distinction | Distributed aggregates by provider/model/tenant, failed attempts, token and actual invoice attribution, authorized privacy-safe metrics, baseline workload and measurement coverage. |
| COST-02 | Bounded local embedding cache, in-flight coalescing, vector validation (1e9100b2) | Tenant/privacy-aware cross-replica reuse, model/dimension versioning and failover verification, real load and price reconciliation. |
| COST-03 | Atomic source-checked shared answer admission, bounded cache and external retrieval, independent retention, global cadence, backlog age, optional database deadlines (5db6224a); prepared coalescing, retry, opt-in generation coordination, renewal and publication ordering through 5155c72d | Validate full candidate chain and migration/sequence grants; strict ownership fencing if required (Redis lease alone cannot fence PostgreSQL, ordering guard only while row exists); actual combined Redis/PostgreSQL multi-process, failover/cluster, retention throughput, latency, duplicate starts, provider costs and rollout. Keep opt-in disabled until accepted. |
| COST-04 | Existing advisory safety/retrieval gates, no accepted tiered policy | Design deterministic evidence/constraint tier, lightweight and advanced reasoning escalation; frozen representative workload and independent agronomic adjudication; no safety downgrade. |
| COST-05 | Existing external quota and admission controls | Versioned provider prices, token/tool budgets, qualified model routing, fallback and spend enforcement with unknown usage distinct from zero. |
| COST-06 | Existing bounded retrieval and coalescing mechanisms | Freshness/licensing-aware regional precomputation, batch embeddings and async jobs; cancellation, revocation, capacity and baseline tests. |
| COST-07 | No accepted unit economics measurement | Cost per question, verified recommendation and active farmer; cold/warm/concurrent workloads, infrastructure overhead, provider invoice reconciliation, quality/safety and uncertainty. |

Candidate chain: 36ef123c, 9f7f75ef, 50a5f188, 5155c72d. At capture, PR #286 head 5db6224a had passed quality, security and web guidance; CI/CD frontend pending. Previous 03ccdf3b all four workflows passed. Candidate CI is not inherited. No deployment or financial savings evidenced. Preserve remaining checklist items and resume under AG-023/018 before their acceptance. External provider invoices, field data, independent review and deployment access are separate blockers. Continue within R1 on AG-011/022; no R2 or stage promotion.
