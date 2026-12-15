"use strict";

const byId = (name) => document.getElementById(name);
const selector = byId("condition");
const startButton = byId("start");
const fixtureButton = byId("fixture");
const cases = {
  baseline: ["基线", "目标线程绑在一颗 CPU，运行约 4 秒。"],
  load: ["同核竞争", "增加两条竞争线程，和目标线程使用同一颗 CPU。"],
  wide: ["扩大 CPU 亲和性", "允许目标线程在两个 CPU 上运行，竞争线程保留原设置。"],
  nice10: ["同核 · nice 10", "目标线程使用 nice 10，竞争线程维持 nice 0。"],
  nice19: ["同核 · nice 19", "目标线程使用 nice 19，竞争线程维持 nice 0。"],
  "replay-baseline": ["实测回放 · 基线"],
  "replay-nice19": ["实测回放 · 同核 nice 19"],
  migrate: ["主动迁移专项", "每完成 10 个工作单位，把目标改绑到另一颗 CPU。无额外竞争，单独核验。"],
  fixture: ["教学样例", "使用预设事件演示配对。"]
};
const eventNames = { wake: "唤醒", switch: "切换", sample: "内核配对", migrate: "迁移", exit: "退出" };
const states = {
  idle: ["待运行", "idle"],
  running: ["正在观测", "good"],
  done: ["已生成报告", "good"],
  failed: ["实验失败", "bad"]
};

let ready = false;
let starting = false;
let currentState = "idle";
let requestError = "";
let runChanges = 0;
const number = new Intl.NumberFormat("zh-CN");
const micros = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });

function setText(name, value) {
  const element = byId(name);
  const text = String(value);
  if (element.textContent !== text) element.textContent = text;
}

const latencyBins = [
  { label: "≤10", upperNs: 10_000 },
  { label: "10–50", upperNs: 50_000 },
  { label: "50–100", upperNs: 100_000 },
  { label: "100–500", upperNs: 500_000 },
  { label: "500–1k", upperNs: 1_000_000 },
  { label: ">1k", upperNs: null }
];

let lastChart = "";
let lastEvents = "";

function prepareChart() {
  for (const bin of latencyBins) {
    const tick = document.createElement("span");
    tick.textContent = bin.label;
    byId("chart-x").append(tick);

    const column = document.createElement("li");
    const meter = document.createElement("span");
    meter.className = "chart-bar";
    meter.setAttribute("aria-hidden", "true");
    const value = document.createElement("span");
    value.className = "chart-value";
    value.setAttribute("aria-hidden", "true");
    column.append(meter, value);
    byId("chart-bars").append(column);
  }
}

function showHistogram(run) {
  const complete = run.summary?.histogram;
  const hasSummary = Array.isArray(complete) && complete.length === latencyBins.length &&
    complete.every((bucket, index) => bucket.upper_ns === latencyBins[index].upperNs);
  const counts = hasSummary ? complete.map((bucket) => bucket.count) : latencyBins.map(() => 0);

  if (!hasSummary) {
    for (const event of run.recent ?? []) {
      if (!Number.isFinite(event.delay_ns) || event.delay_ns < 0) continue;
      const bucket = latencyBins.findIndex(({ upperNs }) => upperNs === null || event.delay_ns <= upperNs);
      counts[bucket]++;
    }
  }

  const total = counts.reduce((sum, count) => sum + count, 0);
  const scope = hasSummary ? "全轮统计" : total ? "最近 " + number.format(total) + " 组内核配对" : "等待数据";
  const chartKey = [run.state, scope, ...counts].join("|");
  if (chartKey === lastChart) return;
  lastChart = chartKey;

  const empty = byId("chart-empty");
  const bars = byId("chart-bars");
  setText("chart-source", scope);
  empty.hidden = total > 0;
  bars.hidden = total === 0;
  setText("chart-empty", hasSummary ? "这一轮没有有效配对"
    : run.state === "running" ? "正在等待配对样本" : "启动实验后显示延迟分布");

  const axis = byId("chart-y");
  axis.replaceChildren();
  if (!total) return;
  const peak = Math.max(...counts);
  const tickStep = Math.max(1, Math.ceil(peak / 3));
  const top = tickStep * 4;
  for (let tick = top; tick >= 0; tick -= tickStep) {
    const label = document.createElement("span");
    label.textContent = number.format(tick);
    axis.append(label);
  }

  counts.forEach((count, index) => {
    const column = bars.children[index];
    const description = latencyBins[index].label + " µs，" + number.format(count) + " 组";
    column.setAttribute("aria-label", description);
    column.title = description;
    column.classList.toggle("zero", count === 0);
    column.classList.toggle("peak", count === peak);
    column.style.setProperty("--bar-height", count * 100 / top + "%");
    column.querySelector(".chart-value").textContent = count ? number.format(count) : "";
  });
}

