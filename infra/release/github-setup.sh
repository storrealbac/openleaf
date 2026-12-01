#!/usr/bin/env bash

set -euo pipefail

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3); RED=$(tput setaf 1)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""; RED=""
fi

TOTAL_STAGES=0

_STAGE_INDEX=0
ENV_FILE="${ENV_FILE:-.env}"
WRITTEN_ENV=()
WRITTEN_SECRET=()
SKIPPED=()

_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1; then tput clear; else printf '\033[2J\033[3J\033[H'; fi
}

banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  printf '%s  You drive the browser; this wizard tells you exactly what to do and\n' "$DIM"
  printf '  captures the values you copy back. Stop any time with Ctrl-C and re-run\n'
  printf '  later, since it remembers values already saved.%s\n' "$RESET"
  pause "Ready to start?"
}

stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' \
    "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

say()  { printf '  %s\n' "$1"; }
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }

open_url() {
  local url="$1"
  printf '  %s↗ opening%s %s\n' "$GREEN" "$RESET" "$url"
  { if   command -v wslview     >/dev/null 2>&1; then wslview "$url"
    elif command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$url"
    elif command -v xdg-open    >/dev/null 2>&1; then xdg-open "$url"
    elif command -v open        >/dev/null 2>&1; then open "$url"
    else warn "couldn't open a browser; visit it manually: $url"; fi
  } >/dev/null 2>&1 || warn "couldn't open a browser, so visit it manually: $url"
}

pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  read -r _ || true
}

confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

_existing() {
  [[ -f "$ENV_FILE" ]] || return 1
  local line; line=$(grep -E "^${1}=" "$ENV_FILE" | tail -n1) || return 1
  printf '%s' "${line#*=}"
}

ask() {
  local key="$1" prompt="$2" current input
  current=$(_existing "$key" || true)
  if [[ -n "$current" ]]; then
    printf '  %s%s%s %s[Enter keeps current]%s ' "$BOLD" "$prompt" "$RESET" "$DIM" "$RESET"
  else
    printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  fi
  read -r input || true
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

ask_secret() {
  local key="$1" prompt="$2" current input
  current=$(_existing "$key" || true)
  if [[ -n "$current" ]]; then
    printf '  %s%s%s %s[Enter keeps current]%s ' "$BOLD" "$prompt" "$RESET" "$DIM" "$RESET"
  else
    printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  fi
  read -rs input || true
  printf '\n'
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

write_env() {
  local key="$1" value="$2" tmp
  touch "$ENV_FILE"
  tmp=$(mktemp)
  grep -vE "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  mv "$tmp" "$ENV_FILE"
  WRITTEN_ENV+=("$key")
  printf '  %s✓ wrote%s %s → %s\n' "$GREEN" "$RESET" "$key" "$ENV_FILE"
}

set_secret() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if printf '%s' "$value" | gh secret set "$name" >/dev/null 2>&1; then
      WRITTEN_SECRET+=("$name")
      printf '  %s✓ set%s GitHub secret %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub secret $name (set it manually: gh secret set $name)")
  warn "skipped GitHub secret $name: gh not ready; set it later"
}

set_var() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if gh variable set "$name" --body "$value" >/dev/null 2>&1; then
      printf '  %s✓ set%s GitHub variable %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub variable $name")
  warn "skipped GitHub variable $name, gh not ready; set it later"
}

