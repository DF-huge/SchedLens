# 实验证据与复核方法

以下数据来自 Ubuntu 24.04 / WSL2 的真实采集。人工构造的教学输入单独保存在 [fixtures/](../fixtures/)。

| 材料 | 内容 |
| --- | --- |
| [正式批次逐轮数据](repetitions/trials.csv) | 五种条件各五轮，列出样本数、分位数、丢失及内核匹配数 |
| [正式批次汇总](repetitions/summary.csv) | 各轮 P95 的中位值和范围，单位 ns。额外一轮 baseline 补测独立于这张表 |
| [baseline 原始事件](r1-baseline/events.jsonl) · [样本](r1-baseline/samples.csv) · [统计](r1-baseline/summary.json) | 第一轮无竞争实验，198 组配对，P95 为 35,159 ns |
| [nice19 原始事件](r1-nice19/events.jsonl) · [样本](r1-nice19/samples.csv) · [统计](r1-nice19/summary.json) | 第一轮同核竞争下 nice 为 19 的实验，164 组配对，P95 为 3,994,983 ns |
| [采集开关逐轮数据](overhead/overhead.csv) · [吞吐汇总](overhead/overhead-summary.csv) | 开启与关闭各三轮，单位为工作单位/秒 |

## 从原始事件复算

从仓库根目录运行。分析器读取原始事件同目录的 `config.json`，使用对应测量窗口。

```bash
make build/schedlens-analyze
./build/schedlens-analyze report experiments/r1-baseline/events.jsonl --out runs/check-evidence-baseline
./build/schedlens-analyze report experiments/r1-nice19/events.jsonl --out runs/check-evidence-nice19
```

baseline 的第一条样本对应原始第 23、24 行，TID 为 1357，等待时间为 10,309 ns。可按下列命令打印原始两行，再自己相减。

```bash
sed -n '23,24p' experiments/r1-baseline/events.jsonl
```

## 独立工具交叉核验

同一轮 baseline 中，两个工具在 CPU 0 上观测到 TID 910 的同一对唤醒和切入事件。这里只保留相关两行，各文件名标注原始行号。

| 来源 | 唤醒 | 切入 | 延迟 |
| --- | ---: | ---: | ---: |
| [SchedLens](cross-check/schedlens-lines-20-21.jsonl) | 106,348,876,449 ns | 106,348,892,171 ns | 15,722 ns |
| [trace-cmd](cross-check/trace-cmd-lines-5603-5604.txt) | 106.348874589 s | 106.348891491 s | 16,902 ns |

两个工具的读数相差 1,180 ns。完整复现方法见 [主 README](../README.md#6b-独立核对同一次唤醒和切入)。
