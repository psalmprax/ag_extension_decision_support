#!/usr/bin/env bash
# Retired: this legacy entry point did not rehearse migrations or bind the deployed revision.
# Keep a fail-closed compatibility entry point for old runbooks/automation.
set -euo pipefail

case "${1:-production}" in
    production|prod)
        echo "Legacy deploy disabled. Use the reviewed master deployment workflow (including pre-deploy dump and migration rehearsal)." >&2
        ;;
    staging|stage)
        echo "Legacy deploy disabled. Use the stage deployment workflow or scripts/deploy_stage_safe.sh." >&2
        ;;
    *)
        echo "Legacy deploy disabled. Unknown environment." >&2
        ;;
esac
exit 1
