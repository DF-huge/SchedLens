#!/usr/bin/env bash
# Exercise the same analyzer and files as the web replay buttons.
set -euo pipefail
root=$(mktemp -d build/check-replay-XXXXXX)
analyze=./build/schedlens-analyze
"$analyze" report fixtures/example.jsonl --out "$root/fixture"
grep -q '"p95_ns": 300000,' "$root/fixture/summary.json"
grep -q '"switches": 1,' "$root/fixture/summary.json"
for mode in baseline nice19; do
    src="experiments/trials/r1-$mode"
    out="$root/$mode"
    "$analyze" report "$src/events.jsonl" --out "$out"
    cmp "$src/samples.csv" "$out/samples.csv"
    for key in n p50_ns p95_ns p99_ns matched drops; do
        grep -Fq "$(grep -m1 -F "\"$key\":" "$src/summary.json")" "$out/summary.json"
    done
    grep -q '"landmarks":' "$out/summary.json"
    grep -q '性能分析' "$out/report.html"
done
grep -q '"switches": 35,' "$root/nice19/summary.json"
grep -q '"wake_line": 148,' "$root/nice19/summary.json"
grep -q '"run_line": 216,' "$root/nice19/summary.json"
printf 'Replay checks passed. Results in %s\n' "$root"
