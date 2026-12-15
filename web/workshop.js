"use strict";
const algorithms={fcfs:"先来先服务",rr:"时间片轮转",priority:"非抢占优先级",preempt:"抢占优先级"};
const presets={
 "紧急任务抢占":[[0,5,3],[1,2,1],[2,1,2]],
 "长任务阻塞短任务":[[0,10,3],[1,1,2],[2,1,2],[3,1,2]],
 "低优先级等待":[[0,4,9],[0,2,1],[1,3,2],[2,3,1],[4,3,1]]
};
const taskName=i=>i<0?"空闲":"ABCDEFGH"[i];
const defaultTasks=()=>Object.values(presets)[0].map(v=>v.slice());
let tasks=defaultTasks(),quantum=2,labTimer,tick=0,active="preempt";
function validTasks(t,q){
 return Array.isArray(t)&&t.length>=1&&t.length<=8&&t.every(row=>Array.isArray(row)&&row.length===3&&row.every((n,j)=>Number.isInteger(n)&&n>=(j?1:0)&&n<=(j===2?9:12)))&&Number.isInteger(q)&&q>=1&&q<=6;
}
function lab(){
 const model=tasks.map(([arrival,burst,priority])=>({arrival,burst,priority}));
 const outcomes=Object.fromEntries(Object.keys(algorithms).map(k=>[k,simulateOffline(model,k,quantum)]));
 const total=outcomes.fcfs.frames.length;
 tick=Math.min(total-1,tick);
 stage.innerHTML=`<div class="hero"><div><small>教学仿真　/　单 CPU · 离散时间 · 零切换开销</small>
 <h1>谁先获得 CPU？</h1><p>四种算法使用同一组任务。数字越小优先级越高。Linux 的 nice 调节相对权重。</p></div>
 <div class="row">${Object.keys(presets).map(k=>`<button data-preset="${k}">${k}</button>`).join("")}</div></div>
 <section class="sheet"><div class="row"><button id="runLab" class="accent">播放</button><button id="backLab">上一步</button><button id="stepLab">下一步</button><button id="resetLab">归零</button>
 <strong id="clock"></strong><select aria-label="分析算法" id="algorithm">${options(algorithms,active)}</select><a href="#course">教学任务 →</a></div>
 <input type="range" id="labSeek" min="0" max="${total-1}" value="${tick}" aria-label="模拟时间">
 ${Object.entries(outcomes).map(([k,result])=>`<div class="gantt"><button data-algo="${k}">${algorithms[k]}</button><div>${result.frames.map((f,i)=>`<button data-tick="${i}" data-track="${k}" title="第 ${i} 格 · ${taskName(f.running)} · ${f.reason}" style="background:${palette[f.running%palette.length]||"#a8a8b2"}">${taskName(f.running)}</button>`).join("")}</div></div>`).join("")}
 <div id="queues"></div><div id="decision" aria-live="polite"></div></section>
 <div class="split"><section><h2>任务配置</h2>
 <p>到达 0～12 格，工作量 1～12 格，优先级 1～9。修改数值后按回车或点空白处生效。</p>
 <div class="inputs"><b>任务</b><b>到达</b><b>工作量</b><b>优先级</b><b></b>
 ${tasks.map((row,i)=>`<strong>${taskName(i)}</strong>${row.map((n,j)=>`<input type="number" data-cell="${i},${j}" aria-label="${taskName(i)} ${["到达","工作量","优先级"][j]}" min="${j?1:0}" max="${j===2?9:12}" value="${n}">`).join("")}<button data-del="${i}" ${tasks.length===1?"disabled":""} aria-label="删除任务 ${taskName(i)}">−</button>`).join("")}</div>
 <div class="row"><button id="newTask" ${tasks.length>=8?"disabled":""}>添加任务</button><label>时间片 <select id="quantum">${options({1:1,2:2,3:3,4:4,5:5,6:6},quantum)}</select></label><button id="shuffle">随机仿真</button>
 <button id="store">保存配置</button><button id="restore">恢复配置</button></div><p id="labNote"></p></section>
 <section><h2>截至本格结束的指标</h2><div class="tableWrap"><table><thead><tr><th>算法</th><th>等待</th><th>响应</th><th>周转</th><th>利用率</th><th>切换</th></tr></thead><tbody id="scores"></tbody></table></div>
 <p>前三项按已完成任务取平均，单位为时间格。等待等于周转减工作量，响应从到达算到首次运行。切换只统计相邻格的不同非空闲任务。</p>
 <details><summary>查看算法实现 · JS 与 C++</summary><pre>${esc(simulateOffline.toString()+"\n\n"+sourceCode)}</pre></details></section></div>`;
 function pause(){clearInterval(labTimer);labTimer=null;$("runLab").textContent="播放"}
 function update(){
  const f=outcomes[active].frames[tick],done=tick===total-1;
  $("clock").textContent=`t = ${tick} → ${tick+1} / ${total}`;
  $("labSeek").value=tick;$("algorithm").value=active;
  $("stepLab").disabled=done;$("backLab").disabled=tick===0;
  for(const b of document.querySelectorAll("[data-tick]")){
   b.classList.toggle("current",+b.dataset.tick===tick);
   b.classList.toggle("future",+b.dataset.tick>tick);
  }
  for(const b of document.querySelectorAll("[data-algo]"))b.setAttribute("aria-pressed",b.dataset.algo===active);
  const list=ids=>ids.map(taskName).join(" → ")||"无",idx=model.map((_,i)=>i);
  let slice="—";
  if(active==="rr"&&f.running>=0){
   let used=1;
   for(let j=tick-1;j>=0&&outcomes.rr.frames[j].running===f.running;j--)used++;
   slice=f.remaining[f.running]?quantum-1-(used-1)%quantum:0;
  }
  $("queues").innerHTML=[["正在执行",taskName(f.running)],["就绪队列",list(f.waiting)],["尚未到达",list(idx.filter(i=>model[i].arrival>tick))],["格末完成",list(idx.filter(i=>!f.remaining[i]))],["格末片余量",slice]].map(([l,v])=>`<div><label>${l}</label><strong>${v}</strong></div>`).join("");
  $("decision").innerHTML=`<em>${algorithms[active]}　${f.reason}</em><p>格末剩余工作量　${f.remaining.map((v,i)=>taskName(i)+" "+v).join("　")}</p>`;
  $("scores").innerHTML=Object.entries(outcomes).map(([k,o])=>{
   const complete=o.metrics.filter(v=>v.finish<=tick+1);
   const mean=key=>complete.length?fmt(complete.reduce((n,v)=>n+v[key],0)/complete.length,2):"—";
   const ids=o.frames.slice(0,tick+1).map(v=>v.running);
   const swaps=ids.filter((v,i)=>i>0&&v>=0&&ids[i-1]>=0&&ids[i-1]!==v).length;
   return `<tr><td>${algorithms[k]}</td><td>${mean("wait")}</td><td>${mean("response")}</td><td>${mean("turnaround")}</td><td>${fmt(100*ids.filter(v=>v>=0).length/ids.length,1)}%</td><td>${swaps}</td></tr>`;
  }).join("");
  if(done)pause();
  recordAction("step");
 }
 const jump=t=>{pause();tick=t;update()};
 $("labSeek").oninput=e=>jump(+e.target.value);
 $("algorithm").onchange=e=>{active=e.target.value;jump(tick)};
 $("runLab").onclick=()=>{
  if(labTimer)return pause();
  if(tick===total-1)jump(0);
  if(total<=1)return;
  $("runLab").textContent="暂停";labTimer=setInterval(()=>{tick++;update()},850);
 };
 if(total===1)$("runLab").disabled=true;
 $("backLab").onclick=()=>jump(tick-1);$("stepLab").onclick=()=>jump(tick+1);$("resetLab").onclick=()=>jump(0);
 for(const b of document.querySelectorAll("[data-tick]"))b.onclick=()=>{active=b.dataset.track;jump(+b.dataset.tick)};
 for(const b of document.querySelectorAll("[data-algo]"))b.onclick=()=>{active=b.dataset.algo;jump(tick)};
 const change=(arr,q=quantum)=>{
  if(!validTasks(arr,q)){$("labNote").textContent="请按提示填写范围内的整数。";return}
  tasks=arr;quantum=q;pause();tick=0;lab();
 };
 for(const b of document.querySelectorAll("[data-preset]"))b.onclick=()=>change(presets[b.dataset.preset].map(row=>row.slice()));
 for(const b of document.querySelectorAll("[data-del]"))b.onclick=()=>change(tasks.filter((_,i)=>i!=b.dataset.del));
 for(const el of document.querySelectorAll("[data-cell]")){
  el.onkeydown=e=>{if(e.key==="Enter")el.blur()};
  el.onchange=()=>{
   const [i,j]=el.dataset.cell.split(","),arr=tasks.map(v=>v.slice());
   arr[i][j]=el.valueAsNumber;
   if(!validTasks(arr,quantum))el.value=tasks[i][j];
   change(arr);
  };
 }
 $("newTask").onclick=()=>change([...tasks,[0,2,2]]);
 $("quantum").onchange=e=>change(tasks,+e.target.value);
 const rand=n=>Math.floor(Math.random()*n);
 $("shuffle").onclick=()=>change(tasks.map(()=>[rand(6),1+rand(8),1+rand(6)]));
 $("store").onclick=()=>{try{localStorage.setItem("sl-config",JSON.stringify({tasks,quantum}));$("labNote").textContent="已保存在当前浏览器。"}catch{$("labNote").textContent="浏览器未开放本地存储。"}};
 $("restore").onclick=()=>{try{const v=JSON.parse(localStorage.getItem("sl-config"));change(v.tasks,v.quantum)}catch{$("labNote").textContent="没有可恢复的设置。"}};
 update();
}

