# proj64 · SchedLens

**参赛选题 · proj64**

**作品主题 · 基于 eBPF 的 Linux 进程调度行为可观测与延迟归因教学实验平台**

本作品围绕操作系统课程的线程调度，提供真实内核事件观测、延迟复算、受控对照实验和本机网页展示。 [华北区域赛官方页面](https://course.educg.net/pages/contest/contest.jsp?contestCID=0&contestID=0lrg4Bx0dd0&my=false)

- [系统设计与实现报告](docs/design-report.md) · [章节与验收证据对照](docs/coverage.md)
- [打开网页与课堂演示](#网页观测)
- [教学实验指导](docs/lab-guide.md)
- [实验证据与复核方法](experiments/README.md)

SchedLens 在 Linux 上采集调度事件，计算线程从被唤醒到开始使用 CPU 的等待时间。项目使用 eBPF C 和 C++17。当前开发环境为 Ubuntu 24.04 / WSL2。

**课堂演示**　同一个紧急任务 B，在抢占式调度下到达即运行，非抢占时需要多等 4 格。下图采用单 CPU 教学模型。真实 Linux 线程的唤醒延迟可以在观测台中另外采集、复算和比较。

![抢占式优先级的时间线、就绪队列及等待时间](docs/screenshots/priority.png)

## 实验进度

真实内核实验从 **2B.2** 开始。先确认 Linux 内核的唤醒事件能稳定写入文件，再验证唤醒和切入能正确配对。从 4A 开始固定负载条件做调度对照，最后用多轮重复、独立工具和开关采集实验核对结果。

| 阶段 | 做了什么 | 验收结果 |
| --- | --- | --- |
| 2B.2 首次真实采集 | 挂载 `sched_wakeup`，采集 12 秒并写入 JSONL | 1,925 条真实唤醒记录均带 TID、CPU 和纳秒时间戳，写入失败 0。 |
| 2B.3–2C 同次采集与配对 | 增加 `sched_switch`，用相同 TID 把唤醒与切入配起来 | 6,297 条原始事件得到 2,155 组配对。TID 2432 的第 2、3 行手算为 4,176 ns。 |
| 3A–3C 内核配对与离线复核 | 内核先配对，用户态按指定线程保存并独立重算 | 指定线程实测 200 组，内核与离线逐组一致。P50 为 19.180 µs，P95 为 37.097 µs。 |
| 4A–4C 调度对照 | 分别改变同核竞争、目标 CPU 亲和性、目标 nice | 三组对照均通过采集核对。4C 的 nice 对照及原始行号见下方实验记录。 |
| 5A–5C 报告与一键实验 | 生成单轮 HTML、多轮对比，并用脚本串起负载、采集和分析 | 一键 baseline 得到 197 组有效配对，采集丢失 0，P95 为 34.751 µs。 |
| 6A 多轮复测 | 对 baseline、load、wide、nice10、nice19 分别重复试验 | 正式批次共 25 轮，4,769 组配对均与内核一致，采集丢失 0。 |
| 6B–6C 交叉核验与采集开销 | 用 `trace-cmd` 核对同一对事件，并以相同负载做开关对照 | 192 组延迟绝对差 P50 为 2,066 ns。开关各有三轮合格，本次未观察到稳定的吞吐下降。 |

Git 中的首个快照收录了 2B.2 到 3A.3 的原型演进，后续实验有独立提交。 [首个快照 `3ee0b94`](https://github.com/DF-huge/SchedLens/commit/3ee0b94)

## 主要文件

| 文件 | 用途 |
| --- | --- |
| `sched.bpf.c` | 采集唤醒、切入、迁移、退出，在内核中生成配对记录 |
| `event.h` | 内核和收集器共用的记录格式 |
| `collector.cpp` | 从缓冲区读取并输出 JSONL |
| `wake_target.cpp` | 让测试线程反复睡眠和醒来 |
| `poc_pair.cpp` | 从 JSONL 中按线程编号独立重算延迟 |
| `analyze.cpp` | 按实验窗口分析原始事件，生成样本 CSV、统计 JSON 和 HTML 报告 |
| `run-one.sh` | 协调负载、收集器和分析器，运行一次实验，可用开关采集模式 |
| `study.sh`、`study-summary.cpp` | 组织多轮试验，核对采集质量并汇总对照结果 |
| [scheduler.hpp](scheduler.hpp) | 单 CPU 模拟器，支持先来先服务、时间片轮转和两种优先级算法 |
| [web-server.cpp](web-server.cpp) | 本机 HTTP 服务、实测回放、实验启动与调度计算接口 |
| [web/](web/) | studio.html 与 studio.css 组织页面，studio.js 控制回放，trace.js 关联事件，analysis.js 统计并导出报告，workshop.js 管理算法与教学任务，offline/ 构建静态版 |
| [tests/](tests/) | 调度顺序、边界条件、25 轮复算、独立工具核验及负载检查 |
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

## 6A 五种条件重复实验

先在 Ubuntu 项目目录构建程序。小规模试跑通过后再执行完整批次。命令中的输出目录需要是新目录。

```bash
make &&
g++ -std=c++17 -O2 -Wall -Wextra -Ivendor study-summary.cpp -o build/study-summary &&
sudo -v &&
bash study.sh runs/study-smoke-01 1 baseline
```

试跑的 `quality.tsv` 中，baseline 为 `include` 后，再运行正式批次。

```bash
sudo -v && bash study.sh runs/study-01
cat runs/study-01/study-summary.csv
```

`status.tsv` 记录单轮命令是否成功，`quality.tsv` 记录是否纳入统计。通过条件包括配置窗口有效、样本数大于零、采集零丢失、内核配对与离线配对一致。`study-summary.csv` 汇总合格轮次，`comparison.html` 提供逐轮浏览。每轮目录保留配置、原始事件和报告。

2026-12-06 在 Ubuntu 24.04 / WSL2 上的正式批次有 25 轮，每种条件 5 轮。每轮设定运行 4 秒，睡眠周期 20 ms。逐轮核对到 4,769 组配对，全部与内核记录一致，采集丢失总数为 0。

| 条件 | 有效轮次 | 样本总数 | 各轮 P95 的中位值（µs） | 各轮 P95 范围（µs） |
| --- | ---: | ---: | ---: | ---: |
| baseline | 5 | 986 | 40.822 | 35.159–42.582 |
| load | 5 | 995 | 4.661 | 4.513–5.067 |
| wide | 5 | 995 | 13.583 | 13.329–14.522 |
| nice10 | 5 | 969 | 3,935.186 | 3,931.965–3,952.569 |
| nice19 | 5 | 824 | 4,550.098 | 3,994.983–5,582.370 |

`baseline`、`load`、`nice10` 和 `nice19` 的目标线程绑在 CPU 0，`wide` 允许目标线程在 CPU 0、1 上运行。`baseline` 无竞争线程，其余条件有两条竞争线程。`load` 和 `wide` 的目标实际 nice 为 0。结果反映本次配置下的测量，`load` 的 P95 低于 `baseline` 的原因仍需用独立的运行证据核对。

样本可从 CSV 追到原始事件。`runs/study-01/r1-baseline/samples.csv` 第一条样本指向原始第 23、24 行，两条记录对应 TID 1357，切入减去唤醒为 10,309 ns。

## 6B 独立核对同一次唤醒和切入

2026-12-07 在 Ubuntu 24.04 / WSL2 中，用 `trace-cmd 3.2.0` 和 SchedLens 同时观测一次 baseline。窗口 A 启动时长为 25 秒的录制，随后在窗口 B 立即运行 `bash run-one.sh baseline runs/cross-schedlens`。等待两边结束，再在 A 将录制转换成文本。以下目录名需尚未使用。

```bash
mkdir -p runs && mkdir -- runs/cross-trace &&
sudo trace-cmd record -C mono -o "$PWD/runs/cross-trace/trace.dat" \
    -e sched:sched_wakeup -e sched:sched_switch sleep 25
```

```bash
sudo trace-cmd report -t -R -i runs/cross-trace/trace.dat > runs/cross-trace/trace.txt
trace-cmd dump -i runs/cross-trace/trace.dat --clock
```

录制文件显示 `[mono]`。SchedLens 使用 `bpf_ktime_get_ns()` 记录纳秒。本轮有 192 组有效配对，采集丢失数为 0。以下取 `runs/cross-schedlens/samples.csv` 第 2 行，核对同一线程 TID 910 在 CPU 0 上的两个事件。

| 工具与原始文件 | 唤醒行号与时间 | 切入行号与时间 | 切入减唤醒（ns） |
| --- | --- | --- | ---: |
| SchedLens `runs/cross-schedlens/events.jsonl` | 20，106,348,876,449 ns | 21，106,348,892,171 ns | 15,722 |
| `trace-cmd` `runs/cross-trace/trace.txt` | 5603，106.348874589 s | 5604，106.348891491 s | 16,902 |

先在同一份文件内用切入减去唤醒，统一换成纳秒后再比较。`trace-cmd` 的唤醒行含 `pid=910`，切入行含 `next_pid=910`，两行与 SchedLens 原始记录的 CPU、事件次序及时间位置吻合。使用 6A 编译出的工具可复算这一对。

```bash
./build/study-summary trace 106.348874589 106.348891491 15722
```

本样本 `trace-cmd` 的延迟比 SchedLens 多 1,180 ns（1.180 µs）。使用 [cross-check.cpp](cross-check.cpp) 核对整轮后，192 组均唯一对齐，绝对差 P95 为 3,969 ns。[逐对核验方法](experiments/README.md#独立工具交叉核验)

## 6C 开关采集的吞吐对照

2026-12-07 在 Ubuntu 24.04 / WSL2 中使用同一个 baseline。六轮的目标都绑定 CPU 0，实际 nice 为 0，设定运行 4 秒，睡眠周期 20 ms，竞争线程数为 0。先关后开、再开后关、最后关后开。使用下列命令复现时，选择尚未使用的输出目录。

```bash
sudo -v &&
bash run-one.sh baseline runs/overhead-01/off-01 --without-collector &&
bash run-one.sh baseline runs/overhead-01/on-01 &&
bash run-one.sh baseline runs/overhead-01/on-02 &&
bash run-one.sh baseline runs/overhead-01/off-02 --without-collector &&
bash run-one.sh baseline runs/overhead-01/off-03 --without-collector &&
bash run-one.sh baseline runs/overhead-01/on-03 &&
./build/study-summary overhead runs/overhead-01
```

`overhead.csv` 记录各轮实测工作量、用时和纳入判定。`overhead-summary.csv` 汇总合格轮次的吞吐中位值与范围。吞吐等于 `work_units / wall_seconds`。例如 `off-03` 完成 197 个工作单位，实测 4.014935281 秒，吞吐约为 49.067 工作单位/秒。

| 采集 | 有效轮次 | 吞吐中位值（工作单位/秒） | 吞吐范围（工作单位/秒） |
| --- | ---: | ---: | ---: |
| 关闭 | 3 | 49.067 | 48.366–49.160 |
| 开启 | 3 | 49.076 | 47.671–49.150 |

六轮全部纳入。三次开启采集共 588 组有效配对，均与内核记录一致，采集丢失总数为 0。开启组的吞吐中位值比关闭组高约 0.009 工作单位/秒（0.0185%）。两组范围重叠，本次三轮对照未观察到稳定的吞吐下降。

## 网页观测

### 先用存档和模拟器上课

在 Ubuntu 仓库根目录打开终端。需要 g++、Make、Bash 和常用命令行工具。以下模式可以离线使用，无需 sudo、内核探针或额外的前端构建工具。

```bash
make test-evidence && ./build/schedlens-web
```

在浏览器打开 [本机观测台](http://127.0.0.1:8765/)。首次编译后，终端会显示算法测试和回放测试结果。保持终端开启。

1. 首页自动回放 TID 1448 等待的 122.068944 ms，默认约 15 秒播放完。系统开启减少动态效果时点「播放」。用「下一个」逐次检查 35 次中间切换，展开原始记录核对第 148 和 216 行。[查看回放截图](docs/screenshots/observation.png)
2. 在「调度观测」选择第 1 至 5 轮及条件，或点「教学样例」复核 300 µs。选择 P95、P99 或最长等待，轨道和原始行号会同步切换。在轨道上拖动放大，按住 Shift 拖动平移，点倍率复位。下载分析报告可离线查看单轮配置、样本质量和最长等待的证据。
3. 「性能分析」默认比较基线和同核竞争。上图比较各轮分位数的中位数。下面的游标只看 B 组指定轮次。第 1 轮同核竞争的 P95 排第 190，P99 排第 198。点「追溯该样本」回到观测台。分布图合并五轮样本，散点图每轮一个点。
4. 「算法实验室」用同一批任务同步推演四种策略。选「紧急任务抢占」，点「下一步」观察任务 B。可编辑 1 至 8 项任务、时间片并保存配置。模拟时间格不能代替 Linux 实测的微秒。
5. 「教学实验」先填预测，进入指定页面操作，再用顶部导航返回验证并下载学习记录。刷新前请先下载。右上角「经典版」保留原观测台、实测比较和四道基础练习。

### 导出可直接打开的静态版

在仓库根目录安装好 Node.js、g++、Make 后执行 `make static-site`。双击 `build/static-site/index.html`，或将 **build/static-site 整个目录的内容** 作为静态网站发布，入口为 index.html。构建时会逐轮校验 25 份实测 CSV。浏览器无需外部 CDN，静态版只回放存档和教学样例，无法启动内核采集。部署前确认要公开的内容包括实验线程号、相对时间和原始调度记录。

可执行 `node tests/trace.cjs` 检查样本关联与算法。在 Node 可加载 Playwright 且已安装 Chromium 的环境执行 `make test-static`，也可通过 BROWSER_PATH 指定浏览器。服务运行时，另开终端执行 `node tests/studio.cjs http://127.0.0.1:8765/` 可验证本机页面的回放交互。浏览器测试不启动特权采集。

![调度延迟的实测对照](docs/screenshots/comparison.png)

### 在自己的 Linux 环境采集

先用 Ctrl+C 停止上面的服务。在同一 Ubuntu 终端依次运行以下命令。

```bash
make web
sudo -v
./build/schedlens-web
```

在 Windows 浏览器打开 [本机观测页面](http://127.0.0.1:8765/)。进入「调度观测」后点「本机采集」，选择待采集条件，点「开始真实采集」。在新结果就绪前，页面保留原数据并显示采集进度。完成后可下载分析报告、事件 JSONL 和配对 CSV。每轮文件写入独立的 `runs/web-…/result`。

服务只监听本机回环地址。真实采集需要在启动服务的同一个 Ubuntu 终端完成 `sudo -v`，服务本身使用普通用户启动。如果授权过期，按 `Ctrl+C` 停止服务，再执行上面的后两行。教学样例可以直接运行。如果 8765 被占用，可改用 `./build/schedlens-web 8766`，浏览器地址也换成 8766。

**主动迁移专项**　在本机采集下选择「主动跨核迁移」可让线程交替更改绑核。查看负载改绑、内核迁移事件与切入 CPU 三类证据。该专项单独运行，保留原有的五条件对照。新版实时实验还记录各线程的 CPU 用时。旧存档未采集该项。

## 提交方式

每完成一个小功能并通过当前步骤的检查，就提交该功能的相关文件。提交说明写清改动和验证方法。工程文件放在仓库中，编译产物以及本地采集输出分别位于 `build/` 和 `runs/`。

第三方 JSON 头文件及许可见 [vendor/nlohmann/LICENSE.MIT](vendor/nlohmann/LICENSE.MIT)。
