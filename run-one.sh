#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 || -z "$2" ]]; then
    printf 'Usage: bash run-one.sh CASE NEW_RUN_DIR [--without-collector]\n' >&2
    exit 2
fi
condition=$1
out=$2
mode=on
if (( $# == 3 )); then
    if [[ "$3" != "--without-collector" ]]; then
        printf 'Unknown argument: %s\n' "$3" >&2
        exit 2
    fi
    mode=off
fi
case "$condition" in
    baseline|load|wide|nice10|nice19|migrate) ;;
    *) printf 'Unknown case: %s\n' "$condition" >&2; exit 2 ;;
esac
programs=(schedlens-lab)
if [[ "$mode" == on ]]; then
    programs+=(schedlens schedlens-analyze)
fi
for program in "${programs[@]}"; do
    if [[ ! -x "build/$program" ]]; then
        printf 'Missing build/%s. Run make from the project directory.\n' "$program" >&2
        exit 1
    fi
done
if [[ "$mode" == on ]] && ! sudo -n -v; then
    printf 'Run sudo -v in this terminal, then retry.\n' >&2
    exit 1
fi
mkdir -p -- "$(dirname -- "$out")"
if ! mkdir -- "$out"; then
    printf 'Choose a new run directory: %s\n' "$out" >&2
    exit 1
fi

printf '%s\n' "$mode" > "$out/mode.txt"

lab_pid=
collector_pid=
cleanup() {
    local status=$?
    trap - EXIT
    if [[ -n "$lab_pid" ]]; then
        kill -TERM -- "$lab_pid" 2>/dev/null || true
        wait "$lab_pid" 2>/dev/null || true
    fi
    if [[ -n "$collector_pid" ]]; then
        kill -TERM -- "$collector_pid" 2>/dev/null ||
            sudo -n kill -TERM -- "$collector_pid" 2>/dev/null || true
        wait "$collector_pid" 2>/dev/null || true
    fi
    if (( status != 0 )); then
        printf 'Run did not complete. Inspect %s/lab.log and %s/collector.log.\n' "$out" "$out" >&2
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

./build/schedlens-lab --case "$condition" --seconds 4 --out "$out" \
    --start-file "$out/start.signal" > "$out/lab.log" 2>&1 &
lab_pid=$!

for ((i = 0; i < 100; ++i)); do
    [[ -s "$out/tid.txt" ]] && break
    kill -0 -- "$lab_pid" 2>/dev/null || break
    sleep 0.05
done
if [[ ! -s "$out/tid.txt" ]]; then
    printf 'Target did not report its TID.\n' >&2
    exit 1
fi
IFS= read -r target_tid < "$out/tid.txt"
if [[ ! "$target_tid" =~ ^[1-9][0-9]*$ ]]; then
    printf 'Invalid TID: %s\n' "$target_tid" >&2
    exit 1
fi

if [[ "$mode" == off ]]; then
    touch -- "$out/start.signal"
    lab_status=0
    wait "$lab_pid" || lab_status=$?
    lab_pid=
    if (( lab_status != 0 )) || ! grep -q '"window_end_ns"' "$out/config.json"; then
        printf 'The workload did not finish successfully.\n' >&2
        exit 1
    fi
    printf 'No-collector configuration: %s/config.json\n' "$out"
    exit 0
fi

sudo -n -- ./build/schedlens --tid "$target_tid" --seconds 10 \
    > "$out/events.partial" 2> "$out/collector.log" &
collector_pid=$!

for ((i = 0; i < 100; ++i)); do
    grep -qx 'attached' "$out/collector.log" && break
    sleep 0.05
done
if ! grep -qx 'attached' "$out/collector.log"; then
    printf 'Collector did not attach.\n' >&2
    exit 1
fi
touch -- "$out/start.signal"

lab_status=0
collector_status=0
wait "$lab_pid" || lab_status=$?
lab_pid=
wait "$collector_pid" || collector_status=$?
collector_pid=
if (( lab_status != 0 || collector_status != 0 )); then
    printf 'Child processes exited with lab=%s collector=%s.\n' "$lab_status" "$collector_status" >&2
    exit 1
fi

if ! tail -n 1 "$out/events.partial" | grep -F '"type":"stats"' | grep -Fq '"target_exited":true' ||
   ! grep -q '"window_end_ns"' "$out/config.json"; then
    printf 'Missing a completed capture or experiment window.\n' >&2
    exit 1
fi
mv -- "$out/events.partial" "$out/events.jsonl"
./build/schedlens-analyze report "$out/events.jsonl" --out "$out"
test -s "$out/report.html"
printf 'Report: %s/report.html\n' "$out"