const lessons=[
 ["醒来就能运行吗","从 TID 判断同一线程的两端事件。唤醒表示已就绪，切入才开始运行。","播放教学样例到切入，核对原始行号。两端相差多少微秒？","等待时间（填数字，单位 µs）","切入时间减唤醒时间，再除以 1,000。中间运行的线程 2002 不属于目标。"],
 ["谁应该获得 CPU","抢占式优先级调度允许优先级更高的任务打断当前任务。","A 的优先级是 3。t = 1 时 B 以优先级 1 到达，谁会运行？进入实验室后点下一步。","任务名（A、B 或 C）","B 的优先级更高，在第 1 格开始时抢占 A。非抢占算法会等 A 完成。"],
 ["竞争会让等待都变长吗","每个分位点取排序后的一个位置，极慢的少数样本可能在该位置的右边。","对比基线和同核竞争。选第一轮，依次查看 P95 与 P99。五轮中位数怎样变化？",["两项均上升","P95 下降，P99 上升","两项均下降"],"第一轮同核竞争的 6 个慢样本从第 194 位开始，P95 和 P99 分处两边。仅凭这组数据无法确定典型等待缩短的原因。"],
 ["如何缩短长尾","亲和性限制线程能在哪些 CPU 上运行。nice 调整普通线程的相对权重。","A 组为同核竞争，保持两个对手。改变 B 组条件，找到 P99 中位数更低的一组。",["同核 nice 10","同核 nice 19","放宽亲和性"],"允许使用另一颗 CPU 后，核对切入分布和 P99。可选 CPU 增加可能减少排队，其他负载下仍需复测。"],
 ["定位异常等待","逐次查看目标排队所在 CPU 的切换，区分事件事实和可能的原因。","播放第 1 轮 nice 19 的最长等待至切入。填写目标 TID 和中间切换数，并选择证据支持的解释。","线程号和切换数（空格隔开）","目标就绪期间其他线程多次切入。同核竞争与较低权重可能有关，无法精确分摊这次等待。"]
];
const notes=lessons.map(()=>({prediction:"",evidence:"",answer:"",comment:"",reason:"",done:false}));
function recordAction(kind){
 const i=state.lesson,n=notes[i];
 if(!n.started)return;
 if(kind==="finish"&&((i===0&&run.key==="fixture")||(i===4&&run.key==="r1-nice19"&&sample===run.rank(100))))
  n.evidence=`${run.key} · TID ${run.tid} · 行 ${sample.wake.line} → ${sample.end.line} · ${time(sample.ns)} · ${trace.relevant.length} 次中间切换`;
 if(kind==="step"&&i===1&&tick===1&&active==="preempt"&&JSON.stringify(tasks)===JSON.stringify(defaultTasks()))
  n.evidence="抢占优先级 · 任务 [到达, 工作量, 优先级] "+JSON.stringify(tasks)+" · t = 1 运行 B";
 if(kind==="compare"){
  if(i===2&&state.a==="baseline"&&state.b==="load"&&state.round===1){
   if(+$("position").value===190)n.p95=true;
   if(+$("position").value===198)n.p99=true;
   if(n.p95&&n.p99)n.evidence=`基线 → 同核竞争 · P95 ${time(series("baseline").median(95))} → ${time(series("load").median(95))} · P99 ${time(series("baseline").median(99))} → ${time(series("load").median(99))}`;
  }
  if(i===3&&state.a==="load"&&state.b==="wide")n.evidence=`竞争线程 2 个 · 同核 → 放宽 · P99 ${time(series("load").median(99))} → ${time(series("wide").median(99))}`;
 }
}
function course(){
 const i=state.lesson,[title,goal,guide,field,explanation]=lessons[i],n=notes[i];
 const count=notes.filter(n=>n.done).length;
 const choices=arr=>options(Object.fromEntries(["请选择",...arr].map((x,j)=>[j?x:"",x])),n.answer);
 stage.innerHTML=`<div class="hero"><div><small>教学实验　/　进度 ${count} / 5</small><h1>从预测到验证</h1><p>先写下判断，再动手查证。操作后点顶部「教学实验」返回，刷新前请下载记录。</p></div><div class="row"><a href="./classic.html">经典版四道基础练习 ↗</a><button id="notebook">下载实验记录</button></div></div>
 <div class="lessonGrid"><div>${lessons.map(([t],j)=>`<button data-lesson="${j}" aria-pressed="${i===j}">${notes[j].done?"✓":"0"+(j+1)}　${t}</button>`).join("")}</div>
 <section class="sheet"><small>实验 0${i+1}　/　${i===1?"算法仿真":i===0?"固定样例":"实测存档"}</small><h2>${title}</h2><p>${goal}</p><h3>${guide}</h3>
 <label>我的预测和理由<textarea id="predict" rows="2" placeholder="我预计……因为……">${esc(n.prediction)}</textarea></label>
 <div class="row"><button id="practice" class="accent">进入实验 →</button><span id="proof">${esc(n.evidence||"等待操作")}</span></div>
 <h3>记录结果</h3>
 ${Array.isArray(field)?`<select id="answer" aria-label="实验结论">${choices(field)}</select>`:`<input id="answer" value="${esc(n.answer)}" placeholder="${field}" aria-label="${field}">`}
 ${i===4?`<select id="reason" aria-label="解释">${options({"":"选择解释",only:"全部等待必然由 nice 导致",possible:"同核竞争与权重可能有关，无法唯一归因"},n.reason)}</select>`:""}
 <button id="verify">验证结果</button><p role="status" id="feedback">${n.done?"已通过。"+explanation:""}</p>
 <label>实验总结<textarea rows="2" id="comment" placeholder="哪条记录支持你的结论？">${esc(n.comment)}</textarea></label>
 <button id="advance">${i===4?"回到第一项":"下一项"} →</button></section></div>`;
 document.querySelectorAll("[data-lesson]").forEach(b=>b.onclick=()=>{state.lesson=+b.dataset.lesson;course()});
 $("advance").onclick=()=>{state.lesson=(i+1)%5;course()};
 $("predict").oninput=e=>n.prediction=e.target.value;
 $("comment").oninput=e=>n.comment=e.target.value;
 for(const k of ["answer","reason"])if($(k))$(k).oninput=e=>{n[k]=e.target.value;if(n.done){n.done=false;document.querySelector("main small").textContent="教学实验　/　进度 "+notes.filter(v=>v.done).length+" / 5";document.querySelector('[aria-pressed=true][data-lesson]').textContent="0"+(i+1)+"　"+title}$("feedback").textContent=""};
 $("practice").onclick=()=>{
  if(!n.prediction.trim())return $("feedback").textContent="先写下你的预测，猜错也没关系。";
  n.started=true;
  if(i===0)return viewSample("fixture");
  if(i===1){tasks=defaultTasks();active="preempt";tick=0;quantum=2;return go("lab")}
  state.round=1;
  if(i===2)return compare("baseline","load");
  if(i===3)return compare("load","nice19");
  viewSample("r1-nice19");
 };
 $("verify").onclick=()=>{
  if(!n.evidence)return $("feedback").textContent="还缺操作记录。请按上方任务说明完成实验，再回来验证。";
  const r=runs["r1-nice19"],s=r.rank(100),ans=n.answer.trim().toUpperCase().replace(/\s+/g," ");
  const expected=[String(runs.fixture.rank(100).ns/1000),"B",lessons[2][3][1].toUpperCase(),lessons[3][3][2],r.tid+" "+traceOf(r,s).relevant.length];
  n.done=ans===expected[i]&&(i!==4||n.reason==="possible");
  if(n.done)course();else $("feedback").textContent="还需核对。"+goal;
 };
 $("notebook").onclick=()=>save("SchedLens-学习记录.md",`# SchedLens 实验记录\n\n完成 ${count} / 5\n\n`+notes.map((v,j)=>`## ${j+1} ${lessons[j][0]}　${v.done?"通过":"待完成"}\n\n预测与理由　${v.prediction}\n\n配置与证据　${v.evidence}\n\n作答　${v.answer} ${v.reason==="possible"?"竞争与权重可能有关":v.reason==="only"?"全部归因于 nice":""}\n\n总结　${v.comment}`).join("\n\n"),"text/markdown");
}
