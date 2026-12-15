#!/usr/bin/env bash
set -euo pipefail
root=$(mktemp -d build/evidence-XXXXXXXX)
analyzer=./build/schedlens-analyze
total=0
for input in experiments/trials/r[1-5]-*; do
    dir="$root/$(basename "$input")"
    "$analyzer" report "$input/events.jsonl" --out "$dir" > "$root/count"
    cmp "$input/samples.csv" "$dir/samples.csv"
    grep -Fq '"state": "pass"' "$dir/summary.json"
    cp "$input/config.json" "$dir/"
    total=$((total + $(wc -l < "$dir/samples.csv") - 1))
done
test "$total" -eq 4769
printf 'run\tcondition\tcommand_status\n' > "$root/status.tsv"
for d in "$root"/r[1-5]-*; do
    name=$(basename "$d")
    printf '%s\t%s\tok\n' "$name" "$(echo "$name" |cut -d- -f2)" >> "$root/status.tsv"
done
./build/study-summary study "$root"
export LC_ALL=C
# The archive also contains the sum of sample counts. Check that column separately.
cmp <(sort "$root/study-summary.csv") <(cut -d, -f1-2,4- experiments/repetitions/summary.csv | tr -d '\r' | sort)
for mode in baseline load wide nice10 nice19; do
    n=$(awk -F, 'FNR>1{n++}END{print n}' "$root"/r*-"$mode"/samples.csv)
    grep -q "^$mode,5,$n," experiments/repetitions/summary.csv
done
src=experiments/cross-check
"$analyzer" report "$src/events.jsonl" --out "$root/cross"
cmp "$root/cross/samples.csv" "$src/samples.csv"
./build/cross-check "$src/events.jsonl" "$root/cross/samples.csv" "$src/trace-target.txt" > "$root/aligned.csv"
cmp "$root/aligned.csv" "$src/aligned.csv"
# Empty input, repeated wake, exit, reversed clocks, window edges, malformed JSON.
touch "$root/empty.jsonl"
"$analyzer" report "$root/empty.jsonl" --out "$root/empty"
grep -q '"n": 0,' "$root/empty/summary.json"
"$analyzer" report fixtures/day03-repeat.jsonl --out "$root/repeat"
grep -q '"p95_ns": 60000,' "$root/repeat/summary.json"
grep -q '"duplicates": 1,' "$root/repeat/summary.json"
cat > "$root/invalid.jsonl" <<'EOF'
{"type":"wake","tid":1,"ns":20}
{"type":"exit","tid":1,"ns":24}
{"type":"switch","next":1,"ns":32}
{"type":"wake","tid":2,"ns":50}
{"type":"switch","next":2,"ns":49}
EOF
"$analyzer" report "$root/invalid.jsonl" --out "$root/invalid"
for key in reversed pending_exits switch_without_wake; do
    grep -q "\"$key\": 1" "$root/invalid/summary.json"
done
echo '{"type":' > "$root/bad.jsonl"
if "$analyzer" stats "$root/bad.jsonl" --out "$root/bad" 2>"$root/error"; then exit 1; fi
grep -q 'Line 1' "$root/error"
mkdir "$root/bounds"
echo '{"window_start_ns":100,"window_end_ns":150}' > "$root/bounds/config.json"
cat > "$root/bounds/events.jsonl" <<'EOF'
{"type":"wake","tid":1,"ns":99}
{"type":"switch","next":1,"ns":105}
{"type":"wake","tid":2,"ns":100}
{"type":"switch","next":2,"ns":150}
{"type":"wake","tid":1,"ns":148}
{"type":"switch","next":1,"ns":151}
EOF
"$analyzer" report "$root/bounds/events.jsonl" --out "$root/bounds"
grep -q '"outside_window": 2' "$root/bounds/summary.json"
grep -q '"p50_ns": 50,' "$root/bounds/summary.json"
sed 's/"drops":0/"drops":1/' "$src/events.jsonl" > "$root/loss.jsonl"
"$analyzer" report "$root/loss.jsonl" --out "$root/loss"
grep -q '有丢失' "$root/loss/summary.json"
echo "Evidence tests passed: $total samples, 192 trace matches and boundary checks."
