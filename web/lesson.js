"use strict";

function navigate(page) {
  stopClock();
  for (const btn of document.querySelectorAll("[data-page]")) {
    const active = btn.dataset.page === page;
    byId(btn.dataset.page).hidden = !active;
    btn.setAttribute("aria-pressed", String(active));
  }
  if (page === "compare") drawComparison();
  if (page === "lab" && !simulation) calculate();
  window.scrollTo(0, 0);
}
for (const btn of document.querySelectorAll("[data-page],[data-open]"))
  btn.onclick = () => {
    if (btn.dataset.open === "observe" && !selector.disabled) {
      selector.value = selected;
      updateHint();
    }
    navigate(btn.dataset.page || btn.dataset.open);
  };

// Keep archived trials separate from measurements made on this page.
let trials = [], metric = "p99", selected = "load";
const modesForChart = Object.keys(guidance).filter(mode => mode !== "migrate");
const median = values => {
  const list = values.slice().sort((a,b) => a - b);
  const middle = Math.floor(list.length / 2);
  return list.length % 2 ? list[middle] : (list[middle-1] + list[middle]) / 2;
};
async function loadTrials() {
  try {
    const res = await fetch("/trials.csv");
    if (!res.ok) throw Error();
    const rows = (await res.text()).trim().split(/\r?\n/).slice(1);
    const data = [];
    for (const row of rows) {
      const [name,mode,status,...values] = row.split(",");
      if (status !== "include") continue;
      const [n,p50,p95,p99,drops,matched] = values.map(Number);
      if (!modesForChart.includes(mode) || ![n,p50,p95,p99,drops,matched].every(Number.isFinite)) throw Error();
      data.push({name,mode,n,p50,p95,p99,drops,matched});
    }
    trials = data;
  } catch { trials = []; }
  drawComparison();
}

function drawComparison() {
  const saved = byId("dataset").value === "saved";
  const rows = saved ? trials : [...realRuns.values()];
  const stats = new Map();
  for (const mode of modesForChart) {
    const group = rows.filter(row => row.mode === mode);
    if (group.length) stats.set(mode, median(group.map(row => row[metric])));
  }
  const peak = Math.max(...stats.values(), 1);
  const bars = byId("comparison");
  bars.replaceChildren();
  setText("bar-title", metric.toUpperCase() + " 等待时间 · µs");
  for (const mode of modesForChart) {
    const value = stats.get(mode);
    const bar = element("button", "", "bar-line");
    bar.setAttribute("aria-pressed", String(selected === mode));
    bar.append(element("span", cases[mode][0]), element("strong", value == null ? "尚未实测" : us(value)));
    const track = element("span", "", "track");
    const fill = element("i", "");
    fill.style.width = (value || 0) / peak * 100 + "%";
    track.append(fill);
    bar.append(track);
    bar.onclick = () => { selected = mode; drawComparison(); bars.children[modesForChart.indexOf(mode)].focus({preventScroll:true}); };
    bars.append(bar);
  }
  setText("compare-source", saved ? (rows.length ? "来自 experiments/repetitions/trials.csv 的 " + rows.length +
    " 轮记录。每组取各轮分位数的中位数。条长为线性比例，较短时请读数字。" : "未读到实测存档，请检查 trials.csv。") :
    "只保留本页收到的各条件最近一次通过质量检查的实测结果，刷新后清空。回放与样例不计入。");
  const table = byId("trial-rows");
  table.replaceChildren();
  for (const r of rows) {
    const tr = element("tr", "");
    for (const cell of [saved ? r.name : cases[r.mode][0] + " / " + r.name,r.n,
      ...[r.p50,r.p95,r.p99].map(ns => micros.format(ns/1000)),r.drops ?? "未知",r.matched])
      tr.append(element("td", String(cell)));
    table.append(tr);
  }
  const mode = selected === "baseline" ? "load" : selected;
  const ref = mode === "load" ? "baseline" : "load";
  const a = stats.get(mode), b = stats.get(ref);
  setText("contrast", cases[mode][0] + " 对比 " + cases[ref][0]);
  setText("change", cases[mode][1] + " " + guidance[mode][0]);
  byId("change").parentElement.querySelector("button").textContent = "试一试 · " + cases[selected][0] + " →";
  const missing = a == null || b == null;
  setText("difference", missing ? "两组均有数据后显示差值" : metric.toUpperCase() + " " +
    (a === b ? "相同" : (a > b ? "增加 " : "减少 ") + us(Math.abs(a-b))));
  const bad = rows.some(r => [mode,ref].includes(r.mode) && (r.drops !== 0 || r.matched !== r.n));
  setText("interpret", guidance[mode][1]);
  let warning = "只描述这批记录。系统负载、硬件和观测开销也会影响结果，单轮无法确定因果。";
  if (saved && mode === "load" && !missing && rows.length) {
    const delta = key => median(rows.filter(r=>r.mode === mode).map(r=>r[key])) -
      median(rows.filter(r=>r.mode === ref).map(r=>r[key]));
    if (delta("p95") < 0 && delta("p99") > 0)
      warning = "这批实测中，同核竞争组 P95 下降，P99 却上升。少数很长的等待可能被 P95 掩盖，不能概括为每次都更慢。";
  }
  setText("caution", bad ? "检测到丢失或匹配差异，先查看各轮数字，核验后再判断。" : warning);
}
byId("dataset").onchange = drawComparison;
for (const button of document.querySelectorAll("[data-metric]")) button.onclick = () => {
  metric = button.dataset.metric;
  for (const item of document.querySelectorAll("[data-metric]"))
    item.setAttribute("aria-pressed", String(item === button));
  drawComparison();
};
loadTrials();