let timelineKey = "";
let pinnedPair = "";
let timelineFolder = "";
let currentPairs = [];

function pairedEvents(run) {
  if (run.condition !== "fixture" && run.summary?.landmarks?.length) {
    return run.summary.landmarks.map(row => {
      const wake = BigInt(row.wake_ns), end = BigInt(row.run_ns);
      return {id:"rank-" + row.percent, name: row.percent === 100 ? "最长" : "P" + row.percent,
        rank:row.rank, tid:row.tid, cpu:row.cpu, wake, end, ns:end-wake,
        lines:row.wake_line + " → " + row.run_line};
    });
  }
  const entries = run.recent ?? [];
  const pairs = [];

  if (run.condition === "fixture") {
    let wake = null;
    for (const event of entries) {
      if (!event.timestamp_ns || run.tid == null) continue;
      if (event.type === "wake" && event.tid === run.tid && wake === null) {
        wake = BigInt(event.timestamp_ns);
      } else if (event.type === "switch" && event.next === run.tid && wake !== null) {
        const end = BigInt(event.timestamp_ns);
        if (end >= wake) {
          pairs.push({ id: event.timestamp_ns, tid: run.tid, cpu: event.cpu, wake, end, ns: end - wake });
        }
        wake = null;
      }
    }
  } else {
    for (const event of entries) {
      if (event.type !== "sample" || !event.timestamp_ns ||
          !Number.isSafeInteger(event.delay_ns) || event.delay_ns < 0) continue;
      const end = BigInt(event.timestamp_ns);
      const ns = BigInt(event.delay_ns);
      pairs.push({ id: event.timestamp_ns + ":" + event.tid, tid: event.tid, cpu: event.cpu,
        wake: end - ns, end, ns });
    }
  }
  return pairs.slice(-6);
}

function delayScale(pairs) {
  const peak = Math.max(.004, ...pairs.map((pair) => Number(pair.ns) / 1000));
  const power = 10 ** Math.floor(Math.log10(peak / 4));
  const rounded = [1, 2, 2.5, 5, 10].find((step) => step * power * 4 >= peak);
  return (rounded ?? 10) * power * 4;
}

function selectPair(id, pin = false) {
  const pair = currentPairs.find((item) => item.id === id);
  if (!pair) return;
  if (pin) pinnedPair = id;
  for (const row of byId("timeline-list").children) {
    row.setAttribute("aria-pressed", String(row.dataset.pair === id));
  }

  const identity = [];
  if (pair.tid != null) identity.push("TID " + pair.tid);
  if (pair.cpu != null) identity.push("CPU " + pair.cpu + " 切入");
  if (pair.lines) identity.push("原始行 " + pair.lines);
  setText("pair-identity", identity.join(" · "));
  setText("pair-delay", micros.format(Number(pair.ns) / 1000));
  setText("pair-wake", number.format(pair.wake));
  setText("pair-switch", number.format(pair.end));
  setText("pair-check", "两端相减 = " + number.format(pair.ns) + " ns");
}

