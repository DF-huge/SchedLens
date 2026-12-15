# 报告章节与验收证据

对照[系统设计与实现报告](design-report.md)。下表区分软件实现、历史实测复核和本次负载测试。所有命令均在仓库根目录执行。

| 章节 | 进入点 | 可重复检查的内容 |
| --- | --- | --- |
| 1.1–1.5　背景与意义 | [实验指导书](lab-guide.md) | 从唤醒到切入的教学问题、现有方法局限、设计目标和使用边界 |
| 2.1　系统设计 | [架构图](figures/architecture.svg) · [运行脚本](../run-one.sh) | 负载、收集、离线复算、报告与教学模型的边界 |
| 2.2　内核事件 | [内核程序](../src/sched.bpf.c) · [事件格式](../include/event.h) | make web 编译，核查事件类型和发送计数 |
| 2.3　线程追踪 | [收集器](../src/collector.cpp) · [原始事件](../experiments/trials/r1-load/events.jsonl) | ready 行的本地与内核线程号，放行前握手，退出清理 |
| 2.4–2.5　配对与质量 | [分析器](../src/analyze.cpp) · [测试](../tests/check-evidence.sh) | 25 轮核对、窗口边界、重复唤醒、退出、逆序及丢失告警 |
| 2.6　负载控制 | [生成器](../src/lab.cpp) · [六组配置](../experiments/workload-check/) | bash tests/check-workload.sh 检查绑核、nice、线程执行用时和改绑，关闭采集 |
| 2.7　网页与报告 | [服务](../src/web-server.cpp) · [观测界面](../web/studio.js) | 回放轮次、选择分位点、步进、查看事件与报告 |
| 3.1–3.2　入门 | [课堂题目](../web/workshop.js) · [算法代码](../include/scheduler.hpp) | 手算 300 µs，改参数观察四种排程规则，下载练习记录 |
| 3.3–3.5　对照 | [25 轮核验表](../experiments/repetitions/audit.csv) | 对比 baseline 和 load、load 和 wide、load 和两档 nice。主动迁移单独验证 |
| 3.6　教学复用 | [指导书](lab-guide.md) · 报告附录 D | 课堂安排、考核、参考答案、离线教学和数据复核 |
| 4.1–4.2　运行与测试 | [构建入口](../Makefile) · [测试目录](../tests/) | make test-evidence 和 make web，现场采集另需内核支持与授权 |
| 4.3　正确性 | [跨工具核验](../src/cross-check.cpp) · [逐对差值](../experiments/cross-check/aligned.csv) | 192 组唯一匹配，最近秩 P95 绝对差 3.969 µs |
| 4.4–4.5　对照和开销 | [多轮统计](../src/study-summary.cpp) · [开销](../experiments/overhead/overhead.csv) | 4,769 组历史数据复算，开关各三轮，观察波动范围 |
| 5.1–5.5　总结与收获 | [阶段图](figures/plan.svg) · [仓库说明](../README.md) | 研发阶段、问题处理、实测限制和可改进项 |
| 参考文献及附录 A–E | [报告](design-report.md) | 资料出处、复现命令、完整数据、文件说明、实验答案、依赖与 AI 辅助 |

## 验证边界

- 历史五条件实测未记录窗口内目标迁移。专项的负载端已核对 19 次改绑。需要在具有采集权限的终端按[专项步骤](lab-guide.md)检查新一轮内核事件。固定样例中的迁移仅用于验证读取和配对。
- 交叉验证来自一轮基线。离线复算与当前机器上的运行检查不能替代另一台物理机的独立复测。
- 延迟归因依靠已记录的事件与受控变量，无法将每一纳秒等待分配给某条内核函数。经典版另保留四道基础练习。新版的五项操作任务检查操作证据与答案，开放式总结由教师评价。
- [事件与算法测试](../tests/trace.cjs)覆盖 25 轮统计、迁移分段和不连续记录。[浏览器测试](../tests/studio.cjs)检查五个页面、五项操作、报告下载及六档视口。
