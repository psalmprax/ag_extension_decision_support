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

## Data: three new tables; existing farmer and field records are referenced, not duplicated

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
column to check against, and the diagnosis event carries `report_id`. If a saved photo check has
no diagnosis event (its insert failed when the check was saved), adding it to a case first creates
the missing event from the stored report, in the same transaction. `diagnosis_events.report_id` is
not unique, so the add takes a row lock on the report (`SELECT … FROM reports WHERE id = $1 FOR
UPDATE`) and creates the event only if none links to that report yet; a second attempt then finds
the first one's event.

### Appending an event

One transaction, at read committed (the app's `withTransaction` default). Appends do not run at
repeatable read: there, a writer waiting on the row lock keeps its old snapshot and fails on wake.

1. `SELECT … FROM decision_cases WHERE id = $1 FOR UPDATE`. This makes two events added at
   once to the same case queue up rather than collide, and serialises status changes. Appends to
   different cases do not wait on each other's row locks; they do queue briefly at step 5, where
   each takes the audit log's global lock (`AUDIT_CHAIN_LOCK`) to write its anchor, until the
   transaction ahead of it commits.
2. Refuse the event if the case is closed or abandoned, if the farmer is inactive (erased), or if
   the referenced record belongs to a different farmer than the case (`ref.farmer_id =
   case.farmer_id`). That stops one region's record appearing on another region's timeline. A
   photo check with no farmer on it (`diagnosis_events.farmer_id` can be empty) cannot be added
   until it is linked to a farmer. Linking is its own action: it is allowed only while
   `farmer_id` is empty, only to the account that made the check or to an officer or manager who
   may see that farmer (`canSeeFarmer`), and only to a farmer that account may see. It sets
   `farmer_id` and writes an audit entry; officers cannot change it afterwards. A link to the
   wrong farmer is corrected by an administrator: the correction names the old and new farmer and
   a reason, writes an audit entry, and, if the photo check is already in the old farmer's case,
   appends a `note` event there saying it was linked in error (events are never removed). The
   check can then be added to the right farmer's case.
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
- **Account deletion.** A farmer deleting their own account (`routes/account.ts`) anonymises the
  farmer rows that account owns and sets them inactive, in one transaction. That transaction also
  deletes those farmers' cases, by the protocol below, so their words do not outlive the account.
- The bulk farmer delete (`bulkOperationsService`) and the fixture reset (`seed/realWorldReset`)
  delete farmer rows, which cascade the same way.
- **Every deletion of a case is recorded by the database itself.** An `AFTER DELETE` row trigger
  on `decision_cases` inserts into `decision_case_deletions` the case id, the time, the
  transaction (`txid_current()`), the database role (`session_user`) and the reason the deleting
  code gave (`current_setting('app.case_deletion_reason', true)`), with no case content, in the
  same transaction as the delete. It fires for application deletes, raw SQL and the cascade from
  a deleted farmer alike. `decision_case_deletions` is append-only, by the same triggers as
  `decision_events` (no `UPDATE`, no `DELETE`, no `TRUNCATE`).
- **An intended deletion also leaves a chained audit entry.** The reason alone proves nothing:
  any connection that can delete can set it first. Each path that deletes cases on purpose
  (erasure, account deletion, the bulk farmer delete, the fixture reset) does these steps in one
  transaction, on one connection, in this order:
  1. lock the farmer rows: `SELECT … FROM farmers WHERE id = ANY($1) ORDER BY id FOR UPDATE`
     (in id order, so two bulk deletes cannot deadlock). Account deletion knows its farmers by
     owner, so it locks `WHERE user_id = $1 ORDER BY id FOR UPDATE`, before the anonymising
     `UPDATE` in the same transaction;
  2. list their cases, in a separate statement after the lock, so it sees every case committed
     before the lock was granted;
  3. set the reason: `SELECT set_config('app.case_deletion_reason', '<path>', true)`;
  4. delete the cases (directly, or by the farmer rows' cascade);
  5. last, append one entry to the hash-chained audit log naming the path, the deleted case ids
     and the transaction id (no content).

  Every writer then takes locks in the same order, farmer row, then case row, then the audit
  log's `AUDIT_CHAIN_LOCK`, as an append does (steps 1 and 5 of appending an event). Writing the
  audit entry before the delete would hold the chain lock while waiting on a case row that an
  append holds while waiting on the chain lock, and Postgres would abort one of them. These paths
  still retry the whole transaction on a deadlock (`40P01`) in case another path ever takes the
  locks in a different order.

  Opening a case takes `SELECT … FROM farmers WHERE id = $1 FOR SHARE` and refuses the opening
  when that returns no row (the farmer was deleted) or an inactive farmer, as an ordinary refusal
  rather than a server error. So no case can be opened between the listing and the delete, and an
  opening that waited for an erasure then finds the farmer inactive. The nightly check counts a
  deletion as authorised only when its `decision_case_deletions` row has a reason and an audit
  entry from the same transaction names that case. Any other deletion is reported. Someone who
  can disable triggers and rewrite the audit chain can still hide a deletion; the chain's own
  verification is what catches that.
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
     outcome event's `detail`, captured at closure (the visit's id, its farmer, its
     `location_check` of `on_farm`, its distance and time), never by joining `visits` later: a
     visit's location check is recomputed when it is saved again, and visits can be deleted.
     When the outcome event is written, the visit must belong to the case's farmer
     (`visits.farmer_id = decision_cases.farmer_id`), be on-farm and come after the case opened;
     otherwise the outcome is recorded as unverified. That check is in addition to the
     `ref.farmer_id` check on the `recommendation_outcomes` row the event references;
   - beside it, the **verified resolution rate** (the same, counting only grade 4, resolved), the
     **verified improvement rate** (grades 3 and 4) and the abandoned share;
   - **advice followed**: farmers' yes, partly or no answers from `advice_followups`. These say
     whether advice was followed, not whether it worked, so they never verify an outcome.
   The figures exclude demo records and the fixture tenant, and are scoped with the existing farmer
   scope SQL. A photo check with a likely disease then offers to open a case.
3. **Decide better (separate review).** Pre-delivery decisions such as "ask for one more photo"
   or "pass to an expert" become event kinds. Each changes what farmers receive, so each gets its
   own review and approval.

A nightly consistency check compares each case's status and outcome columns with its events and
verifies every case's hash chain against its audit anchors. A case whose anchors exist but whose
rows are gone counts as an authorised deletion only when `decision_case_deletions` has a row for
it with a reason and the audit log has an entry from the same transaction naming it; otherwise it
is reported as tampering. The newest event of a
case may lack an anchor only if it was written in the last few minutes. Any mismatch is reported
on System health.

## Migration and rollback

- One forward migration, named after the latest (`20261208100000`): three tables (the two above
  and `decision_case_deletions`), foreign keys, indexes, check constraints and the triggers, in raw SQL as
  `20261121090000_rag_retrieval_indexes` already does for its trigger. There is no backfill and no
  change to an existing table. The Prisma relations use `onDelete: Cascade, onUpdate: NoAction`;
  an update cascade would hit the trigger.
- The API routes are mounted with the backend. Apply the migration before exposing the routes in a deployment; a separate screen/feature toggle is not part of this implementation.
- To undo it: switch it off. If the tables must go, a new forward migration drops all three, and only
  case data is lost. Do not mark migrations rolled back or applied by hand (see
  `docs/DEPLOY_CHECKLIST.md`).

## How it is proven

The feature branch includes policy tests and the repository's existing real-backend migration/E2E workflows. A dedicated browser workflow for the future case-management screen is not included because there is no screen yet. CI builds its test database with `prisma db push`, which creates neither the triggers nor the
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
  - every way of deleting a case (application, raw SQL, farmer cascade) leaves a
    `decision_case_deletions` row and nothing else about the case; the app's paths record their
    reason and an audit entry from the same transaction, a raw SQL delete (with or without a reason
    set) has no such entry and the nightly check reports it, and the deletions table refuses
    updates, deletes and truncation;
  - a case opened for a farmer while that farmer is being erased waits, then is refused, and the
    erasure's audit entry names every case it deleted;
  - a farmer who deletes their own account loses their cases, with the reason and audit entry;
  - an event appended to a case while its farmer is being erased does not deadlock the erasure;
  - an administrator's correction of a wrong farmer link writes the audit entry and the `note`
    event, and an officer's attempt to change the link is refused;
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
