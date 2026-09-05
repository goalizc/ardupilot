#!/usr/bin/env bash
# sitl_fleet_up - start N SITL Copter instances streaming to the
# ShowGCS UDP collector on one port (each instance its own sysid; the
# ground side routes frames by sysid).
#
#   Tools/show_gcs/tools/sitl_fleet_up.sh [N] [PORT]
#
# SITL udpclient links activate once a GCS talks to them, so start the
# ground station first, then the fleet:
#   cd Tools/show_gcs && /usr/bin/electron . --no-sandbox --ports PORT &
#   Tools/show_gcs/tools/sitl_fleet_up.sh
set -euo pipefail

N=${1:-3}
PORT=${2:-14650}
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
COPTER="$ROOT/build/sitl/bin/arducopter"
if [ ! -x "$COPTER" ]; then
    echo "no SITL binary at $COPTER (build with: ./waf configure --board sitl && ./waf copter)" >&2
    exit 1
fi
WORK="$ROOT/sitl/fleet_udp"
mkdir -p "$WORK"
# anchor the sim clock near wall time so instances start streaming
STIME=${STIME:-$(( $(date +%s) + 60 ))}

pids=()
cleanup() {
    for p in "${pids[@]:-}"; do kill "$p" 2>/dev/null || true; done
}
trap cleanup EXIT INT TERM

echo "starting $N SITL instances -> udpclient 127.0.0.1:$PORT (workdir $WORK)"
for i in $(seq 0 $((N - 1))); do
    dir="$WORK/$i"
    mkdir -p "$dir"
    rm -f "$dir/sitl.out" "$dir/eeprom.bin"
    (cd "$dir" && "$COPTER" -I"$((i + 10))" -M quad \
        --home "-35.363261,149.165230,584,353" \
        --start-time="$STIME" \
        --sysid "$((i + 1))" \
        --serial0 "udpclient:127.0.0.1:$PORT" > sitl.out 2>&1) &
    pids+=($!)
done

echo "fleet up; connect the ground station now:"
echo "  cd Tools/show_gcs && /usr/bin/electron . --no-sandbox --ports $PORT"
echo "press Ctrl-C to stop the fleet"
wait
