# Scaling and resilience

How the platform stays up, keeps its data and grows past one server. Code and templates for everything
below are in the repository; the items marked **server setting** need values only the operator can supply.

## 1. Database

- Production runs one Postgres container with the `db-backup` sidecar.
- When one machine is no longer enough, move to a managed Postgres (point-in-time recovery, a standby in a
  second zone). The backend only needs `DATABASE_URL`; migrations run through `prisma migrate deploy` and take
  an advisory lock, so two backends never migrate at once.
- Read replicas are not used yet: every query goes to the primary.

## 2. Backups

- The sidecar (`scripts/db-backup-sidecar.sh`) writes a nightly `pg_dump` to the backups volume.
- **Server setting:** with `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`,
  `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` and `BACKUP_ENCRYPTION_PASSPHRASE` set, each dump is
  also encrypted (AES-256, openssl) and copied to S3-compatible storage in another provider or region. Remote
  copies older than `BACKUP_S3_RETENTION_DAYS` (default 35) are pruned.
- Keep the passphrase outside the server too: without it the off-site copies cannot be read.

## 3. Restore drill

- `sh scripts/restore-drill.sh` (on the server, from `ag-extension-dashboard/`) restores the newest backup into a
  throwaway container, checks the main tables have rows, and removes the container. The live database is not
  touched.
- The `Restore drill` workflow runs the same script on the server on demand. Run it at least monthly and after
  any change to the backup settings.

## 4. Uploaded files