// Plot the migration relative to the wake time, only for a matching teaching pair.
function showJourney(run, pair) {
  const diagram = byId("journey");
  diagram.hidden = true;
  diagram.replaceChildren();
  if (run.condition !== "fixture" || !pair || pair.ns <= 0n) return false;
  const wake = run.recent.find(e => e.type === "wake" && e.tid === pair.tid && e.timestamp_ns && BigInt(e.timestamp_ns) === pair.wake);
  const migration = run.recent.find(e => e.type === "migrate" && e.tid === pair.tid &&
    e.timestamp_ns && BigInt(e.timestamp_ns) > pair.wake && BigInt(e.timestamp_ns) < pair.end);
  if (!wake || wake.target !== migration?.cpu || !migration || migration.cpu == null || migration.target !== pair.cpu) return false;
  setText("trace-caption", "CPU " + wake.cpu + " 发出唤醒，目标线程先在 CPU " + wake.target + " 排队。");
  const offset = BigInt(migration.timestamp_ns) - pair.wake;
  const fraction = Number(offset) / Number(pair.ns);
  const fmt = ns => micros.format(Number(ns) / 1000) + " µs";
  diagram.style.setProperty("--at", fraction * 100 + "%");
  diagram.setAttribute("role", "img");
  diagram.setAttribute("aria-label", "线程唤醒后 " + fmt(offset) + " 从 CPU " + migration.cpu +
    " 迁移到 CPU " + pair.cpu + "，在 " + fmt(pair.ns) + " 时切入");
  for (const [kind, text] of [
    ["origin", "CPU " + migration.cpu], ["target", "CPU " + pair.cpu],
    ["wake-tag", "唤醒"], ["move-tag", "迁移 · " + fmt(offset)],
    ["end-tag", "切入"], ["zero", "0"], ["limit", fmt(pair.ns)]
  ]) {
    const tag = document.createElement("span");
    tag.className = kind;
    tag.textContent = text;
    diagram.append(tag);
  }
  diagram.hidden = false;
  return true;
}

function showTimeline(run) {
  if ((run.folder ?? "") !== timelineFolder) {
    timelineFolder = run.folder ?? "";
    pinnedPair = "";
  }
  const pairs = pairedEvents(run);
  const signature = [timelineFolder, run.state, ...pairs.map(({ id, ns }) => id + "/" + ns)].join("|");
  if (signature === timelineKey) return;
  timelineKey = signature;
  currentPairs = pairs;

  const hasPairs = pairs.length > 0;
  byId("timeline-empty").hidden = hasPairs;
  byId("timeline-data").hidden = !hasPairs;
  byId("evidence-empty").hidden = hasPairs;
  byId("evidence-data").hidden = !hasPairs;
  const list = byId("timeline-list");
  const focusedPair = document.activeElement?.dataset?.pair;
  list.replaceChildren();
  const axis = byId("timeline-axis");
  axis.replaceChildren();

  setText("trace-caption", "每行从唤醒时刻起算，横线长度表示等待时长。");
  const journey = pairs.length === 1 && showJourney(run, pairs[0]);
  byId("journey").hidden = !journey;
  byId("timeline-data").classList.toggle("single", journey);
  if (!hasPairs) {
    setText("timeline-hint", run.state === "running" ? "正在等待第一组有效配对。"
      : run.state === "done" ? "本轮没有可展示的配对。可打开报告查看统计。"
        : "运行教学样例，查看一组完整的唤醒和切入。");
    setText("trace-footer", "真实观测需先在 Ubuntu 启动终端完成 sudo -v。");
    return;
  }

  const ranked = !!pairs[0].rank;
  setText("trace-count", run.condition === "fixture" ? "教学样例" : ranked ? "分析窗口内" : "最近 " + pairs.length + " 组");
  if (ranked) setText("trace-caption", "横线越长，等得越久。点选一行核对原始时间。");
  setText("trace-footer", journey ? "线程迁移后仍在等待。直到切入 CPU，计时才结束。" :
    "点选一条样本，查看唤醒时间和切入时间。");
  const limit = delayScale(pairs);
  for (let i = 0; i <= 4; ++i) {
    const t = document.createElement("span");
    t.textContent = micros.format(limit * i / 4) + (i === 4 ? " µs" : "");
    axis.append(t);
  }

  pairs.forEach((pair, index) => {
    const delay = Number(pair.ns) / 1000;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "timeline-row";
    row.dataset.pair = pair.id;
    row.setAttribute("aria-pressed", "false");

    const name = document.createElement("span");
    name.className = "timeline-row-name";
    name.textContent = pair.name || "样本 " + (index + 1);

    const track = document.createElement("span");
    track.className = "timeline-track";
    track.setAttribute("aria-hidden", "true");
    const duration = document.createElement("span");
    duration.className = "timeline-span";
    duration.style.setProperty("--span", Math.min(100, delay / limit * 100) + "%");
    const wake = document.createElement("i");
    wake.className = "wake-point";
    const end = document.createElement("i");
    end.className = "run-point";
    duration.append(wake, end);
    track.append(duration);

    const value = document.createElement("span");
    value.className = "timeline-row-value";
    value.textContent = micros.format(delay) + " µs";
    row.append(name, track, value);
    row.addEventListener("click", () => selectPair(pair.id, true));
    list.append(row);
    if (focusedPair === pair.id) row.focus({ preventScroll: true });
  });

  if (!pairs.some(({ id }) => id === pinnedPair)) pinnedPair = "";
  selectPair(pinnedPair || pairs[pairs.length - 1].id);
}

