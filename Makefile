CC_BPF := clang
CXX := g++
BPF_CFLAGS = $(shell pkg-config --cflags libbpf)
BPF_LIBS = $(shell pkg-config --libs libbpf)

.PHONY: all
all: build/study-summary build/schedlens build/schedlens-lab build/schedlens-analyze

build:
	mkdir -p $@

build/vmlinux.h: /sys/kernel/btf/vmlinux | build
	bpftool btf dump file $< format c > $@.tmp && mv -- $@.tmp $@

build/sched.bpf.o: sched.bpf.c event.h build/vmlinux.h | build
	$(CC_BPF) -O2 -g -Wall -target bpf -Ibuild $(BPF_CFLAGS) -c $< -o $@

build/sched.skel.h: build/sched.bpf.o
	bpftool gen skeleton $< name sched_bpf > $@.tmp && mv -- $@.tmp $@

build/schedlens: collector.cpp event.h build/sched.skel.h
	$(CXX) -std=c++17 -Wall -Wextra -pthread -Ibuild $(BPF_CFLAGS) $< -o $@ $(BPF_LIBS)

build/schedlens-lab: lab.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor -pthread $< -o $@

build/schedlens-analyze: analyze.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor $< -o $@

.PHONY: web
web: all build/schedlens-web

build/schedlens-web: web-server.cpp scheduler.hpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -O2 -Wall -Wextra -Ivendor $< -o $@

.PHONY: classroom test-lesson
classroom: build/cross-check build/study-summary build/schedlens-analyze build/schedlens-web

build/test-lesson: tests/scheduler.cpp scheduler.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -I. $< -o $@

test-lesson: build/test-lesson
	./build/test-lesson

.PHONY: test-classroom
test-classroom: classroom test-lesson
	bash tests/check-replay.sh

build/cross-check: cross-check.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor $< -o $@

build/study-summary: study-summary.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor $< -o $@

.PHONY: test-evidence
test-evidence: test-classroom
	bash tests/check-evidence.sh

# WSL can also use Windows Node when the checkout is on a mounted drive.
NODE ?= $(shell command -v node >/dev/null && echo node || echo node.exe)
.PHONY: static-site test-static
static-site: build/schedlens-analyze
	@$(NODE) --version
	@set -e; mkdir -p build/static-data; \
	./build/schedlens-analyze report fixtures/example.jsonl --out build/static-data/fixture; \
	for trial in experiments/r[1-5]-*; do \
	  ./build/schedlens-analyze report "$$trial/events.jsonl" --out "build/static-data/$${trial##*/}"; \
	done
	$(NODE) web/offline/export.cjs

test-static: static-site
	$(NODE) tests/trace.cjs
	$(NODE) tests/static-site.cjs
	$(NODE) tests/studio.cjs
