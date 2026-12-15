"use strict";

// The same facts are also written to the standalone report by analyze.cpp.
function auditRun(run) {
  const s = run.summary;
  byId("audit-box").hidden = !s;
  const box = byId("audit-output");
  box.replaceChildren();
  if (!s) return;
  const say = text => box.append(element("p",text));
  const id = s.identity;
  if (id?.kernel_tid) say("本地 TID " + id.local_tid + " → 内核 TID " + id.kernel_tid +
    "。在原始事件中按后一个编号查找目标。");
  if (s.window_start_ns) say("计时窗口 " + s.window_start_ns + " 至 " + s.window_end_ns +
    " ns。两端都要在窗口内，排除 " + s.diagnostics.outside_window + " 组窗口外配对。");
  if (s.capture_stats) {
    const a = s.capture_stats;
    say("发送尝试 " + a.attempts + " 次，收到 " + a.received + " 条，丢失 " + a.drops +
      " 条，文件事件 " + s.event_rows + " 条。质量检查" + (s.quality?.state === "pass" ?
        "通过。" : "待复核。" + (s.quality?.issues || []).join("，")));
  }
  if (s.thread_cpu_ns) say("线程实际 CPU 用时　" + s.thread_cpu_ns.map((t,i) =>
    (i ? "竞争者 " + i : "目标") + " " + micros.format(t/1e6) + " ms").join("　") +
    "。按各线程的执行时钟测量，睡眠不计入。目标会主动睡眠，不能从用时直接倒推权重。");
  else say("这份历史输入没有记录线程 CPU 用时。可运行新版真实观测。");
  if (s.affinity_steps) say("实际改绑 " + s.affinity_steps.length + " 次。下列事件独立来自内核，两个计数可能不等。");
  if (!s.migrations.length) say("窗口内未观测到目标迁移。允许使用多颗 CPU 并不要求发生迁移。");
  for (const m of s.migrations) say("原始第 " + m.line + " 行 · " + m.ns + " ns · 线程 " + m.tid +
    " 从 CPU " + m.from_cpu + " 移到 CPU " + m.to_cpu);
}

const tasks = [
  ["01　谁先用上 CPU？","在调度观测中运行教学样例，查看第 2、3、5 行。线程 1001 的等待时间是多少？",
   ["40 µs","300 µs","300,000 µs"],1,"第 3 行是 2002。用第 5 行减第 2 行，得到 300,000 ns，再除以 1,000。"],
  ["02　竞争会让每次等待都更长吗？","在对照分析中选实测存档。与基线相比，同核竞争组的两项统计怎样变化？",
   ["P95 下降，P99 上升","两者都上升","两者都下降"],0,"P95 从 40.822 降至 4.661 µs，P99 从 88.014 升至 3,933.819 µs。少数慢样本在 P99 更明显。"],
  ["03　允许两核等于发生迁移吗？","回放第 1 轮可选两核，展开核对信息。哪一种描述符合日志？",
   ["发生了 199 次迁移","每次同时使用两颗 CPU","199 次切入均在 CPU 1，窗口内未记录迁移"],2,
   "亲和性是允许范围，切入 CPU 是实际位置。跨核迁移需要 migrate 记录支持。"],
  ["04　如何单独考察 nice？","在存档中比较 nice 19 对长尾等待的影响。最合适的参照是哪一组？",
   ["无竞争的基线","同核竞争且目标 nice 0","允许两核的 wide"],1,
   "同核组保留了两条 nice 0 竞争线程和目标的绑核。只改变目标 nice，才更容易解释差异。"]
];
let answers = "";
function resetGrade() {
  byId("save-work").disabled = true;
  setText("score","");
  for (const item of document.querySelectorAll(".feedback")) item.hidden = true;
}
tasks.forEach(([title,prompt,options],i) => {
  const group = element("fieldset","", "sheet");
  group.append(element("legend",title), element("p",prompt));
  options.forEach((label,j) => {
    const line = element("label","");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "q" + i;
    input.value = j;
    input.onchange = resetGrade;
    line.append(input,document.createTextNode(label));
    group.append(line);
  });
  const output = element("p","","feedback");
  output.hidden = true;
  group.append(output);
  byId("assignments").append(group);
});
byId("grade").onclick = () => {
  const fields = [...document.querySelectorAll("#assignments fieldset")];
  const pick = fields.map(f => f.querySelector(":checked"));
  if (pick.includes(null)) {
    setText("score","请先完成第 " + (pick.indexOf(null)+1) + " 题");
    fields[pick.indexOf(null)].querySelector("input").focus();
    return;
  }
  let score = 0;
  answers = tasks.map(([title,question,options,key,why],i) => {
    const choice = Number(pick[i].value);
    const correct = choice === key;
    if (correct) score += 25;
    const text = (correct ? "正确。" : "再核对一次。") + why;
    const output = fields[i].querySelector(".feedback");
    output.textContent = text;
    output.hidden = false;
    return ["## " + title,question,"我的选择　" + options[choice],text].join("\n\n");
  }).join("\n\n");
  setText("score", "客观题得分　" + score + " / 100");
  byId("save-work").disabled = false;
};
byId("save-work").onclick = () => {
  const text = "# SchedLens 课堂记录\n\n" + byId("score").textContent + "\n\n" + answers + "\n";
  const link = element("a","");
  link.href = URL.createObjectURL(new Blob([text], {type:"text/markdown;charset=utf-8"}));
  link.download = "SchedLens-课堂记录.md";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