// Desktop lists all five experiments. The native select is also used on mobile.
const modes = [...selector.options].map(option => {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = option.textContent;
  control.addEventListener("click", () => {
    selector.value = option.value;
    updateHint();
  });
  byId("mode-list").append(control);
  return control;
});

function updateHint() {
  modes.forEach((button, i) => button.setAttribute("aria-pressed", String(selector.selectedIndex === i)));
  showPlan(selector.value);
  setText("case-hint", cases[selector.value][1]);
}

function updateControls() {
  const disabled = !ready || starting || currentState === "running";
  startButton.disabled = disabled;
  fixtureButton.disabled = disabled;
  byId("round").disabled = disabled;
  for (const button of document.querySelectorAll("[data-replay]")) button.disabled = disabled;
  selector.disabled = starting || currentState === "running";
  for (const button of modes) button.disabled = selector.disabled;
}

function connection(connected) {
  ready = connected;
  const element = byId("connection");
  element.textContent = connected ? "本机服务已连接" : "正在重新连接";
  element.dataset.tone = connected ? "good" : "bad";
  updateControls();
}

function showError(title, detail = "") {
  byId("error-block").hidden = !title;
  setText("error-title", title);
  setText("error-detail", detail);
  byId("error-detail").hidden = !detail;
}

const guidance = {
  migrate: ["改变允许的 CPU 后，内核记录了几次迁移？", "改绑是实验干预，迁移是内核事件。比较实际改绑和迁移的方向、时间。迁移发生在两次唤醒之间时，它也可能不属于任何一段等待。"],
  baseline: ["没有额外对手时，线程醒来能立刻运行吗？", "系统任务也可能使用这颗 CPU。用这组作参照，再加入两个竞争线程。"],
  load: ["三个线程共用一颗 CPU，少数等待会变长吗？", "目标线程睡眠时，另外两条线程仍能运行。唤醒后谁先用 CPU 取决于调度器，比较基线与本组的 P50 和 P99。"],
  wide: ["多给目标一个去处，能避开拥挤吗？", "亲和性限定线程能在哪些 CPU 上运行。放宽范围后目标有机会避开竞争，但一次只能用一颗。请核对实际切入分布。"],
  nice10: ["目标让出一些 CPU 份额，长等待会增加吗？", "同组普通线程竞争时，nice 数值越大，相对权重越低。与同核 nice 0 比，重点看较慢的一端。"],
  nice19: ["把目标的权重降到最低，最慢的几次要等多久？", "同核竞争者仍是 nice 0。目标 nice 19 时相对份额更小，可能出现长等待。权重影响长期分配，不能预测每次延迟。"]
};
const realRuns = new Map();
const us = ns => micros.format(ns / 1000) + " µs";
function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function showPlan(mode) {
  const diagram = byId("cpu-plan");
  const wide = mode === "wide" || mode === "migrate";
  const target = mode === "nice19" ? 19 : mode === "nice10" ? 10 : 0;
  diagram.replaceChildren();
  for (const cpu of wide ? ["A", "B"] : ["A"]) {
    const line = element("div", "CPU " + cpu);
    if (cpu === "A") line.append(element("b", mode === "migrate" ? "首先运行" : wide ? "目标可选" : "目标"));
    else line.append(element("b", mode === "migrate" ? "交替运行" : "目标可选"));
    if (mode !== "baseline" && cpu === "A" && mode !== "migrate") line.append(element("span", "对手 × 2"));
    diagram.append(line);
  }
  diagram.append(element("small", "目标 nice " + target + (mode === "baseline" || mode === "migrate" ? " · 无额外对手" : " · 对手 nice 0")));
  setText("question", guidance[mode][0]);
}

