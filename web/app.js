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
  setText("pair-identity", identity.join(" · "));
  setText("pair-delay", micros.format(Number(pair.ns) / 1000));
  setText("pair-wake", number.format(pair.wake));
  setText("pair-switch", number.format(pair.end));
  setText("pair-check", "两端相减 = " + number.format(pair.ns) + " ns");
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

  if (!hasPairs) {
    setText("timeline-hint", run.state === "running" ? "正在等待第一组有效配对。"
      : run.state === "done" ? "本轮没有可展示的配对。可打开报告查看统计。"
        : "运行教学样例，查看一组完整的唤醒和切入。");
    setText("trace-footer", "真实观测需先在 Ubuntu 启动终端完成 sudo -v。");
    return;
  }

  setText("trace-count", run.condition === "fixture" ? "教学样例" : "最近 " + pairs.length + " 组");
  setText("trace-footer", "点选一条样本，右侧会列出它的唤醒时间和切入时间。");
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
    name.textContent = "样本 " + (index + 1);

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

function updateHint() {
  setText("case-hint", cases[selector.value][1]);
}

function updateControls() {
  const disabled = !ready || starting || currentState === "running";
  startButton.disabled = disabled;
  fixtureButton.disabled = disabled;
  selector.disabled = starting || currentState === "running";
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

function showEvents(records) {
  const rows = byId("event-rows");
  rows.replaceChildren();
  if (!records.length) {
    const row = rows.insertRow();
    row.className = "placeholder";
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.textContent = currentState === "running"
      ? "正在等待第一批记录写入。"
      : "目标线程的唤醒、切入和配对记录会出现在这里。";
    return;
  }
  for (const event of [...records].reverse()) {
    const row = rows.insertRow();
    const delay = event.delay_ns == null ? "—" : micros.format(event.delay_ns / 1000);
    const tid = event.type === "switch" ? event.next : event.tid;
    [
      eventNames[event.type] ?? event.type,
      tid == null ? "—" : number.format(tid),
      event.cpu == null ? "—" : number.format(event.cpu),
      event.timestamp_ns == null ? "—" : number.format(BigInt(event.timestamp_ns)),
      delay
    ].forEach((value, index) => {
      const cell = row.insertCell();
      if (index !== 0) {
        cell.textContent = value;
        return;
      }
      const label = document.createElement("span");
      label.className = "event-name";
      label.textContent = value;
      cell.append(label);
    });
    row.dataset.event = event.type;
  }
}

function render(run) {
  currentState = run.state;
  const stateBadge = byId("run-state");
  const [label, tone] = states[run.state];
  setText("run-state", label);
  stateBadge.dataset.tone = tone;
  stateBadge.dataset.phase = run.state;
  const labelParts = [cases[run.condition]?.[0], run.tid == null ? null : "目标 TID " + run.tid];
  setText("run-label", labelParts.filter(Boolean).join(" · ") || "等待实验开始");

  const summary = run.summary;
  const hasSampleCount = run.state === "running" && run.condition !== "fixture";
  setText("sample-label", hasSampleCount ? "实时内核配对" : "有效配对");
  const samples = summary?.n ?? (hasSampleCount ? run.samples : null);
  setText("samples", samples == null ? "—" : number.format(samples));
  setText("p50", summary?.p50_ns == null ? "—" : micros.format(summary.p50_ns / 1000));
  setText("p95", summary?.p95_ns == null ? "—" : micros.format(summary.p95_ns / 1000));
  const drops = summary?.capture_stats?.drops;
  setText("drops", drops == null ? "—" : number.format(drops));
  setText("event-count", run.events == null ? "等待采集" : "共 " + number.format(run.events) + " 条事件");
  showEvents(run.recent ?? []);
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
      ? "采集权限未就绪。请在 Ubuntu 启动终端执行 sudo -v，再启动观测服务。"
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

selector.addEventListener("change", updateHint);
startButton.addEventListener("click", () => start(selector.value));
fixtureButton.addEventListener("click", () => start("fixture"));
updateHint();
prepareChart();
refresh();
