# Decision case: design for review

Proposed 6 December 2026, revised the same day after two rounds of independent review (6/10 with
two blockers, then 8.5/10; every finding is addressed below). **Not built.** It adds database tables, which cannot be cleanly
undone once real data is in them, so it waits for a second review and the owner's approval. No
code or migration is written before both.

## The problem it solves

One farm problem's story is spread over tables that do not point at each other:

| What happened | Where it is stored today |
| --- | --- |
| A photo check and its diagnosis | `reports` (type `disease_diagnosis`), linked from `diagnosis_events.report_id` |
| AI advice that was flagged, and the officer's decision on it | `recommendation_reviews` |
| A visit, with its location check (`visits.location_check`) | `visits` |
| What happened after the advice | `recommendation_outcomes` |
| Whether the farmer followed the advice (pilots only) | `advice_followups` (yes, partly or no) |

Nothing says "these records are one problem, and this is how it ended". So the app cannot
report how many problems its advice resolved, and a reviewer cannot see a problem from first
photo to outcome.

## What a decision case is

One problem, for one farmer and one crop: "late blight on Mary's potatoes, March 2027". An
officer opens it from a farmer's record or a photo check. It closes when an outcome is recorded,
or it is abandoned with a reason. A farmer with two problems has two cases.

## Data: two new tables, nothing existing changed

The new tables point at existing records. No existing table gains a column.

**`decision_cases`**

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid, primary key | |
| `tenant_id` | uuid, null | Foreign key to `tenants`, on delete set null, indexed; copied from the farmer |
| `farmer_id` | uuid, not null | Foreign key to `farmers`, on delete cascade, on update no action |
| `field_id` | uuid, null | Foreign key to `fields`, on delete set null |
| `district` | varchar(100), null | Copied from the farmer when the case opens, as `diagnosis_events.district` is, so figures do not move when a farmer moves |
| `crop` | varchar(100) | As `recommendation_outcomes.crop` |
| `problem` | varchar(500) | The farmer's words or the officer's summary |
| `status` | varchar(20) | `open`, `advised`, `acted`, `closed`, `abandoned` (check constraint) |
| `outcome_grade` | smallint, null | 1 worse, 2 no change, 3 improved, 4 resolved (check 1–4); wording to be agreed with an agronomist |
| `outcome_visit_id` | uuid, null | The verifying visit (no foreign key; the visit may later be deleted) |
| `abandoned_reason` | varchar(300), null | |
| `opened_by` | uuid, null | Foreign key to `users`, on delete set null |
| `opened_at`, `closed_at` | timestamp(6) | |

Check constraints: `closed_at` is set exactly when status is `closed` or `abandoned`; a `closed`
case has an `outcome_grade`; an `abandoned` case has an `abandoned_reason`.
Indexes: `(farmer_id, status)`, `(tenant_id, opened_at)`, `(district, opened_at)`.

The status and outcome columns are written only in the same transaction as the event that
changes them, and a consistency check compares them with the case's events (below).

**`decision_events`**: append-only, one row per thing that happened in the case

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid, primary key | |
| `case_id` | uuid, not null | Foreign key to `decision_cases`, on delete cascade, on update no action |
| `seq` | int, not null | Position in the case; unique with `case_id`; check `seq >= 1` |
| `kind` | varchar(30) | `opened`, `observation`, `diagnosis`, `advice`, `review`, `visit`, `follow_up`, `outcome`, `note`, `closed`, `abandoned` (check) |
| `ref_table`, `ref_id` | varchar(60), uuid | Both null or both set; `ref_table` limited by check to `diagnosis_events`, `recommendation_reviews`, `visits`, `recommendation_outcomes`, `advice_followups` |
| `detail` | jsonb, null | Facts copied at the time, such as the verifying visit's distance from the farm, so the event stays meaningful if the referenced record is later deleted |
| `actor_key`, `actor_role` | uuid, varchar(50) | Who did it, kept even if the account is later deleted (as `audit_logs.actor_key`) |
| `summary` | varchar(500) | One line on the case timeline |
| `created_at` | timestamp(6) | |
| `prev_hash`, `entry_hash` | char(64) | Per-case hash chain; check `(seq = 1) = (prev_hash IS NULL)` |