function explain(run) {
  const s = run.summary;
  const a = s?.longest_wait;
  const mode = run.condition?.replace(/^replay-(?:r[1-5]-)?/, "");
  const replay = run.condition?.startsWith("replay-");
  const fixture = mode === "fixture";
  const prefix = replay ? "实测回放 · 第 " + (run.condition.match(/-r([1-5])-/)?.[1] || 1) + " 轮" : fixture ? "固定样例" : "本机实测";
  setText("read-quality", "");
  setText("read-evidence", "");
  setText("read-why", "");
  if (!s?.n) {
    setText("read-title", run.state === "running" ? "正在等待有效样本…" :
      run.state === "done" ? "没有找到完整配对，无法计算分位数" : "线程醒了，要等多久才能用上 CPU？");
    setText("read-result", "一次唤醒配上同一线程的下一次切入，算一组样本。按等待时间从短到长排序，P50、P95、P99 分别取 50%、95%、99% 位置的值。1 毫秒等于 1,000 微秒。");
    return;
  }
  if (!fixture && !replay && mode !== "migrate" && s.quality?.state === "pass") realRuns.set(mode, {name:run.folder.split("/")[1], mode, n:s.n,
    p50:s.p50_ns, p95:s.p95_ns, p99:s.p99_ns, drops:s.capture_stats?.drops, matched:s.kernel_comparison.matched});
  const slow = s.histogram.at(-1).count;
  const rank = Math.ceil(95 * s.n / 100);
  setText("read-title", prefix + " · " + (fixture ? "线程 1001 等了 " + us(s.max_ns) :
    cases[mode][0] + " · " + slow + " / " + s.n + " 次等待超过 1 毫秒"));
  setText("read-result", fixture ? "第 3 行切入的是线程 2002，要继续等 1001。第 5 行才轮到它。只有一个样本，所以三个分位数相同。" :
    "从短到长排，第 " + rank + " 次对应 P95（" + us(s.p95_ns) + "）。最长一次为 " + us(s.max_ns) +
    "。切入分布：" + Object.entries(s.samples_by_run_cpu).map(([cpu,n]) => "CPU " + cpu + " 共 " + n + " 次").join("，") + "。");
  if (!fixture) {
    const check = s.kernel_comparison;
    const warn = s.quality?.state === "review" || s.capture_stats?.drops !== 0 || check.kernel_only || check.offline_only || s.capture_stats?.insert_failures;
    setText("read-quality", "内核与离线一致 " + check.matched + " 组 · 迁移 " + s.migration_count + " 次" +
      (warn ? " · 采集或配对需复核，先检查完整报告" : mode === "migrate" ? " · 专项独立记录，不纳入五组对照" : " · 在「对照分析」查看组间差异"));
  }
  if (a) {
    setText("read-evidence", "最长等待来自原始第 " + a.wake_line + " → " + a.run_line +
      " 行。线程 " + a.tid + " 等待期间，最终切入的 CPU " + a.cpu + " 记录到 " + a.switches +
      " 次中间切换，其他非空闲线程有 " + a.other_tids.length + " 个。" +
      (a.prev == null ? "" : "切入前是" + (a.prev === 0 ? "空闲任务。" : "线程 " + a.prev + "。")) +
      "这些记录不能单独证明延迟原因。");
  }
  setText("read-why", fixture ? "线程可以在等待时换 CPU。跟着线程编号配对，迁移时无需重启计时。" : guidance[mode][1]);
}