finish() {
  _clear
  printf '\n%s%s  ✓ Setup complete%s\n' "$BOLD" "$GREEN" "$RESET"
  (( ${#WRITTEN_ENV[@]} ))    && note "wrote ${#WRITTEN_ENV[@]} value(s) to $ENV_FILE: ${WRITTEN_ENV[*]}"
  (( ${#WRITTEN_SECRET[@]} )) && note "set ${#WRITTEN_SECRET[@]} GitHub secret(s): ${WRITTEN_SECRET[*]}"
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "still to do by hand:"
    for s in "${SKIPPED[@]}"; do note "  - $s"; done
  fi
  printf '\n'
}

TOTAL_STAGES=3

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO="${REPO:-storrealbac/openleaf}"
ENVIRONMENT="production"
PROD_ENV_FILE="${PROD_ENV_FILE:-$ROOT/apps/web/.env.production.local}"
SITE_WORKER="openleaf-web"
ENV_FILE=/dev/null

if ! command -v gh >/dev/null 2>&1 || ! gh auth status >/dev/null 2>&1; then
  printf 'This wizard writes to GitHub with gh. Install it and run: gh auth login\n' >&2
  exit 1
fi

set_env_secret() {
  local name="$1" value="$2"
  if printf '%s' "$value" | gh secret set "$name" --env "$ENVIRONMENT" --repo "$REPO" >/dev/null 2>&1; then
    WRITTEN_SECRET+=("$name")
    printf '  %s✓ set%s secret %s in the environment %s\n' "$GREEN" "$RESET" "$name" "$ENVIRONMENT"
  else
    SKIPPED+=("secret $name (gh secret set $name --env $ENVIRONMENT --repo $REPO)")
    warn "could not set the secret $name"
  fi
}

cloudflare_reads() {
  printf 'header = "Authorization: Bearer %s"\n' "$1" |
    curl -fsS --max-time 20 --config - "https://api.cloudflare.com/client/v4/accounts/$2/workers/scripts/$SITE_WORKER/deployments" 2>/dev/null |
    grep -q '"success":[[:space:]]*true'
}

banner "Openleaf: what the deploy workflow needs on GitHub"

stage "GitHub: the five build variables"
say "The site is built with five values that every visitor can read in its JavaScript"
say "(infra/release/env.md). They go from this file to the environment \"$ENVIRONMENT\" of $REPO:"
note "$PROD_ENV_FILE"
if [[ ! -f "$PROD_ENV_FILE" ]]; then
  warn "That file is not here. Run again with PROD_ENV_FILE=/path/to/.env.production.local"
  exit 1
fi
while read -r name; do step "$name"; done < <(grep -oE '^VITE_[A-Z_]+' "$PROD_ENV_FILE")
if confirm "Send these five to GitHub?"; then
  if gh variable set --env-file "$PROD_ENV_FILE" --env "$ENVIRONMENT" --repo "$REPO" >/dev/null 2>&1; then
    printf '  %s✓ set%s the variables in the environment %s\n' "$GREEN" "$RESET" "$ENVIRONMENT"
  else
    SKIPPED+=("the VITE_ variables (gh variable set --env-file $PROD_ENV_FILE --env $ENVIRONMENT --repo $REPO)")
    warn "could not set the variables"
  fi
else
  SKIPPED+=("the VITE_ variables (you answered no)")
fi
pause

stage "Cloudflare: the account"
CLOUDFLARE_ACCOUNT_ID=""
ACCOUNT_CACHE="$ROOT/apps/relay/node_modules/.cache/wrangler/wrangler-account.json"
if [[ -f "$ACCOUNT_CACHE" ]]; then
  CLOUDFLARE_ACCOUNT_ID=$(grep -oE '"id"[[:space:]]*:[[:space:]]*"[0-9a-f]{32}"' "$ACCOUNT_CACHE" | head -n1 | grep -oE '[0-9a-f]{32}' || true)
fi
if [[ -n "$CLOUDFLARE_ACCOUNT_ID" ]]; then
  say "Found the account that Wrangler is signed in to on this computer."
else
  say "Wrangler has no account recorded on this computer, so copy it from the dashboard."
  open_url "https://dash.cloudflare.com/?to=/:account/workers-and-pages"
  step "On Workers & Pages, under Account details, copy the Account ID."
  ask CLOUDFLARE_ACCOUNT_ID "Paste the account ID:"
fi
if [[ ! "$CLOUDFLARE_ACCOUNT_ID" =~ ^[0-9a-f]{32}$ ]]; then
  warn "An account ID is 32 characters, 0-9 and a-f. Run the wizard again."
  exit 1
fi
set_env_secret CLOUDFLARE_ACCOUNT_ID "$CLOUDFLARE_ACCOUNT_ID"
pause

stage "Cloudflare: the token that publishes"
say "The workflow publishes with a token of its own. Only you can create it."
open_url "https://dash.cloudflare.com/?to=/:account/api-tokens"
step "Select Create Token."
step "Under Permission policies, open the Custom dropdown and select \"Edit Cloudflare Workers\"."
step "Name it: openleaf-deploy"
step "Limit it to this account and to the zone seba.zip only (not prompt-arena.si)."
note "The workflow uses two of the template's permissions: Workers Scripts (edit) and"
note "Workers Routes (edit). If the page lets you remove the others (R2, KV, ...), remove them."
note "These steps are Cloudflare's own (Workers, CI/CD, GitHub Actions); the page's labels may differ."
step "Create the token and copy it. Cloudflare shows it once."
CLOUDFLARE_API_TOKEN=""
while true; do
  ask_secret CLOUDFLARE_API_TOKEN "Paste the token (it stays hidden):"
  if [[ -z "$CLOUDFLARE_API_TOKEN" ]]; then
    warn "Nothing was pasted."
  elif cloudflare_reads "$CLOUDFLARE_API_TOKEN" "$CLOUDFLARE_ACCOUNT_ID"; then
    printf '  %s✓%s Cloudflare accepts the token: it can read the Worker %s\n' "$GREEN" "$RESET" "$SITE_WORKER"
    break
  else
    warn "Cloudflare did not let this token read the Worker $SITE_WORKER."
    note "Check that it was copied whole, and that it covers this account with Workers Scripts."
  fi
  confirm "Try again?" || { SKIPPED+=("secret CLOUDFLARE_API_TOKEN (run this wizard again)"); CLOUDFLARE_API_TOKEN=""; break; }
done
[[ -n "$CLOUDFLARE_API_TOKEN" ]] && set_env_secret CLOUDFLARE_API_TOKEN "$CLOUDFLARE_API_TOKEN"
unset CLOUDFLARE_API_TOKEN
pause

finish
say "Next: merge to main. The self-test runs, then the deploy workflow publishes:"
note "https://github.com/$REPO/actions"
printf '\n'
