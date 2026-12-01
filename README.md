# SchedLens

SchedLens 在 Linux 上采集调度事件，计算线程从被唤醒到开始使用 CPU 的等待时间。项目使用 eBPF C 和 C++17。当前开发环境为 Ubuntu 24.04 / WSL2。

## 当前进度

第 2 阶段的收集器已在一次实测中采得 6,297 条调度事件，离线程序配出 2,155 组。当前源码已扩展到 3A.3，包含内核配对和 C++ 接收分支。新版收集器通过语法和类型检查。下一步是写 Makefile 并在自己的项目里验收新版实测。

| 文件 | 用途 |
| --- | --- |
| `sched.bpf.c` | 采集唤醒、切入、退出，在内核中生成配对记录 |
| `event.h` | 内核和收集器共用的记录格式 |
| `collector.cpp` | 从缓冲区读取并输出 JSONL |
| `wake_target.cpp` | 让测试线程反复睡眠和醒来 |
| `poc_pair.cpp` | 从 JSONL 中按线程编号独立重算延迟 |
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

## 提交方式

每完成一个小功能并通过当前步骤的检查，就提交该功能的相关文件。提交说明写清改动和验证方法。工程文件放在仓库中，编译产物以及本地采集输出分别位于 `build/` 和 `runs/`。

第三方 JSON 头文件及许可见 [vendor/nlohmann/LICENSE.MIT](vendor/nlohmann/LICENSE.MIT)。