- Photos, voice notes and documents are stored on the backend container's disk unless object storage is set.
- **Server setting:** `STORAGE_BACKEND=s3` (or `r2`) with `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
- `scripts/uploads-to-object-storage.ts` copies existing files from disk into the bucket once.
- The backend warns at start-up when production uses local disk, and a replica refuses to start on local disk.

## 5. More than one backend

- `docker-compose.scale.yml` adds `backend-2` behind Traefik (needs Docker Compose 2.24 or newer):

  ```sh
  docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.scale.yml up -d
  ```

- Background jobs run on one elected leader at a time, live updates fan out through the Socket.IO Redis adapter,
  and a sticky cookie keeps a browser's polling on one container.
- Uploads must be in object storage first (section 4).
- `k8s/` holds a starting deployment and namespace only. It is not used in production and has no ingress,
  secrets or autoscaling yet; the Compose files are the supported way to run the platform.

## 6. Monitoring

- The `Uptime` workflow checks the API and the app every 15 minutes. When either does not answer it opens an issue
  labelled `outage`; when both answer again it comments and closes it.
- Errors go to Sentry when `SENTRY_DSN` is set.

## 7. Messaging limits

- SMS above the provider's per-minute limit are queued and sent when the limit allows, not dropped.
- **Server setting:** `AFRICASTALKING_WEBHOOK_SECRET`, so delivery reports and inbound messages are verified.

## 8. Upload scanning

- Uploaded files are scanned by ClamAV. Compose defaults `CLAMD_FAIL_OPEN` to `false`.
  Production storage rejects new uploads when the scanner is missing or unavailable even if a legacy
  fail-open setting is present. Non-production can explicitly opt into pending scans. Confirm scanner
  health before deployment; previously stored pending/skipped files and direct object-storage access
  still require a separate inventory and quarantine/access-control audit.

### Production upload access hardening

New production uploads require a clean scan. Historical non-clean records cannot be read through the authenticated file route or selected/listed as chat, visit or progress attachments. Production upload responses use authenticated media URLs, and file reads request no-store caching. This does not make an externally public bucket private: verify bucket policy, CDN/cache invalidation, old signed URLs and other object readers before rollout. Production direct-upload issuance/confirmation is disabled until a private staging key can be scanned and promoted to an immutable final key not writable by the client. Existing issued URLs and historical direct uploads require an operator inventory, expiry/revocation and rescan. Standard scanned server uploads remain available, subject to existing limits. Quarantine deletion now reports storage failures rather than silently claiming removal.

### Direct upload staging (implemented, default disabled in production)

The previous production prohibition is now an opt-in gate. All three production gates (DIRECT_UPLOAD_STAGING_ENABLED, DIRECT_UPLOAD_PRIVATE_BUCKET_VERIFIED and DIRECT_UPLOAD_WRITE_BARRIER_WORKFLOW_VERIFIED) default to false; do not enable either in production until real integration and the private bucket/CDN policy, staging prefix lifecycle and cleanup are verified. No configured public URL is allowed. A 15-minute presigned PUT writes only direct-staging-*; confirmation has a one-hour pending window and reads the actual cloud GET stream without local cache. It verifies declared byte count, content signature and clean scan, writes those same bytes under a fresh server-controlled final key and compare-and-set activates the record. The staging key remains in direct_staging_key for confirmation replay. Old keys cannot be confirmed. A late PUT cannot overwrite the final key. Expired pending reservations are cleaned after strict deletion, and all production file retrievals check the stored SHA-256.

Required operational controls: enforce private bucket and no anonymous reads (including CDN), lifecycle expiration for direct-staging-* even when an already-confirmed reservation has a late PUT, inventory legacy and orphan keys, reconcile ambiguous DB activation, verify authorization and quota under concurrency, test scanner and cloud transport failures, and use an isolated staging deployment before activation. A configured flag does not independently prove these controls. Standard server-side scanned upload remains the production default. Do not treat this implementation as a verified cloud rollout.

### Direct upload authorization and retry boundaries

Reservation, confirmation, replay and final activation query current active account, tenant and farmer scope; system-admin designation is required for cross-organisation direct reservations. Generic HTTP idempotency cache is bypassed for confirmation. Cloud staging GET has a 60-second deadline covering the request and stream, with one bounded buffer; browser PUT has a 15-minute timeout. Only explicit presign unavailability permits the multipart fallback; after reservation, an ambiguous confirmation is retried using the same staging key rather than submitting a new object. Caller receives the staging key if recovery is needed. CI now has a PostgreSQL integration test for service scope and competing activation (mock cloud and scanner). Actual external policy and integration, quota/concurrency, orphan reconciliation and production approval remain release gates. Do not enable production staging on these changes alone.

### Farmer media erasure candidate (not yet CI verified)

Logical erasure uses deletion_pending until strict app-managed storage purge returns successfully; only then does the record release logical quota and receive purge_confirmed_at. Periodic leader reconciliation retries failed operations. Client-writable and historically unclassified keys defer acknowledgement until the reservation window has elapsed AND irreversible write-quiescence evidence has been recorded by a trusted operator. The erasure endpoint returns 202 while outstanding. This does not certify external object versions, replicas, backups, CDN, old signed URLs or account cascade deletion; those need independent reconciliation and operational verification. Keep storage private and do not claim verified physical erasure from a DeleteObject acknowledgement alone.

### Hard-deleted upload ledger candidate

An AFTER DELETE trigger captures upload keys transactionally before record/owner loss becomes irreversible; upload_deletion_jobs is independent of FK cascades. The scheduled worker defers recent keys, checks live references, claims attempts, retries failures and removes a job only after strict application-storage purge acknowledgement. DeleteObject has a 30-second abort deadline. This does not inventory pre-record or historical orphan objects, prove provider-wide erasure, or alter the account anonymisation and retention policy. Actual storage integration, queue monitoring, key non-reuse guarantees and all historical/physical cleanup controls remain acceptance gates.

### Upload key registry candidate

Application upload keys remain reserved after logical or hard deletion, and after the deletion job is acknowledged. A transactional migration backfills existing final/staging and queued deletion keys and installs a trigger preventing cross-record/cross-role reuse. Staged activation is the only supported storage-key change; arbitrary rewrites are rejected. Validate existing data and lock duration before rollout. This database guard does not protect pre-insert object writes, other storage writers, or historical keys no longer recorded; pre-write intents and conditional provider writes remain mandatory. No production activation is authorized by this change.

### Create-only media writes (candidate)

Standard media and staged final objects request cloud If-None-Match: * (bounded request) or exclusive local creation; a provider refusal must not downgrade to unconditional writes. Report/archive updates keep their existing behavior. Verify the actual configured provider before rollout; conditional writes alone do not reserve database identities before object creation, prevent externally authorized overwrites, or reconcile ambiguous writes and orphaned bytes. Keep production direct staging disabled pending acceptance.

### Write-quiescence acceptance gate (candidate)

Signed URL expiry is not a request completion deadline. The new migration marks historical upload keys conservatively as unclassified, retains staged client-write identity across activation, and preserves it when upload rows are hard-deleted. All three reconciliation paths require an immutable per-key barrier for client-writable or unclassified keys. An operator must establish that no PUT can still commit to that key and no new PUT can be admitted, for example through a provider-specific enforced write fence and drained requests, before recording evidence in upload_client_write_barriers. The evidence reference must identify a real, independently verified control record; a timestamp, expired URL, HEAD/GET absence or successful DeleteObject alone is insufficient. No application endpoint manufactures this proof. Existing jobs lacking history are deliberately deferred. This can temporarily retain quota and delay erasure; inventory and backfill verified barriers before rollout, including legacy ordinary uploads known never to have been presigned. Keep production direct uploads disabled until provider-specific procedures and privileges are independently validated. The SQL gate is conditional on trusted evidence, not proof of provider behavior, and must not be used to claim complete physical erasure.
