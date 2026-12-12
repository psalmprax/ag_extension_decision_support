#!/usr/bin/env bash
# Writes NAME=<value> into an .env file so that Docker Compose reads the value back whole.
#
# Compose reads an unquoted .env value only up to a "$" (it takes the rest for a variable
# name), drops a " #" comment and outer spaces, and cannot load a file in which a value
# starts with a quote. Such values are written in single quotes, which Compose and bash both
# read literally. Every other value is written exactly as before (NAME=value), so any other
# reader of the file sees the same line.
#
# A key that encrypts stored data is never changed this way: if Compose has been reading a
# shortened key, reading the full key would make the data encrypted so far unreadable.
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

line="$name=$value"
case "$value" in
  *$'\n'*)
    echo "::warning::$name holds a line break, so .env cannot keep it on one line. Change the secret." ;;
  *'$'* | *[[:space:]]'#'* | [\"\']* | [[:space:]]* | *[[:space:]])
    case "$value" in
      *"'"*)
        echo "::warning::$name holds characters Docker Compose changes and a single quote, so it cannot be written for Compose to read it whole. Change the secret." ;;
      *)
        case "$name" in
          *ENCRYPTION_KEY*)
            echo "::warning::$name holds characters Docker Compose changes, so services have been reading a shortened key. It is left as it was, because reading the full key would make the data encrypted so far unreadable. Rotate it with a re-encryption step." ;;
          *)
            line="$name='$value'"
            echo "Quoted $name in .env so Docker Compose reads it whole" ;;
        esac ;;
    esac ;;
esac

touch "$env_file"
sed -i "/^$name=/d" "$env_file"
printf '%s\n' "$line" >> "$env_file"