Unique `(case_id, ref_table, ref_id)`, so a record is added to a case once; index
`(ref_table, ref_id)`.

Photo checks are referenced through their `diagnosis_events` row: `reports` has no farmer
column to check against, and the diagnosis event carries `report_id`.

### Appending an event

One transaction, at read committed (the app's `withTransaction` default). Appends do not run at
repeatable read: there, a writer waiting on the row lock keeps its old snapshot and fails on wake.

1. `SELECT … FROM decision_cases WHERE id = $1 FOR UPDATE`. This makes two events added at
   once queue up rather than collide, and serialises status changes. It is a row lock, so it
   never contends with the audit log's global lock (`AUDIT_CHAIN_LOCK`).
2. Refuse the event if the case is closed or abandoned, if the farmer is inactive (erased), or if
   the referenced record belongs to a different farmer than the case (`ref.farmer_id =
   case.farmer_id`). That stops one region's record appearing on another region's timeline. A
   photo check with no farmer on it (`diagnosis_events.farmer_id` can be empty) cannot be added;
   the officer links the photo to the farmer first.
3. Insert the event **with its hash computed in the same statement**: a CTE fixes `seq` (the
   last `seq` plus one), `prev_hash` and `created_at = now()::timestamp(6)`, and the `INSERT …
   SELECT` hashes exactly those values. The hash is SHA-256 over `jsonb_build_array(case_id,
   seq, prev_hash, kind, ref_table, ref_id, detail, actor_key, actor_role, summary,
   created_at)`, the same expression style as `services/audit/auditChain.ts`. (The audit log
   inserts and then sets the hash with an `UPDATE`; that cannot work here, because updates are
   refused.)
4. Update the case's status and outcome columns if the event changes them.
5. Write one audit log entry with the case id, `seq` and `entry_hash` only, no request body, on
   the same database connection, so the anchor commits or rolls back with the event.
   `appendChainedAuditEntry` (`services/audit/auditChain.ts`) opens its own transaction today, so
   it gains an optional client argument for this. The anchor ties each case's chain to the global
   chain, so deleting a whole case leaves a trace, and it keeps the farmer's words out of
   `audit_logs`, which erasure cannot reach. (The global audit middleware records only
   administrator and manager writes, and stores the request body, so it is not used for these
   routes.)

### Append-only, enforced by the database

A `BEFORE UPDATE OR DELETE` row trigger on `decision_events`:

- refuses every `UPDATE`, with its own SQLSTATE so the error is recognisable;
- refuses a `DELETE` unless the parent case no longer exists, and then `RETURN OLD`. Returning
  `NULL` would silently skip the cascade and leave orphan events, which Postgres does not
  re-check.

A statement-level `BEFORE TRUNCATE` trigger refuses truncation, because row triggers do not fire
on it. The repository never truncates this table.

Why the cascade passes: deleting a case fires the foreign key's cascade as an after-row action,
which deletes the case's events in a later command of the same transaction, after the case row
is gone. The trigger's check then finds no parent and allows it. The reviewer puts this at about
90% certain, so it is proven by the integration test below before merge, not assumed.

## Erasure, export and access

- **Erasure.** The data-rights erasure (`routes/dataRights.ts`) anonymises the farmer row
  rather than deleting it, in separate statements today. It is wrapped in one `withTransaction`
  that also runs `DELETE FROM decision_cases WHERE farmer_id = $1`; the cascade removes the
  events, and the farmer's words go with them. Stored uploads are purged after the commit. Erased
  cases drop out of past figures, which the metric page says.
- The bulk farmer delete (`bulkOperationsService`) and the fixture reset (`seed/realWorldReset`)
  delete farmer rows, which cascade the same way.
- **Every path that deletes cases records which ones** (an audit entry listing the case ids,
  with no content), so the nightly check below can tell a deletion from tampering.
- Erasure and export include cases whether or not `DECISION_CASES_ENABLED` is on.
- **Export.** Cases and events are added to the farmer export (`routes/dataRights.ts`) and to the
  officer account export (`routes/account.ts`, `EXPORT_TABLES`).
- **Access.** `canSeeFarmer` decides: officers see their farmers' cases, managers their region,
  administrators all. `canSeeFarmer` also lets a farmer see their own record, so the case routes
  refuse the farmer role explicitly in steps 1 and 2. On every read, each referenced record is
  checked again; one that is gone or no longer visible shows as "record no longer available".

## How it is used, in three steps

1. **Officers only; nothing changes for farmers.** An officer opens a case and adds diagnoses,
   advice reviews, visits and outcomes for that farmer. Recording an outcome closes it.
2. **Measure.** Reports shows, per district and month of opening:
   - **verified closure rate**: cases opened that month that were closed within N days with an
     outcome verified by an on-farm visit, divided by cases opened that month. N is proposed at 60
     days, to be agreed with an agronomist, and a month is published only once N days have passed.
     Counting by month of opening keeps the rate between 0 and 1. "Verified" is read from the
     outcome event's `detail`, captured at closure (the visit's id, its `location_check` of
     `on_farm`, its distance and time, after the case opened), never by joining `visits` later:
     a visit's location check is recomputed when it is saved again, and visits can be deleted;
   - beside it, the **verified resolution rate** (the same, counting only grades 3 and 4) and the
     abandoned share;
   - **advice followed**: farmers' yes, partly or no answers from `advice_followups`. These say
     whether advice was followed, not whether it worked, so they never verify an outcome.
   The figures exclude demo records and the fixture tenant, and are scoped with the existing farmer
   scope SQL. A photo check with a likely disease then offers to open a case.
