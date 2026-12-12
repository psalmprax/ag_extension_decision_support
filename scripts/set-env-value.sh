#!/usr/bin/env bash
# Writes NAME=<value> into an .env file so that Docker Compose reads the value back whole.
#
# Compose reads an unquoted .env value only up to a "$" (it takes the rest for a variable
# name) and drops a " #" comment. Such a value is written in single quotes, which Compose and
# bash both read literally, with its outer spaces trimmed, as Compose already trimmed them.
# A value Compose cannot load at all (an opening quote that is never closed) is quoted too.
# Every other value is written exactly as before (NAME=value), including one wrapped in
# quotes on purpose, so Compose and every other reader of the file see what they saw.
#
# A key that signs or encrypts what outlives a deploy (JWT_SECRET, *ENCRYPTION*, *SIGNING*)
# is left as Compose has been reading it: reading the full value would break every link,
# session or record made with the shortened one. It is reported instead.
#
# The value comes on standard input, so it never appears on a command line:
#   printf '%s' "$value" | bash set-env-value.sh <path to .env> <NAME>
set -euo pipefail

env_file="${1:?usage: printf %s VALUE | set-env-value.sh <path to .env> <NAME>}"
name="${2:?usage: printf %s VALUE | set-env-value.sh <path to .env> <NAME>}"
if ! [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "set-env-value.sh: not a variable name: $name" >&2
  exit 2
fi
value="$(cat; printf x)"
value="${value%x}"

cut_short=0
unloadable=0
case "$value" in
  *$'\n'*) ;;
  \"*\" | \'*\') ;;                   # wrapped in quotes on purpose: Compose reads it as quoted
  \"* | \'*) unloadable=1 ;;          # an opening quote never closed: Compose cannot load .env
  *'$'* | *' #'*) cut_short=1 ;;
esac

line="$name=$value"
if [[ "$value" == *$'\n'* ]]; then
  echo "::warning::$name holds a line break, so .env cannot keep it on one line. Replace the secret."
elif [ "$cut_short" = 1 ] || [ "$unloadable" = 1 ]; then
  trimmed="$value"
  trimmed="${trimmed#"${trimmed%%[![:space:]]*}"}"
  trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
  case "$name" in JWT_SECRET | *ENCRYPTION* | *SIGNING*) guarded=1 ;; *) guarded=0 ;; esac
  if [ "$guarded" = 1 ] && [ "$unloadable" = 0 ]; then
    echo "::warning::$name is left as Docker Compose has been reading it, because reading it whole would break what was signed or encrypted with it. Rotate it on purpose."
  elif [[ "$trimmed" == *"'"* || "$trimmed" == *\\ ]]; then
    if [ "$unloadable" = 1 ]; then
      echo "::error::$name cannot be written so that Docker Compose can load .env. Replace the secret with letters and digits only (for example: openssl rand -hex 32)." >&2
      exit 1
    fi
    echo "::warning::$name cannot be written so that Docker Compose reads it whole. Replace the secret with letters and digits only (for example: openssl rand -hex 32)."
  else
    line="$name='$trimmed'"
  fi
fi

touch "$env_file"
sed -i "/^$name=/d" "$env_file"
printf '%s\n' "$line" >> "$env_file"
