# Linux 调度教学实验指导

适合学过进程、线程和 CPU 调度概念的学生。建议先用仓库现成数据验证算法，再执行自己的对照实验。环境依赖与构建命令见 [README](../README.md)。

## 实验一 · 用两条事件复算等待时间

在仓库根目录运行下列命令。`mkdir -p build` 创建编译输出目录，第二行只编译离线分析器。

```bash
mkdir -p build
make build/schedlens-analyze
./build/schedlens-analyze report fixtures/example.jsonl --out runs/lab-fixture
```

打开 `runs/lab-fixture/report.html`。在原始文件第 2 行找到 TID 1001 的唤醒，在第 5 行找到 `next` 为 1001 的切入。两个时间相差 300,000 ns，即 300 µs。使用真实样本时，从 `samples.csv` 的 `wake_line` 和 `switch_line` 回到 `events.jsonl`，用同样的方法计算。 [已保存的样本](../experiments/r1-baseline/samples.csv)

## 实验二 · 同核竞争、亲和性与 nice

先构建并刷新 sudo 权限，再按需要依次运行下列命令。每次执行需要新的输出目录。

```bash
make
sudo -v
bash run-one.sh baseline runs/lab-baseline
bash run-one.sh load runs/lab-load
bash run-one.sh wide runs/lab-wide
bash run-one.sh nice10 runs/lab-nice10
bash run-one.sh nice19 runs/lab-nice19
```

| 对照 | 改变的变量 | 查看什么 |
| --- | --- | --- |
| baseline 与 load | 在目标所在 CPU 上增加两条竞争线程 | 配置中的竞争线程数、P95 |
| load 与 wide | 放宽目标线程的 CPU 亲和性 | 配置中的允许 CPU、统计里的实际切入 CPU |
| load、nice10 与 nice19 | 目标线程实际 nice | 实际 nice、样本数、P95 与 P99 |

每轮先检查 `summary.json` 的采集丢失和配对一致性，再比较延迟。要看结果是否稳定，可按 [README](../README.md#6a-五种条件重复实验) 做五轮重复，并记录各轮 P95 的范围。

## 实验三 · 用网页讲解一条真实样本

按 [网页观测](../README.md#网页观测) 启动本机服务。先运行教学样例，再选择 baseline 并开始真实观测。点选一条时间线，记录唤醒与切入的纳秒时间、TID、运行 CPU 和计算出的微秒值。打开完整报告，检查同轮有效样本数、丢失和分布。

## 实验记录模板

| 环境、条件和重复轮次 | 改变的变量与保持的条件 | 有效样本数、丢失、P95 | 证据路径 |
| --- | --- | --- | --- |
| 记录本次实验 | 从 config.json 核对实际值 | 从 summary.json 记录数值和单位 | 指向原始事件、样本表和报告 |

讨论题

1. `sched_wakeup` 与 `sched_switch` 分别说明线程状态发生了什么变化？
2. CPU 亲和性规定允许在哪些 CPU 运行。用什么字段确定线程实际在哪颗 CPU 上切入？
3. 这批实测中 load 的 P95 小于 baseline。还需要采集什么信息才能解释该差异？
