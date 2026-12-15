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

build/sched.bpf.o: src/sched.bpf.c include/event.h build/vmlinux.h | build
	$(CC_BPF) -O2 -g -Wall -target bpf -Iinclude -Ibuild $(BPF_CFLAGS) -c $< -o $@

build/sched.skel.h: build/sched.bpf.o
	bpftool gen skeleton $< name sched_bpf > $@.tmp && mv -- $@.tmp $@

build/schedlens: src/collector.cpp include/event.h build/sched.skel.h
	$(CXX) -std=c++17 -Wall -Wextra -pthread -Iinclude -Ibuild $(BPF_CFLAGS) $< -o $@ $(BPF_LIBS)

build/schedlens-lab: src/lab.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor -pthread $< -o $@

build/schedlens-analyze: src/analyze.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor $< -o $@

.PHONY: examples
examples: build/hello build/delay build/poc-pair build/wake-target

build/hello: examples/hello.cpp | build
	$(CXX) -std=c++17 -Wall -Wextra $< -o $@

build/delay: examples/delay.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor $< -o $@

build/poc-pair: examples/poc_pair.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor $< -o $@

build/wake-target: examples/wake_target.cpp | build
	$(CXX) -std=c++17 -Wall -Wextra -pthread $< -o $@

.PHONY: web
web: all build/schedlens-web

build/schedlens-web: src/web-server.cpp include/scheduler.hpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -O2 -Wall -Wextra -Iinclude -Ivendor $< -o $@

.PHONY: classroom test-lesson
classroom: build/cross-check build/study-summary build/schedlens-analyze build/schedlens-web

build/test-lesson: tests/scheduler.cpp include/scheduler.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Iinclude $< -o $@

test-lesson: build/test-lesson
	./build/test-lesson

.PHONY: test-classroom
test-classroom: classroom test-lesson
	bash tests/check-replay.sh

build/cross-check: src/cross-check.cpp vendor/nlohmann/json.hpp | build
	$(CXX) -std=c++17 -Wall -Wextra -Ivendor $< -o $@

build/study-summary: src/study-summary.cpp vendor/nlohmann/json.hpp | build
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
	for trial in experiments/trials/r[1-5]-*; do \
	  ./build/schedlens-analyze report "$$trial/events.jsonl" --out "build/static-data/$${trial##*/}"; \
	done
	$(NODE) web/offline/export.cjs

test-static: static-site
	$(NODE) tests/trace.cjs
	$(NODE) tests/static-site.cjs
	$(NODE) tests/studio.cjs