const presets = {
  urgent: [[[0,5,3],[1,2,1],[2,1,2]], "先看第 1 格结束时 B 到达。把抢占改成非抢占，B 要多等几格？"],
  convoy: [[[0,9,3],[0,1,1],[1,2,2]], "先来先服务下，B 只需一格却排在 A 后。轮转能让它早多少格开始？"],
  ties: [[[2,2,2],[2,1,2],[3,1,2]], "头两格为什么空着？同级时按到达先后，再按字母顺序。轮转时把时间片改成 1。"],
  starve: [[[0,3,9],[1,7,1],[2,6,2]], "观察 A 被暂停多久。如果高优先级任务不断到达，A 可能长期等不到 CPU。本例的任务有限，A 最终会完成。"]
};
const rules = {
  fcfs: ["先来先服务 · FCFS", "按到达顺序排队，先到的执行到结束。忽略优先级。"],
  rr: ["时间片轮转 · RR", "每人轮流用一小段时间。到点还没做完就排到队尾，同一时刻新到的任务先入队。忽略优先级。"],
  priority: ["非抢占式优先级", "CPU 空下来才重新选择。选就绪任务中优先级数字最小的，已开始的任务先执行完。"],
  preempt: ["抢占式优先级", "每格开始都检查新到达的任务。只有优先级更高（数字更小）才能打断当前任务；同级按到达先后，再按字母顺序。"]
};
let algorithm = "preempt", frame = 0, timer = null, simulation = null, revision = 0;
const letter = n => "ABC"[n];
const taskFields = ["arrival","burst","priority"];
const inputGrid = byId("task-inputs");
for (const title of ["任务","到达","时长","优先级"])
  inputGrid.append(element("small", title));
