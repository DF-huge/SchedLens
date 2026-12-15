#!/usr/bin/env bash
set -euo pipefail
root=$(mktemp -d build/workload-XXXXXXXX)
for condition in migrate load nice10 nice19 baseline wide; do
    bash run-one.sh "$condition" "$root/$condition" --without-collector
    grep -q '"target_cpu_ns":' "$root/$condition/config.json"
done
test "$(grep -c '"from":' "$root/migrate/config.json")" -ge 2
if bash run-one.sh baseline "$root/baseline" --without-collector; then exit 1; fi
if bash run-one.sh unknown "$root/bad" --without-collector; then exit 1; fi
printf 'Workload checks passed. Results in %s\n' "$root"
