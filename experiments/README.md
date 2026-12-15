# 实验证据与复核方法

以下数据来自 Ubuntu 24.04 / WSL2 的真实采集。人工构造的教学输入单独保存在 [fixtures/](../fixtures/)。

| 材料 | 内容 |
| --- | --- |
| [正式批次逐轮数据](repetitions/trials.csv) | 五种条件各五轮，列出样本数、分位数、丢失及内核匹配数 |
| [正式批次汇总](repetitions/summary.csv) | 各轮 P95 的中位值和范围，单位 ns。额外一轮 baseline 补测独立于这张表 |
| [baseline 原始事件](trials/r1-baseline/events.jsonl) · [样本](trials/r1-baseline/samples.csv) · [统计](trials/r1-baseline/summary.json) | 第一轮无竞争实验，198 组配对，P95 为 35,159 ns |
| [nice19 原始事件](trials/r1-nice19/events.jsonl) · [样本](trials/r1-nice19/samples.csv) · [统计](trials/r1-nice19/summary.json) | 第一轮同核竞争下 nice 为 19 的实验，164 组配对，P95 为 3,994,983 ns |
| [采集开关逐轮数据](overhead/overhead.csv) · [吞吐汇总](overhead/overhead-summary.csv) | 开启与关闭各三轮，单位为工作单位/秒 |

## 复核全批次

[核验表](repetitions/audit.csv)逐行列出 25 轮的统计、CPU 分布和质量计数。每一行的 run 对应[trials/](trials/) 下的同名文件夹，内含 config.json、events.jsonl 和 samples.csv。执行 `make test-evidence` 逐轮复算并比较样本表、汇总和跨工具对齐结果。此步骤无需 sudo。

[负载端核验记录](workload-check/)来自另一次关闭采集器的检查，含主动迁移和各线程执行用时。复测命令为 `bash tests/check-workload.sh`，需至少两颗可用 CPU。该组不能用来推断内核迁移事件数。

## 从原始事件复算

从仓库根目录运行。分析器读取原始事件同目录的 `config.json`，使用对应测量窗口。

```bash
make build/schedlens-analyze
./build/schedlens-analyze report experiments/trials/r1-baseline/events.jsonl --out runs/check-evidence-baseline
./build/schedlens-analyze report experiments/trials/r1-nice19/events.jsonl --out runs/check-evidence-nice19
```

baseline 的第一条样本对应原始第 23、24 行，TID 为 1357，等待时间为 10,309 ns。可按下列命令打印原始两行，再自己相减。

```bash
sed -n '23,24p' experiments/trials/r1-baseline/events.jsonl
```

## 独立工具交叉核验

同一轮 baseline 中，两个工具在 CPU 0 上观测到 TID 910 的同一对唤醒和切入事件。下表为首对读数，节选文件名标注原始行号。

| 来源 | 唤醒 | 切入 | 延迟 |
| --- | ---: | ---: | ---: |
| [SchedLens](cross-check/schedlens-lines-20-21.jsonl) | 106,348,876,449 ns | 106,348,892,171 ns | 15,722 ns |
| [trace-cmd](cross-check/trace-cmd-lines-5603-5604.txt) | 106.348874589 s | 106.348891491 s | 16,902 ns |

两个工具的读数相差 1,180 ns。完整复现方法见 [详细实验记录](../docs/experiment-log.md#6b-独立核对同一次唤醒和切入)。

整轮的 [目标事件节选](cross-check/trace-target.txt) 保留原始行号、CPU、时间及相关 TID，不含无关任务名。用下列命令重建 [192 组对齐表](cross-check/aligned.csv)，最后一行无输出且退出状态为 0 表示完全一致。

```bash
make build/cross-check &&
d=experiments/cross-check &&
./build/cross-check "$d/events.jsonl" "$d/samples.csv" "$d/trace-target.txt" > build/aligned.csv &&
cmp "$d/aligned.csv" build/aligned.csv
```

两端 CPU 相同且各自时刻相差不超过 100 µs 才能成为候选，还要双方唯一。abs_diff_ns 是两工具各自计算延迟后的绝对差，max_offset_ns 是起点、终点时间差绝对值中较大的一项。
