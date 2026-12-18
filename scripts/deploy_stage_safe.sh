#!/usr/bin/env bash
# Deploy the stage environment on the remote production server while preserving
# DB and Redis volumes.
#
# Security/config requirements:
#   - SSH key path comes from DEPLOY_SSH_KEY (never hardcoded user paths).
#   - Remote target host/user come from DEPLOY_STAGE_HOST / DEPLOY_STAGE_USER.
#   - host key checking stays ON (known_hosts must contain the host); use
#     DEPLOY_KNOWN_HOSTS_FILE if the key lives outside ~/.ssh/known_hosts.
#   - Post-deploy health gates run on the remote; a failed gate exits non-zero
#     so callers/CI never mistake a broken deploy for success.
set -euo pipefail

: "${DEPLOY_SSH_KEY:?Set DEPLOY_SSH_KEY to the path of the deploy SSH private key}"
: "${DEPLOY_STAGE_HOST:?Set DEPLOY_STAGE_HOST to the target server host}"
DEPLOY_STAGE_USER="${DEPLOY_STAGE_USER:-root}"
DEPLOY_KNOWN_HOSTS_FILE="${DEPLOY_KNOWN_HOSTS_FILE:-$HOME/.ssh/known_hosts}"
SSH_OPTS=(-i "$DEPLOY_SSH_KEY" -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$DEPLOY_KNOWN_HOSTS_FILE" -o PasswordAuthentication=no)

ssh "${SSH_OPTS[@]}" "${DEPLOY_STAGE_USER}@${DEPLOY_STAGE_HOST}" <<'EOS'
  set -e
  cd /root/ag_extension_decision_support/ag-extension-dashboard
  git fetch origin
  git checkout -f stage
  # Fast-forward only: never clobber host-side state blindly.
  git merge --ff-only origin/stage
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-recreate app-db redis
  # Refuse the migration-capable cutover if a fresh private dump cannot be made.
  bash ../scripts/pre-deploy-dump.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" || exit 1
  # Rehearse the new migrations on a copy of the database before the backend is replaced
  # (scripts/migration-rehearsal.sh). The images are built first and started with --no-build,
  # so the backend that starts is the one rehearsed; a failure points its tag back at the
  # running image. The database image is not rebuilt, as in the deploy workflows.
  RUNNING_BACKEND_IMAGE=$(docker inspect -f '{{.Image}}' ag-dashboard-backend 2>/dev/null || true)
  # A stop before the cutover (a failed build included) puts the tag back too, or warns that it
  # could not, and keeps the exit status; a signal waits for the running command, so a build
  # still running cannot retag afterwards.
  trap 'bash ../scripts/rehearsed-backend-image.sh restore "$RUNNING_BACKEND_IMAGE" || true' EXIT
  trap 'exit 1' HUP INT TERM
  docker compose -f docker-compose.yml -f docker-compose.prod.yml build backend frontend
  BUILT_BACKEND_IMAGE=ag-extension-dashboard-backend:latest RUNNING_BACKEND_IMAGE="$RUNNING_BACKEND_IMAGE" \
    bash ../scripts/migration-rehearsal.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" \
    docker-compose.yml docker-compose.prod.yml || exit 1
  # Stop, and put the tag back, if :latest no longer points at the image the rehearsal passed.
  bash ../scripts/rehearsed-backend-image.sh verify "${HOME:?}/backups/stage-pre-deploy" || exit 1
  trap - EXIT HUP INT TERM # the cutover starts the rehearsed image, which keeps the :latest tag from here on
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --remove-orphans

  # ── Post-deploy health gate (Node fetch: slim images may lack wget/curl).
  # Retries 10 × 6s ≈ 60s so a slow boot isn't reported as a failed deploy.
  sleep 15
  HEALTH_OK=1
  for i in $(seq 1 10); do
    HEALTH_OK=0
    if docker exec ag-dashboard-backend \
        node -e "fetch('http://localhost:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
      echo "  ✅ Backend healthy (attempt $i)"
    else
      echo "  ❌ Backend unhealthy (attempt $i)"; HEALTH_OK=1
    fi
    if docker exec ag-dashboard-frontend \
        node -e "fetch('http://localhost:80/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
      echo "  ✅ Frontend healthy (attempt $i)"
    else
      echo "  ❌ Frontend unhealthy (attempt $i)"; HEALTH_OK=1
    fi
    if [ "$HEALTH_OK" -eq 0 ]; then break; fi
    if [ "$i" -lt 10 ]; then sleep 6; fi
  done
  exit "$HEALTH_OK"
EOS
