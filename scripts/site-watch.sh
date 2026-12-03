#!/usr/bin/env bash
# Is the shuttle site up? Run from outside the shuttle PC (GitHub Actions, every 5 minutes).
#
#   scripts/site-watch.sh <site address> <last state: up|down|unknown>
#
# Checks <site>/healthz up to 3 times, 20 seconds apart (a blip isn't an outage). Prints the
# state now (up | down) on the last line, and sends an alert only when it changes:
#   SITE_ALERT_WEBHOOK  a Discord webhook link (optional)
#   SITE_ALERT_NTFY     an ntfy.sh topic for phone notifications (optional)
# Exit code: 0 normally, 3 when the site just went down (so GitHub also emails about it).
set -u
site="${1:-https://turaslubtha.com}"; site="${site%/}"
last="${2:-unknown}"
tries="${WATCH_TRIES:-3}"; gap="${WATCH_GAP:-20}"

# One try. On a miss, says why in the log (the HTTP code, or curl's error like "timed out").
check() {
  local out code
  out=$(curl -sS --max-time 15 -w '\n%{http_code}' "$site/healthz" 2>&1); code=$(printf '%s' "$out" | tail -n1)
  if [ "$code" = 200 ] && printf '%s' "$out" | grep -q '"ok":true'; then return 0; fi
  echo "Try $i: HTTP $code · $(printf '%s' "$out" | head -n1 | cut -c1-160)" >&2
  return 1
}

now=down
for i in $(seq 1 "$tries"); do
  if check; then now=up; break; fi
  [ "$i" -lt "$tries" ] && sleep "$gap"
done

alert() { # title, message, colour
  if [ -n "${SITE_ALERT_WEBHOOK:-}" ]; then
    body=$(printf '{"embeds":[{"title":"%s","description":"%s","color":%s}]}' "$1" "$2" "$3")
    curl -fsS --max-time 15 -H 'Content-Type: application/json' -d "$body" "$SITE_ALERT_WEBHOOK" >/dev/null || echo "Discord alert failed" >&2
  fi
  if [ -n "${SITE_ALERT_NTFY:-}" ]; then
    curl -fsS --max-time 15 -H "Title: $1" -H "Priority: ${4:-default}" -d "$2" "https://ntfy.sh/${SITE_ALERT_NTFY}" >/dev/null || echo "ntfy alert failed" >&2
  fi
}

when=$(TZ="${WATCH_TZ:-America/Denver}" date '+%b %-d, %-I:%M %p')
code=0
if [ "$now" = down ] && [ "$last" != down ]; then
  alert "Shuttle site is down" "$site didn't answer 3 times in a row ($when). Is the PC on, awake and online, and is the shuttle running?" 12131356 high
  echo "Site is DOWN: $site" >&2
  code=3
elif [ "$now" = up ] && [ "$last" = down ]; then
  alert "Shuttle site is back" "$site is answering again ($when)." 1409085
  echo "Site is back: $site" >&2
fi
echo "$now"
exit "$code"
