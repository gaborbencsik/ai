#!/usr/bin/env bash
# SearXNG web search -> bounded clean text or JSON.
set -euo pipefail

BASE=""

NUM=8
CATEGORY=""
ENGINES=""
LANG=""
TIME_RANGE=""
PAGE=1
JSON=0
CHECK=0
MAX_BYTES=2000000

usage() {
  cat <<'EOF'
SearXNG web search -> bounded clean text or JSON.

Prerequisite:
  Export SEARXNG_URL as the explicitly trusted SearXNG service base URL.

Usage:
  search.sh [options] "query"
  search.sh --check

Options:
  -n <N>        max results to print, 1..50 (default 8)
  -c <cat>      category (general, news, images, science, it, ...)
  -e <list>     comma-separated engines (e.g. duckduckgo,brave)
  -l <lang>     language code (e.g. en, hu)
  -t <range>    time range: day, week, month, year
  -p <N>        page number, 1..100 (default 1)
  --json        bounded JSON output
  --check       verify that the endpoint exposes a JSON search API
EOF
}

ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -n) [[ $# -ge 2 ]] || { echo "error: -n needs a value" >&2; exit 2; }; NUM="$2"; shift 2 ;;
    -c) [[ $# -ge 2 ]] || { echo "error: -c needs a value" >&2; exit 2; }; CATEGORY="$2"; shift 2 ;;
    -e) [[ $# -ge 2 ]] || { echo "error: -e needs a value" >&2; exit 2; }; ENGINES="$2"; shift 2 ;;
    -l) [[ $# -ge 2 ]] || { echo "error: -l needs a value" >&2; exit 2; }; LANG="$2"; shift 2 ;;
    -t) [[ $# -ge 2 ]] || { echo "error: -t needs a value" >&2; exit 2; }; TIME_RANGE="$2"; shift 2 ;;
    -p) [[ $# -ge 2 ]] || { echo "error: -p needs a value" >&2; exit 2; }; PAGE="$2"; shift 2 ;;
    --json) JSON=1; shift ;;
    --check) CHECK=1; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; while [[ $# -gt 0 ]]; do ARGS+=("$1"); shift; done ;;
    -*) echo "error: unknown option: $1" >&2; usage >&2; exit 2 ;;
    *) ARGS+=("$1"); shift ;;
  esac
done

if [[ -z "${SEARXNG_URL:-}" ]]; then
  echo "error: SEARXNG_URL is not set; configure it to the trusted JSON-enabled SearXNG endpoint" >&2
  exit 2
fi
BASE="${SEARXNG_URL%/}"

[[ "$NUM" =~ ^[0-9]+$ ]] && (( NUM >= 1 && NUM <= 50 )) || { echo "error: -n must be an integer from 1 to 50" >&2; exit 2; }
[[ "$PAGE" =~ ^[0-9]+$ ]] && (( PAGE >= 1 && PAGE <= 100 )) || { echo "error: -p must be an integer from 1 to 100" >&2; exit 2; }
[[ -z "$TIME_RANGE" || "$TIME_RANGE" =~ ^(day|week|month|year)$ ]] || { echo "error: invalid time range" >&2; exit 2; }

# Reject ambiguous endpoint forms. HTTP is permitted because this endpoint is an
# explicitly trusted prerequisite (for example, an isolated local test service).
command -v node >/dev/null || { echo "error: Node.js is required" >&2; exit 2; }
command -v curl >/dev/null || { echo "error: curl is required" >&2; exit 2; }
command -v jq >/dev/null || { echo "error: jq is required" >&2; exit 2; }
if ! node -e '
  const raw = process.argv[1];
  if (/[\x00-\x20\x7f]/.test(raw)) process.exit(1);
  let u; try { u = new URL(raw); } catch { process.exit(1); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) process.exit(1);
' "$BASE"; then
  echo "error: SEARXNG_URL must be an explicit http(s) base URL without credentials, query, fragment, whitespace, or control characters" >&2
  exit 2
fi

if [[ "$CHECK" != "1" && ${#ARGS[@]} -eq 0 ]]; then
  echo "error: no query given" >&2
  usage >&2
  exit 2
fi
QUERY="${ARGS[*]:-ping}"

params=(--get
  --data-urlencode "q=${QUERY}"
  --data-urlencode "format=json"
  --data-urlencode "pageno=${PAGE}")
[[ -n "$CATEGORY" ]] && params+=(--data-urlencode "categories=${CATEGORY}")
[[ -n "$ENGINES" ]] && params+=(--data-urlencode "engines=${ENGINES}")
[[ -n "$LANG" ]] && params+=(--data-urlencode "language=${LANG}")
[[ -n "$TIME_RANGE" ]] && params+=(--data-urlencode "time_range=${TIME_RANGE}")

tmp=$(mktemp "${TMPDIR:-/tmp}/searxng-search.XXXXXX")
trap 'rm -f "$tmp"' EXIT
http_code=$(curl --silent --show-error --max-time 20 --connect-timeout 5 \
  --proto '=http,https' --max-redirs 0 --max-filesize "$MAX_BYTES" \
  --output "$tmp" --write-out '%{http_code}' "${params[@]}" "$BASE/search") || {
    echo "error: request to configured SEARXNG_URL failed or exceeded limits" >&2
    exit 1
  }
[[ "$http_code" =~ ^2[0-9][0-9]$ ]] || { echo "error: configured SearXNG endpoint returned HTTP $http_code" >&2; exit 1; }
if ! jq -e '.results | type == "array"' "$tmp" >/dev/null 2>&1; then
  echo "error: configured endpoint did not return SearXNG JSON results (enable JSON format)" >&2
  exit 1
fi

if [[ "$CHECK" == "1" ]]; then
  echo "endpoint: configured"
  echo "json api: OK"
  exit 0
fi

if [[ "$JSON" == "1" ]]; then
  jq --argjson n "$NUM" '{query, number_of_results, results: (.results[:$n])}' "$tmp"
  exit 0
fi

jq -r --argjson n "$NUM" '
  "Query: \(.query)   (results: \(.number_of_results // "?"))",
  "",
  (.results[:$n] | to_entries[] |
    "[\(.key + 1)] \(.value.title // "(untitled)")\n    \(.value.url // "")\n    \(
        (.value.content // "") | gsub("\\s+"; " ") | .[0:280]
     )\n    engines: \((.value.engines // []) | join(", "))\n")
' "$tmp"

sugg=$(jq -r '(.suggestions // []) | map(tostring) | join(", ") | .[0:500]' "$tmp")
[[ -n "$sugg" ]] && echo "Suggestions: $sugg"
