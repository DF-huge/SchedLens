# proj64 · SchedLens

**参赛选题 · proj64**

**作品主题 · 基于 eBPF 的 Linux 进程调度行为可观测与延迟归因教学实验平台**

本作品围绕操作系统课程的线程调度，提供真实内核事件观测、延迟复算、受控对照实验和本机网页展示。 [华北区域赛官方页面](https://course.educg.net/pages/contest/contest.jsp?contestCID=0&contestID=0lrg4Bx0dd0&my=false)

- [系统设计与实现报告](docs/design-report.md) · [章节与验收证据对照](docs/coverage.md)
- [打开网页与课堂演示](#网页观测) · [仓库结构](#仓库结构)
- [教学实验指导](docs/lab-guide.md)
- [实验证据与复核方法](experiments/README.md) · [详细实验记录](docs/experiment-log.md)

第 1 轮 nice 19 实验中，线程 1448 从唤醒到切入等待了 122.068944 ms。首页用 15 秒回放这段等待。可对照[原始记录](experiments/trials/r1-nice19/events.jsonl)第 148 和 216 行，核对期间的 35 次切换。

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

## 仓库结构

| 目录 | 内容 | 建议先看 |
| --- | --- | --- |
| [src/](src/) | 内核探针、用户态收集器、受控负载、分析器和本机服务 | [采集](src/sched.bpf.c) → [保存](src/collector.cpp) → [复算](src/analyze.cpp) |
| [include/](include/) | 共享事件结构、单 CPU 教学算法 | [事件字段](include/event.h) · [四种算法](include/scheduler.hpp) |
| [web/](web/) | 新版观测台、[经典版](web/classic/)和[离线导出](web/offline/) | [回放](web/studio.js) · [事件关联](web/trace.js) · [统计](web/analysis.js) · [教学](web/workshop.js) |
| [examples/](examples/) | 时间换算、读取唤醒记录、事件配对、测试线程 | [配对示例](examples/poc_pair.cpp) |
| [fixtures/](fixtures/) | 可手算的教学数据和重复唤醒样例 | [五行样例](fixtures/example.jsonl) |
| [experiments/](experiments/) | [25 轮原始数据](experiments/trials/)、[汇总](experiments/repetitions/)、交叉核验和开销测量 | [数据说明](experiments/README.md) · [逐轮核验表](experiments/repetitions/audit.csv) |
| [docs/](docs/) | 设计报告、教学指导、实验记录和配图 | [设计报告](docs/design-report.md) · [实验记录](docs/experiment-log.md) |
| [tests/](tests/) | 算法、负载、样本一致性与浏览器测试 | [存档复算](tests/check-evidence.sh) · [网页交互](tests/studio.cjs) |
| [vendor/](vendor/) | 随项目提供的第三方 JSON 头文件 | [许可证](vendor/nlohmann/LICENSE.MIT) |

在仓库根目录使用 [Makefile](Makefile) 构建，运行 [run-one.sh](run-one.sh) 做单轮实验，运行 [study.sh](study.sh) 组织多轮对照。编译产物放在 `build/`，新采集数据写入 `runs/`，两者均留在本机。

## 跑教学样例

在 Ubuntu 中进入仓库目录，执行 `make examples` 可编译全部四个练习。单独验证配对只需以下两行。

```bash
make build/poc-pair
./build/poc-pair fixtures/example.jsonl
```

预期结果如下。线程 1001 的两个时间点位于原文件第 2、5 行。

```text
tid=1001 wake_line=2 switch_line=5 delay_us=300
```

真实采集另需 Clang、bpftool、pkg-config、libbpf 开发包、内核 BTF 和挂载观测点的权限。

**课堂演示**　同一个紧急任务 B，在抢占式调度下到达即运行，非抢占时需要多等 4 格。下图采用单 CPU 教学模型。真实 Linux 线程的唤醒延迟可以在观测台中另外采集、复算和比较。

![抢占式优先级的时间线、就绪队列及等待时间](docs/screenshots/priority.png)

## 实验进度

真实内核实验从 **2B.2** 开始。先确认 Linux 内核的唤醒事件能稳定写入文件，再验证唤醒和切入能正确配对。从 4A 开始固定负载条件做调度对照，最后用多轮重复、独立工具和开关采集实验核对结果。

| 阶段 | 做了什么 | 验收结果 |
| --- | --- | --- |
| 2B.2 首次真实采集 | 挂载 `sched_wakeup`，采集 12 秒并写入 JSONL | 1,925 条真实唤醒记录均带 TID、CPU 和纳秒时间戳，写入失败 0。 |
| 2B.3–2C 同次采集与配对 | 增加 `sched_switch`，用相同 TID 把唤醒与切入配起来 | 6,297 条原始事件得到 2,155 组配对。TID 2432 的第 2、3 行手算为 4,176 ns。 |
| 3A–3C 内核配对与离线复核 | 内核先配对，用户态按指定线程保存并独立重算 | 指定线程实测 200 组，内核与离线逐组一致。P50 为 19.180 µs，P95 为 37.097 µs。 |
| 4A–4C 调度对照 | 分别改变同核竞争、目标 CPU 亲和性、目标 nice | 三组对照均通过采集核对。详见 [nice 对照记录](docs/experiment-log.md) 和 [5A 观察记录](docs/initial-observations.md)。 |
| 5A–5C 报告与一键实验 | 生成单轮 HTML、多轮对比，并用脚本串起负载、采集和分析 | 一键 baseline 得到 197 组有效配对，采集丢失 0，P95 为 34.751 µs。 |
| 6A 多轮复测 | 对 baseline、load、wide、nice10、nice19 分别重复试验 | 正式批次共 25 轮，4,769 组配对均与内核一致，采集丢失 0。 |
| 6B–6C 交叉核验与采集开销 | 用 `trace-cmd` 核对同一对事件，并以相同负载做开关对照 | 192 组延迟绝对差 P50 为 2,066 ns。开关各有三轮合格，本次未观察到稳定的吞吐下降。 |

Git 中的首个快照收录了 2B.2 到 3A.3 的原型演进，后续实验有独立提交。 [首个快照 `3ee0b94`](https://github.com/DF-huge/SchedLens/commit/3ee0b94)

## 文档与依赖

[设计报告附录 E](docs/design-report.md)记录了第三方依赖和 AI 辅助范围。JSON 头文件许可见 [LICENSE.MIT](vendor/nlohmann/LICENSE.MIT)。
