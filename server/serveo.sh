#!/usr/bin/env bash
#
# Serveo tunnel supervisor for SecretSail.
#
# Two failure modes, both handled here:
#   1. the ssh session dies            -> reconnect
#   2. ssh stays up but serveo's edge  -> probe the public URL and reconnect
#      starts answering 502            (a dead ssh process is not the only
#                                       way the tunnel breaks)
#
# The probe is deliberately gentle: serveo's free tier refuses the port-forward
# if our name is still held by a session it has not reaped yet, so hammering it
# makes things worse, not better.
#
# Register the SSH key once (20s) if the name is ever rejected:
#   https://console.serveo.net/ssh/keys?add=SHA256%3AnhT%2Bqu9WrdDarF3YyVxBxEx%2FlNoQgVGAHIpeCOxz3pw
#
set -u

PORT="${PORT:-4000}"
NAME="${NAME:-secret-sail}"
PUBLIC_URL="https://${NAME}.serveousercontent.com"
LOG="${LOG:-/tmp/serveo.log}"

PROBE_EVERY=30          # seconds between public-URL probes
FAILS_TO_RESTART=3      # consecutive non-200 probes before we reconnect
RECONNECT_DELAY=15      # first delay after dropping a tunnel
RECONNECT_MAX=120       # back-off ceiling: serveo needs time to reap a name
                        # we held before it will let us bind it again

SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
          -o ServerAliveInterval=30 -o ServerAliveCountMax=3
          -o ExitOnForwardFailure=yes)

echo "serveo supervisor: $PUBLIC_URL  (local port $PORT)"
echo "log: $LOG"

delay="$RECONNECT_DELAY"
while true; do
  : > "$LOG"
  ssh "${SSH_OPTS[@]}" -R "${NAME}:80:localhost:${PORT}" serveo.net >>"$LOG" 2>&1 &
  SSH_PID=$!
  # never leave an orphaned ssh behind: a half-dead session keeps the name
  # bound at serveo's edge, which is what makes the public URL answer 502 and
  # blocks every later attempt to re-bind the same name.
  trap 'kill "$SSH_PID" 2>/dev/null' EXIT INT TERM

  # wait for the forward to be accepted (or the process to give up)
  ready=0
  for _ in $(seq 1 30); do
    if grep -q 'Forwarding HTTP traffic' "$LOG" 2>/dev/null; then ready=1; break; fi
    kill -0 "$SSH_PID" 2>/dev/null || break
    sleep 1
  done

  if [ "$ready" = 1 ]; then
    echo "$(date '+%F %T') tunnel up -> $PUBLIC_URL"
  else
    echo "$(date '+%F %T') tunnel did not come up:"
    sed -n '1,12p' "$LOG"
    if grep -q 'need to register your SSH public key' "$LOG" 2>/dev/null; then
      echo "  >>> register this key, then restart:"
      echo "  >>> https://console.serveo.net/ssh/keys?add=SHA256%3AnhT%2Bqu9WrdDarF3YyVxBxEx%2FlNoQgVGAHIpeCOxz3pw"
    fi
  fi

  # health-watch while the session lives
  fails=0
  while kill -0 "$SSH_PID" 2>/dev/null; do
    sleep "$PROBE_EVERY"
    code="$(curl -s -o /dev/null -w '%{http_code}' -m 20 "$PUBLIC_URL/" || echo 000)"
    if [ "$code" = "200" ]; then
      fails=0
    else
      fails=$((fails + 1))
      echo "$(date '+%F %T') public URL $code (fail $fails/$FAILS_TO_RESTART)"
    fi
    if [ "$fails" -ge "$FAILS_TO_RESTART" ]; then
      echo "$(date '+%F %T') tunnel wedged at the serveo edge - reconnecting"
      kill "$SSH_PID" 2>/dev/null
      break
    fi
  done

  wait "$SSH_PID" 2>/dev/null
  if [ "$ready" = 1 ]; then
    delay="$RECONNECT_DELAY"          # it bound once — start short again
  else
    delay=$(( delay * 2 ))
    [ "$delay" -gt "$RECONNECT_MAX" ] && delay="$RECONNECT_MAX"
  fi
  echo "$(date '+%F %T') tunnel down - reconnecting in ${delay}s"
  sleep "$delay"
done
