#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 3 || -z "$1" ]]; then
    printf 'Usage: bash study.sh NEW_ROOT [ROUNDS [CASE]]\n' >&2
    exit 2
fi
root=$1
rounds=${2:-5}
conditions=(baseline load wide nice10 nice19)
if [[ ! "$rounds" =~ ^([1-9]|10)$ ]]; then
    printf 'ROUNDS must be from 1 to 10.\n' >&2
    exit 2
fi
if (( $# == 3 )); then
    case "$3" in
        baseline|load|wide|nice10|nice19) conditions=("$3") ;;
        *) printf 'Unknown case: %s\n' "$3" >&2; exit 2 ;;
    esac
fi
if [[ ! -f run-one.sh || ! -x build/study-summary || ! -x build/schedlens-analyze ]]; then
    printf 'Run from the project directory after saving the files, running make, and compiling src/study-summary.cpp.\n' >&2
    exit 1
fi
if ! sudo -n -v; then
    printf 'Run sudo -v in this terminal first.\n' >&2
    exit 1
fi

mkdir -p -- "$(dirname -- "$root")"
mkdir -- "$root"
printf 'run\tcondition\tcommand_status\n' > "$root/status.tsv"
trap 'exit 130' INT
trap 'exit 143' TERM

size=${#conditions[@]}
for ((round = 1; round <= rounds; ++round)); do
    for ((offset = 0; offset < size; ++offset)); do
        index=$(( (round - 1 + offset) % size ))
        condition=${conditions[index]}
        name="r$round-$condition"
        run_dir="$root/$name"
        printf '\n[%s/%s] %s\n' "$round" "$rounds" "$condition"
        if bash run-one.sh "$condition" "$run_dir"; then
            status=ok
        else
            status=failed
        fi
        printf '%s\t%s\t%s\n' "$name" "$condition" "$status" >> "$root/status.tsv"
    done
done

./build/study-summary study "$root"
./build/schedlens-analyze compare "$root" --out "$root"
printf 'Compare: %s/comparison.html\n' "$root"