3. **Decide better (separate review).** Pre-delivery decisions such as "ask for one more photo"
   or "pass to an expert" become event kinds. Each changes what farmers receive, so each gets its
   own review and approval.

A nightly consistency check compares each case's status and outcome columns with its events and
verifies every case's hash chain against its audit anchors. A case whose anchors exist but whose
rows are gone counts as tampering only when no deletion record names it. The newest event of a
case may lack an anchor only if it was written in the last few minutes. Any mismatch is reported
on System health.

## Migration and rollback

- One forward migration, named after the latest (`20261208100000`): two tables, foreign keys,
  indexes, check constraints and the triggers, in raw SQL as
  `20261121090000_rag_retrieval_indexes` already does for its trigger. There is no backfill and no
  change to an existing table. The Prisma relations use `onDelete: Cascade, onUpdate: NoAction`;
  an update cascade would hit the trigger.
- Off by default behind `DECISION_CASES_ENABLED`, which hides the routes and screens.
- To undo it: switch it off. If the tables must go, a new forward migration drops them, and only
  case data is lost. Do not mark migrations rolled back or applied by hand (see
  `docs/DEPLOY_CHECKLIST.md`).

## How it is proven

CI builds its test database with `prisma db push`, which creates neither the triggers nor the
check constraints. So:

- **Enforcement tests run on a migrated database** in the `e2e-real-backend.yml` job (where
  `realWorldReset.integration.test.ts` runs), with the database variable set there, so they
  cannot skip silently. They apply the migration SQL as `ragDerivedIntegrity.integration.test.ts`
  does. The trigger tests run under both read committed and repeatable read; the concurrency test
  runs at read committed, where appends run:
  - a direct `UPDATE` or `DELETE` of an event fails with the trigger's SQLSTATE, and `TRUNCATE`
    fails;
  - deleting a farmer by raw SQL and through the bulk delete leaves no events;
  - the data-rights erasure leaves no case and no event, and the farmer's words appear nowhere;
  - the fixture reset succeeds when fixture farmers have cases;
  - two events appended at once both land, with `seq` 1 and 2 and a valid chain;
  - an event referencing another farmer's record is refused.
- Unit tests for the routes, the state changes and the hash expression; `npm run check:sql` for
  every new statement.
- A real-backend browser test (`tests-e2e/decision-case.spec.ts`), run with
  `DECISION_CASES_ENABLED` on: an officer opens a case, adds a photo check and an on-farm visit,
  records an outcome and sees it closed; an officer from another region cannot see it. The new
  routes are added to the route list the cross-region tests sweep, so those tests cover them.
- A feature-map entry, marked working only when that browser test passes.

## Open questions for the owner

1. The outcome grades and N (days to resolution) need an agronomist's agreement.
2. Should chat messages be events in their own right? Proposed: no, only through the review or
   report they produced, to keep cases short.
3. Should cases be scoped to a pilot when the farmer is in one? Proposed: not in step 1.