for (let i = 0; i < 3; i++) {
  inputGrid.append(element("strong", letter(i), "task-" + i));
  taskFields.forEach((key, j) => {
    const field = document.createElement("input");
    field.type = "number";
    field.min = j ? 1 : 0;
    field.max = j === 2 ? 9 : 12;
    field.required = true;
    field.id = key + i;
    field.setAttribute("aria-label", letter(i) + " 的" + ["到达时间","运行时长","优先级"][j]);
    inputGrid.append(field);
  });
}
function stopClock() {
  clearInterval(timer);
  timer = null;
  setText("play", "播放");
}
function showStep(n) {
  const f = simulation.frames[n];
  frame = n;
  const ticks = byId("ticks").children;
  for (let i = 0; i < ticks.length; ++i) ticks[i].setAttribute("aria-current", String(i === n));
  setText("clock", "时间 " + n + " → " + (n+1));
  setText("running", letter(f.running) || "空闲");
  byId("running").className = "task-" + f.running;
  setText("queue", f.waiting.map(letter).join(" → ") || "无人排队");
  setText("remain", "本格结束后还需运行　" + f.remaining.map((v,i) => letter(i) + " " + v + " 格").join("　"));
  setText("reason", f.reason);
  byId("back").disabled = n === 0;
  byId("forward").disabled = n === ticks.length - 1;
  if (n === ticks.length - 1) stopClock();
}
function displaySimulation(data) {
  simulation = data;
  const ticks = byId("ticks");
  ticks.replaceChildren();
  data.frames.forEach((f,i) => {
    const tick = element("button", letter(f.running) || "闲", "task-" + f.running);
    tick.append(element("small", String(i)));
    tick.setAttribute("aria-label", "时间 " + i + "，运行 " + (letter(f.running) || "空闲"));
    tick.onclick = () => { stopClock(); showStep(i); };
    ticks.append(tick);
  });
  const avg = data.metrics.reduce((sum,t) => sum + t.wait, 0) / 3;
  setText("average", "全程平均等待 " + micros.format(avg) + " 格");
  const box = byId("final-metrics");
  box.replaceChildren();
  for (const text of ["任务","响应","等待","完成","周转"]) box.append(element("small",text));
  data.metrics.forEach((m,i) => {
    box.append(element("b",letter(i),"task-" + i));
    for (const v of [m.response,m.wait,m.finish,m.turnaround]) box.append(element("span", String(v)));
  });
  byId("playback").hidden = false;
  showStep(0);
}
function invalidate() {
  ++revision;
  stopClock();
  simulation = null;
  byId("playback").hidden = true;
  setText("lab-error", "参数已改动，请重新计算。");
}
async function calculate() {
  invalidate();
  const version = revision;
  setText("lab-error", "");
  setText("rule-title", rules[algorithm][0]);
  setText("rule", rules[algorithm][1]);
  byId("quantum-label").hidden = !["fcfs","rr"].includes(algorithm);
  for (const input of document.querySelectorAll("#lab input")) {
    if (input.id === "quantum" && byId("quantum-label").hidden) continue;
    if (!input.checkValidity()) {
      setText("lab-error", (input.getAttribute("aria-label") || "时间片") + "应填 " + input.min + " 到 " + input.max + " 的整数。");
      input.focus();
      return;
    }
  }
  const tasks = [0,1,2].map(i => Object.fromEntries(taskFields.map(key => [key, byId(key+i).valueAsNumber])));
  try {
    const request = async mode => {
      const response = await fetch("/api/simulate", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({mode,tasks,quantum:mode === "rr" ? byId("quantum").valueAsNumber : 2})});
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      return data;
    };
    const other = {preempt:"priority",priority:"preempt",rr:"fcfs",fcfs:"rr"}[algorithm];
    const [data, reference] = await Promise.all([request(algorithm), request(other)]);
    if (version !== revision) return;
    displaySimulation(data);
    const delta = (v,u) => v === u ? "相同" : (v > u ? "增加 " : "减少 ") + micros.format(Math.abs(v-u)) + " 格";
    const total = d => d.metrics.reduce((sum,t) => sum + t.wait,0);
    setText("tradeoff", "同一批任务，与" + rules[other][0] + (other === "rr" ? "（时间片 " + byId("quantum").value + "）" : "") +
      "相比，B 的首次响应时间" + delta(data.metrics[1].response,reference.metrics[1].response) +
      "，A 的等待时间" + delta(data.metrics[0].wait,reference.metrics[0].wait) +
      "，平均等待时间" + delta(total(data)/3,total(reference)/3) + "。");
  } catch (e) {
    if (version === revision) setText("lab-error", "计算失败，请检查服务并重试。" + e.message);
  }
}
function preset() {
  const [rows,question] = presets[byId("preset").value];
  rows.forEach((row,i) => taskFields.forEach((key,j) => { byId(key+i).value = row[j]; }));
  byId("quantum").value = 2;
  setText("challenge", question);
}
byId("preset").onchange = () => { preset(); calculate(); };
preset();
for (const input of document.querySelectorAll("#lab input")) input.oninput = () => {
  invalidate();
  setText("challenge", "自定义任务。换一种算法重新计算，对比响应与平均等待。");
};
for (const btn of document.querySelectorAll("[data-alg]")) btn.onclick = () => {
  algorithm = btn.dataset.alg;
  for (const item of document.querySelectorAll("[data-alg]")) item.setAttribute("aria-pressed", String(btn === item));
  calculate();
};
byId("recalc").onclick = calculate;
byId("back").onclick = () => { stopClock(); showStep(frame-1); };
byId("forward").onclick = () => { stopClock(); showStep(frame+1); };
byId("reset").onclick = () => { stopClock(); showStep(0); };
byId("play").onclick = () => {
  if (timer !== null) return stopClock();
  if (frame === simulation.frames.length - 1) showStep(0);
  setText("play","暂停");
  timer = setInterval(() => showStep(frame+1), 900);
};
byId("source-view").ontoggle = async e => {
  if (!e.target.open) return;
  try {
    const res = await fetch("/scheduler.hpp");
    if (!res.ok) throw Error();
    setText("source-code", await res.text());
  } catch { setText("source-code","无法读取 scheduler.hpp，请检查项目目录。"); }
};