let focusLongest = false;
let feed = [], cursor = -1, following = true, feedFolder;
function showEvents(run) {
  if (feedFolder !== run.folder) {
    feedFolder = run.folder;
    focusLongest = false;
    following = true;
    byId("event-filter").value = "all";
  }
  const longest = run.summary?.longest_wait;
  byId("focus-longest").hidden = !longest?.events?.length;
  byId("event-story").hidden = !focusLongest;
  setText("events-heading", focusLongest ? "最长等待 · 逐步回看" : "最近事件");
  setText("focus-longest", focusLongest ? "返回最近事件" : "回看最长等待");
  if (focusLongest) feed = longest.events;
  else if (following) feed = run.recent ?? [];
  const filter = byId("event-filter").value;
  const records = feed.filter(e => filter === "all" || e.type === filter);
  cursor = following ? records.length - 1 : Math.min(cursor, records.length - 1);
  const rows = byId("event-rows");
  rows.replaceChildren();
  setText("event-count", "原始事件 " + (run.events ?? 0) + " 条");
  if (focusLongest) setText("event-story", "目标 " + longest.tid + " 唤醒后，观察 CPU " + longest.cpu +
    " 的切换。目标作为下一线程切入时计时结束。" + (longest.truncated ? "中间事件较多，已省略部分记录。" : ""));
  setText("event-note", (focusLongest ? "最长样本" : following ? "跟随中" : "已定格") + " · " +
    (focusLongest ? "唤醒至切入" : run.condition === "fixture" ? "教学记录" : "最近 18 条目标相关记录内") +
    " · " + (cursor + 1) + "/" + records.length + " · 按文件行号排列");
  byId("earlier").disabled = cursor < 1;
  byId("later").disabled = cursor >= records.length - 1;
  byId("latest").disabled = following && !focusLongest;
  setText("latest", focusLongest ? "跳到最后" : "跟随最新");
  if (!records.length) rows.append(element("li", feed.length ? "当前范围没有此类事件，试试全部类型。" : "运行样例后，可逐条查看发生了什么。"));
  const thread = tid => tid === 0 ? "空闲" : tid === run.tid ? "目标 " + tid : "线程 " + tid;
  const begin = Math.max(0, Math.min(cursor - 1, records.length - 4));
  for (const [i, e] of records.slice(begin, begin + 4).entries()) {
    const line = element("li", "");
    const txt = {
      wake: thread(e.tid) + " 已就绪，计划去 CPU " + e.target,
      switch: thread(e.prev) + " → " + thread(e.next),
      migrate: thread(e.tid) + " 从 CPU " + e.cpu + " 移至 CPU " + e.target,
      sample: thread(e.tid) + " 等待 " + us(e.delay_ns),
      exit: thread(e.tid) + " 结束运行"
    };
    line.classList.toggle("current", begin + i === cursor);
    const time = BigInt(e.timestamp_ns ?? "0");
    const outside = run.summary?.window_start_ns && (time < BigInt(run.summary.window_start_ns)
      || time > BigInt(run.summary.window_end_ns));
    const tag = focusLongest ? "+" + us(Number(time - BigInt(longest.wake_ns))) + " · " :
      outside ? "窗口外 · " : "";
    line.append(element("b", eventNames[e.type] || e.type), element("span", txt[e.type] || e.type),
      element("small", tag + "第 " + e.line + " 行 · " + (e.cpu == null || e.type === "migrate" ? "" : "CPU " + e.cpu + " · ") + e.timestamp_ns + " ns"));
    rows.append(line);
  }
}
let lastRun = {};
byId("focus-longest").onclick = () => {
  focusLongest = !focusLongest;
  following = !focusLongest;
  cursor = 0;
  byId("event-filter").value = "all";
  if (focusLongest && lastRun.condition !== "fixture") selectPair("rank-100", true);
  showEvents(lastRun);
};
byId("event-filter").onchange = () => { cursor = feed.length; showEvents(lastRun); };
byId("earlier").onclick = () => { following = false; --cursor; showEvents(lastRun); };
byId("later").onclick = () => { ++cursor; showEvents(lastRun); };
byId("latest").onclick = () => { following = true; showEvents(lastRun); };

