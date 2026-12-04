# SchedLens

SchedLens 在 Linux 上采集调度事件，计算线程从被唤醒到开始使用 CPU 的等待时间。项目使用 eBPF C 和 C++17。当前开发环境为 Ubuntu 24.04 / WSL2。

## 当前进度

4A 至 4C 已验收。当前版本支持内核配对、指定线程采集、迁移观测，以及 CPU 竞争、亲和性和 nice 对照。分析器输出逐条样本、分位数和每颗 CPU 的样本数量。

| 文件 | 用途 |
| --- | --- |
| `sched.bpf.c` | 采集唤醒、切入、迁移、退出，在内核中生成配对记录 |
| `event.h` | 内核和收集器共用的记录格式 |
| `collector.cpp` | 从缓冲区读取并输出 JSONL |
| `wake_target.cpp` | 让测试线程反复睡眠和醒来 |
| `poc_pair.cpp` | 从 JSONL 中按线程编号独立重算延迟 |
| `analyze.cpp` | 按实验窗口分析原始事件，生成 `samples.csv` 和 `summary.json` |
| `lab.cpp` | 运行同核竞争、CPU 亲和性和 nice 对照的实验负载 |
| `hello.cpp`、`delay.cpp` | 起步练习，`delay.cpp` 保留为过程稿 |
| `fixtures/` | 可公开复现的教学数据 |

## 跑教学样例

在 Ubuntu 中进入仓库目录，使用 g++ 构建离线配对程序。

```bash
mkdir -p build
g++ -std=c++17 -O2 -Wall -Wextra -Ivendor poc_pair.cpp -o build/poc-pair
./build/poc-pair fixtures/example.jsonl
```

预期结果如下。线程 1001 的两个时间点位于原文件第 2、5 行。

```text
tid=1001 wake_line=2 switch_line=5 delay_us=300
```

真实采集另需 Clang、bpftool、pkg-config、libbpf 开发包、内核 BTF 和挂载观测点的权限。

## 4C 的 nice 对照实验

三轮均在同一颗 CPU 上运行目标和两条竞争线程。目标睡眠周期为 20 ms，设定时长为 4 秒。竞争线程的实际 nice 均为 0，目标实际 nice 在 `load`、`nice10`、`nice19` 分别为 0、10、19。

在 Ubuntu 的仓库目录构建三个程序。

```bash
mkdir -p build runs &&
make build/schedlens &&
g++ -std=c++17 -Wall -Wextra -Ivendor -pthread lab.cpp -o build/schedlens-lab &&
g++ -std=c++17 -Wall -Wextra -Ivendor analyze.cpp -o build/schedlens-analyze
```

打开两个 Ubuntu 终端，两边都进入仓库目录。先在窗口 A 执行 `sudo -v`。在窗口 B 启动本轮负载，出现 `target_tid` 后保持等待。

```bash
condition=load
run_dir="runs/check-nice-$condition"
mkdir -- "$run_dir" &&
./build/schedlens-lab --case "$condition" --seconds 4 --out "$run_dir"
```

在 A 使用相同的条件名，读取本轮配置里的 TID 并启动采集。A 打印 `attached` 后马上切回 B 按 Enter。

```bash
condition=load
run_dir="runs/check-nice-$condition"
target_tid=$(sed -nE 's/^[[:space:]]*"target_tid":[[:space:]]*([0-9]+),?[[:space:]]*$/\1/p' "$run_dir/config.json")
[[ "$target_tid" =~ ^[1-9][0-9]*$ ]] &&
sudo ./build/schedlens --tid "$target_tid" --seconds 10 \
  > "$run_dir/events.partial" 2> >(tee "$run_dir/collector.log" >&2)
collector_status=$?
```

两边都结束后，在同一个 A 窗口核对采集完成，再生成分析文件。将两个窗口的 `condition` 分别改为 `nice10` 和 `nice19`，依次重复上述流程。每轮使用新的目录。

```bash
[[ "$collector_status" == 0 ]] &&
tail -n 1 "$run_dir/events.partial" | grep -F '"target_exited":true' &&
grep '"window_end_ns"' "$run_dir/config.json" &&
mv -- "$run_dir/events.partial" "$run_dir/events.jsonl" &&
./build/schedlens-analyze stats "$run_dir/events.jsonl" --out "$run_dir"
```

从 `config.json` 核对目标与竞争线程的实际 nice 和 CPU。用 `samples.csv` 中的 `wake_line`、`switch_line` 找回 `events.jsonl` 的两条记录，切入时间减唤醒时间应等于 `delay_ns`。在 `summary.json` 比较有效样本数、P95 和丢失数。

一次 Ubuntu 24.04 / WSL2 对照的验收摘要如下。每轮有效样本都与内核配对记录一致，丢失数为 0。

| 条件 | 实际目标 nice | 有效样本 | P95（µs） |
| --- | ---: | ---: | ---: |
| `load` | 0 | 199 | 6.125 |
| `nice10` | 10 | 192 | 3943.455 |
| `nice19` | 19 | 160 | 11936.886 |

### 4C.3 从样本表复核原始事件

重新跑完 `nice19` 后，读取 CSV 第一条样本的 `wake_line` 和 `switch_line`，再按行号打印原始事件。如果运行时换了输出目录，先更新 `run_dir`。

```bash
run_dir=runs/check-nice-nice19
IFS=, read -r tid wake_line switch_line wake_ns run_ns run_cpu delay_ns < <(sed -n '2p' "$run_dir/samples.csv") &&
printf 'tid=%s wake_line=%s switch_line=%s delay_ns=%s\n' "$tid" "$wake_line" "$switch_line" "$delay_ns" &&
sed -n "${wake_line}p;${switch_line}p" "$run_dir/events.jsonl"
```

验收时，原始唤醒记录的 `tid` 与切入记录的 `next` 应相同。用原始切入时间减原始唤醒时间，结果应和 CSV 的 `delay_ns` 一致。

本次实测的第一条样本指向原始第 8、52 行，两条记录的内核 TID 均为 1057。切入时间 1,369,624,017,063 ns 减去唤醒时间 1,369,526,300,540 ns，得到 97,716,523 ns，与 CSV 一致。整轮 P95 则来自 160 条有效样本，见上表。

## 提交方式

每完成一个小功能并通过当前步骤的检查，就提交该功能的相关文件。提交说明写清改动和验证方法。工程文件放在仓库中，编译产物以及本地采集输出分别位于 `build/` 和 `runs/`。

第三方 JSON 头文件及许可见 [vendor/nlohmann/LICENSE.MIT](vendor/nlohmann/LICENSE.MIT)。
