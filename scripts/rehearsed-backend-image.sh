#!/usr/bin/env bash
# Keeps a deploy from starting a backend image that scripts/migration-rehearsal.sh did not pass.
#
#   rehearsed-backend-image.sh restore <image that was running, or empty>
#     For a deploy, or a rehearsal, that stops before its cutover (an exit trap): points the
#     backend's tag back at the image that was running. The deploy built and tagged its images
#     first, and a later `docker compose up` must not start, and migrate the live database with, an
#     image that was never rehearsed. It says what it changed, warns when it could not, and always
#     exits 0, so the caller keeps its own exit status.
#   rehearsed-backend-image.sh verify [--repair] <dump directory>
#     Right before a step starts the backend from its tag: exits 1 when the tag no longer points at
#     the image the last rehearsal with that dump directory passed (it records the image's ID there,
#     in rehearsed-backend-image), because something tagged another image since, by hand or in
#     another deploy. It only reads, unless --repair is given: then it also points the tag back at
#     the rehearsed image (for a step after the cutover, where the backend runs that image; before
#     the cutover, the deploy's trap puts the tag back on the running image instead). It checks the
#     tag at that moment, not a pin: compose resolves the tag again when it starts the backend.
#
# The tag is ag-extension-dashboard-backend:latest unless BACKEND_IMAGE_TAG names another.
set -uo pipefail

tag="${BACKEND_IMAGE_TAG:-ag-extension-dashboard-backend:latest}"
current=$(docker image inspect --format '{{.Id}}' "$tag" 2>/dev/null || true)
unsafe="do not run docker compose up for the backend until a deploy passes."
case "${1:-}" in
  restore)
    image="${2:-}"
    if [ -z "$image" ]; then
      echo "::warning::No backend was running when this deploy began, so $tag may point at an image that was not rehearsed; $unsafe" >&2
    elif [ "$current" = "$image" ]; then
      : # it points there already
    elif docker tag "$image" "$tag" >/dev/null 2>&1; then
      echo "$tag points at the backend image from before this deploy again." >&2
    else
      echo "::warning::$tag could not be pointed back at the backend image from before this deploy ($image), so it may point at an image that was not rehearsed; $unsafe" >&2
    fi
    exit 0
    ;;
  verify)
    repair=0
    if [ "${2:-}" = --repair ]; then repair=1; shift; fi
    record="${2:?usage: rehearsed-backend-image.sh verify [--repair] <dump directory>}/rehearsed-backend-image"
    rehearsed=$(cat -- "$record" 2>/dev/null || true)
    if [ -z "$rehearsed" ]; then
      echo "::error::No passed migration rehearsal is recorded in $record, so the deploy stops here. Deploy again." >&2
      exit 1
    fi
    if [ "$current" != "$rehearsed" ]; then
      echo "::error::$tag points at ${current:-no image}, not at the image the migration rehearsal passed ($rehearsed): another image was tagged after the rehearsal, so the deploy stops here. Deploy again." >&2
      [ "$repair" = 1 ] || exit 1
      if docker tag "$rehearsed" "$tag" >/dev/null 2>&1; then
        echo "$tag points at the image the migration rehearsal passed again." >&2
      else
        echo "::warning::$tag could not be pointed back at the image the migration rehearsal passed ($rehearsed), so it may point at an image that was not rehearsed; $unsafe" >&2
      fi
      exit 1
    fi
    echo "The backend starts from the image the migration rehearsal passed ($rehearsed)."
    ;;
  *)
    echo "usage: rehearsed-backend-image.sh restore <image that was running> | verify [--repair] <dump directory>" >&2
    exit 2
    ;;
esac