function render(run) {
  currentState = run.state;
  const stateBadge = byId("run-state");
  const [label, tone] = states[run.state];
  setText("run-state", label);
  stateBadge.dataset.tone = tone;
  stateBadge.dataset.phase = run.state;
  const archive = run.condition?.match(/^replay-r([1-5])-(.+)$/);
  const labelParts = [archive ? "回放第 " + archive[1] + " 轮 · " + cases[archive[2]][0] : cases[run.condition]?.[0], run.tid == null ? null : "目标 TID " + run.tid];
  setText("run-label", labelParts.filter(Boolean).join(" · ") || "等待实验开始");

  const summary = run.summary;
  const hasSampleCount = run.state === "running" && run.condition !== "fixture";
  setText("sample-label", hasSampleCount ? "实时内核配对" : "有效配对");
  const samples = summary?.n ?? (hasSampleCount ? run.samples : null);
  setText("samples", samples == null ? "—" : number.format(samples));
  setText("p50", summary?.p50_ns == null ? "—" : micros.format(summary.p50_ns / 1000));
  setText("p95", summary?.p95_ns == null ? "—" : micros.format(summary.p95_ns / 1000));
  setText("p99", summary?.p99_ns == null ? "—" : micros.format(summary.p99_ns / 1000));
  const drops = summary?.capture_stats?.drops;
  setText("drops", drops == null ? "—" : number.format(drops));
  const records = run.recent ?? [];
  const eventKey = JSON.stringify([run.folder, run.state, records]);
  if (lastEvents !== eventKey) {
    lastRun = run;
    explain(run);
    if (typeof auditRun === "function") auditRun(run);
    showEvents(run);
    if (!byId("compare").hidden && typeof drawComparison === "function") drawComparison();
    lastEvents = eventKey;
  }
  showHistogram(run);
  showTimeline(run);

  const output = byId("output");
  output.textContent = run.folder ?? "";
  output.hidden = !run.folder;
  const report = byId("report");
  if (run.report) report.href = run.report;
  else report.removeAttribute("href");
  report.hidden = !run.report;

  if (run.state === "failed") {
    const title = run.error?.includes("sudo -v")
      ? "采集权限未就绪。在启动服务的 Ubuntu 终端按 Ctrl+C，运行 sudo -v 后在同一终端重新启动服务。也可以免授权回放。"
      : "实验没有生成报告，请查看运行日志。";
    showError(title, run.error);
  } else {
    showError(requestError);
  }
  updateControls();
}

async function refresh() {
  if (!starting) {
    const revision = runChanges;
    try {
      const response = await fetch("/api/status", { cache: "no-store" });
      if (!response.ok) throw new Error("Connection failed.");
      const result = await response.json();
      if (revision === runChanges) {
        connection(true);
        render(result);
      }
    } catch {
      if (revision === runChanges) connection(false);
    }
  }
  setTimeout(refresh, 700);
}

async function start(condition) {
  ++runChanges;
  starting = true;
  requestError = "";
  updateControls();
  showError("");
  try {
    const response = await fetch("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ case: condition })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    render(result);
  } catch (error) {
    requestError = "启动失败。 " + error.message;
    showError(requestError);
  } finally {
    starting = false;
    updateControls();
  }
}

for (const button of document.querySelectorAll("[data-replay]"))
  button.onclick = () => {
    selector.value = button.dataset.replay;
    updateHint();
    start("replay-r" + byId("round").value + "-" + button.dataset.replay);
  };
selector.addEventListener("change", updateHint);
startButton.addEventListener("click", () => start(selector.value));
fixtureButton.addEventListener("click", () => start("fixture"));
updateHint();
prepareChart();
window.addEventListener("DOMContentLoaded", () => {
  if (typeof drawComparison !== "function" || typeof auditRun !== "function") {
    showError("页面和服务版本不一致。在启动服务的终端按 Ctrl+C，执行 make web，再执行 sudo -v 和 ./build/schedlens-web，最后刷新页面。");
    return;
  }
  refresh();
});
