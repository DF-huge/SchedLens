"use strict";
const quantiles=[50,95,99];
function series(mode){
 const rounds=Array.from({length:5},(_,i)=>runs["r"+(i+1)+"-"+mode]);
 const values=rounds.flatMap(r=>r.samples).sort((a,b)=>a.ns-b.ns);
 const tail=values.filter(s=>s.ns>1e6);
 const median=p=>rounds.map(r=>r.rank(p).ns).sort((a,b)=>a-b)[2];
 return {mode,rounds,values,tail,median,share:100*tail.length/values.length};
}
function contrast(a,b){
 const ca=a.config,cb=b.config;
 const fields=[["竞争线程数",x=>x.competitor_count],["初始 CPU",x=>x.actual_target_cpus?.join("/")],["目标 nice",x=>x.actual_nice],["休眠 ms",x=>x.sleep_ms],["计划时长 s",x=>x.seconds]];
 const changed=[],same=[];
 for(const [label,get] of fields){
   const x=get(ca),y=get(cb);
   if(x===y)same.push(label+" "+x);else changed.push(label+" "+x+" → "+y);
 }
 return `改变了 ${changed.join("，")||"0 项"}。保持一致的有${same.join("，")}。${changed.length>1?"多项设置同时变化，无法单独判断其中一项的作用。":changed[0]?.startsWith("初始")?"更多可选 CPU 可能提供避开同核竞争的机会，请核对实际切入位置。":changed[0]?.startsWith("目标")?"nice 越大，普通调度下的相对权重通常越低。权重影响竞争份额，无法预测单次等待。":changed.length?"持续运行的对手可能改变唤醒时 CPU 的空闲状态和排队情况。记录没有直接测量空闲状态深度。":"相同条件下也会出现轮间波动。"}`;
}
function cpuCounts(arr){
 const table={};
 for(const s of arr)table[s.end.cpu]=(table[s.end.cpu]||0)+1;
 return Object.entries(table).map(([id,n])=>"CPU "+id+" × "+n).join("　");
}
const delta=(a,b)=>`${b>a?"+":""}${fmt(b-a)}${a?" ("+fmt((b/a-1)*100,2)+"%)":" (起点为零)"}`;
function analysis(){
 const a=series(state.a),b=series(state.b),all=[a,b],colors=["#a9a1ff","#ffbd64"];
 const log=state.log!==false;
 const max=Math.max(...all.map(x=>x.values.at(-1).ns));
 const xval=n=>log?Math.log10(1+n/1000)/Math.log10(1+max/1000):n/max;
 const inv=f=>log?(Math.pow(1+max/1000,f)-1)*1000:max*f;
 const mark=(x,y,v)=>`<text x="${x}" y="${y}" text-anchor="middle">${v}</text>`;
 const chart=(title,body,ticks,unit="")=>`<section><h2>${title}</h2><svg viewBox="0 0 560 231" class="chart" role="img" aria-label="${title}">${[0,1,2,3,4].map(i=>`<path stroke="#393949" d="M42 ${190-i*42}H522"/>`).join("")}
 ${unit}${body}${ticks.map((v,i)=>mark(42+i*480/(ticks.length-1),215,v)).join("")}</svg></section>`;
 const xticks=[0,.25,.5,.75,1].map(v=>fmt(inv(v)/1000,1));
 const layer=fn=>all.map((x,i)=>`<g data-group="${i}" fill="${colors[i]}">${fn(x,i)}</g>`).join("");
 const tip=(i,v)=>`<title>${labels[all[i].mode]} · ${v}</title>`;
 const dist=cc=>chart((cc?"CCDF · 超过":"CDF · 不超过")+"阈值的比例　/　µs",
 layer(({values},i)=>{
  let y=cc?22:190;
  const points=values.map((s,j)=>{
    y=190-168*(cc?1-(j+1)/values.length:(j+1)/values.length);
    return `H${42+480*xval(s.ns)}V${y}`;
  }).join("");
  return `<path fill="none" stroke="${colors[i]}" stroke-width="2.4" d="M42 ${cc?22:190}${points}H522"/>`;
 }),xticks,mark(20,27,"100%")+mark(20,193,"0%"));
 const hist=chart("等待分布 · 样本占比　/　µs",layer(({values},i)=>{
  const bins=Array(20).fill(0);
  for(const s of values)bins[Math.min(19,Math.floor(xval(s.ns)*20))]++;
  return bins.map((n,k)=>`<rect x="${42+24*k+i*10}" y="${190-n*168/values.length}" width="10" height="${n?Math.max(1,n*168/values.length):0}">${tip(i,fmt(inv(k/20)/1000)+"–"+fmt(inv((k+1)/20)/1000)+" µs · "+n+" 组")}</rect>`).join("");
 }),xticks,mark(20,27,"100%")+mark(20,193,"0%"));
 const dots=chart("每轮 P99　/　µs · 点击回放",layer(({rounds},i)=>rounds.map((r,j)=>`<circle cx="${42+j*120+i*12-6}" cy="${190-168*xval(r.rank(99).ns)}" r="6" data-replaykey="${r.key}">${tip(i,"第 "+(j+1)+" 轮 · "+time(r.rank(99).ns))}</circle>`).join("")),["轮 1","轮 2","轮 3","轮 4","轮 5"],[0,2,4].map(k=>mark(26,184-k*42,fmt(inv(k/4)/1000,0))).join(""));
 const r=b.rounds[state.round-1],n=r.sorted.length,first=r.sorted.findIndex(s=>s.ns>1e6);
 stage.innerHTML=`<div class="hero"><div><small>实测存档　/　每组五轮</small><h1>性能分析</h1><p>增加两个竞争线程后，为什么 P95 降了，P99 却升了？</p></div><button id="challenge">查看基线与竞争案例</button></div>
 <div class="row"><label class="keyA">A <select id="a">${options(labels,a.mode)}</select></label>
 <label class="keyB">B <select id="b">${options(labels,b.mode)}</select></label>
 <button id="scale">${log?"对数 log(1 + µs) → 线性":"线性 → 对数"}</button><button id="saveStats">导出两组 CSV</button></div>
 <section class="sheet"><h2>五轮分位数的中位数　/　µs</h2>
 ${quantiles.map(p=>`<div class="metric"><b>P${p}</b><div>${all.map((x,i)=>`<div data-group="${i}"><i style="width:${pct(xval(x.median(p)),1)};background:${colors[i]}"></i>${fmt(x.median(p)/1000)}</div>`).join("")}</div><strong>${delta(a.median(p)/1000,b.median(p)/1000)}</strong></div>`).join("")}
 <p>五轮合并后，超过 1 ms 的样本从 ${a.tail.length} / ${a.values.length}（${fmt(a.share,2)}%）变为 ${b.tail.length} / ${b.values.length}（${fmt(b.share,2)}%），变化 ${b.tail.length-a.tail.length} 组、${fmt(b.share-a.share,2)} 个百分点。</p>
 <p>${contrast(a.rounds[0],b.rounds[0])}</p></section>
 <section class="sheet"><div class="row"><h2>B 组单轮 · 从短到长</h2><select id="single" aria-label="选择轮次">${options({1:"第一轮",2:"第二轮",3:"第三轮",4:"第四轮",5:"第五轮"},state.round)}</select>${quantiles.map(p=>`<button data-q="${p}">P${p}</button>`).join("")}<button class="accent" id="locate">追溯该样本 →</button></div>
 <p>${n} 组中，${first<0?"没有超过 1 ms 的样本":`第 ${first+1}～${n} 位的 ${n-first} 组超过 1 ms`}。P95 落在第 ${Math.ceil(.95*n)} 位，P99 落在第 ${Math.ceil(.99*n)} 位。分位点左边的等待再短，也无法代表它右边的慢样本。</p>
 <div class="ordered">${r.sorted.map((s,i)=>`<button data-sort="${i}" style="height:${pct(xval(s.ns),1)};background:${s.ns>1e6?"#fa9da6":"#aea4eb"}" title="第 ${i+1} 位 · ${time(s.ns)}"></button>`).join("")}</div>
 <input type="range" id="position" min="1" max="${n}" value="${Math.ceil(.95*n)}" aria-label="排序位次"><strong id="readout"></strong></section>
 <p id="inspect">移动到曲线上可读取同一阈值下两组的累计比例。紫色为 A，橙色为 B。</p>
 <div class="split">${dist(false)}${dist(true)}${hist}${dots}</div>
 <div class="split">${all.map((x,i)=>`<section><h2 class="${i?"keyB":"keyA"}">${labels[x.mode]} · 五轮切入</h2><p>${cpuCounts(x.values)}</p>
 <h3>超过 1 ms · ${x.tail.length} 组</h3><div class="longlist">${x.tail.slice().reverse().map(s=>`<button data-long="${s.key}" data-line="${s.wake.line}">第 ${s.key[1]} 轮 · 行 ${s.wake.line} → ${s.end.line}　${time(s.ns)} ↗</button>`).join("")||"本组没有长等待"}</div></section>`).join("")}</div>
 <a href="#course">返回教学实验 →</a>`;
 $("challenge").onclick=()=>{state.round=1;compare("baseline","load")};
 for(const id of ["a","b"])$(id).onchange=e=>{state[id]=e.target.value;analysis()};
 $("scale").onclick=()=>{state.log=!log;analysis()};
 $("single").onchange=e=>{state.round=+e.target.value;analysis()};
 const cursor=i=>{
  $("position").value=i;
  const s=r.sorted[i-1];
  $("readout").textContent=`第 ${i} 位 · ${time(s.ns)} · 原始行 ${s.wake.line} → ${s.end.line}`;
  document.querySelectorAll("[data-sort]").forEach(el=>el.classList.toggle("picked",+el.dataset.sort===i-1));
  $("locate").onclick=()=>viewSample(r.key,s);
  recordAction("compare");
 };
 $("position").oninput=e=>cursor(+e.target.value);
 for(const el of document.querySelectorAll("[data-q]"))el.onclick=()=>cursor(Math.ceil(n*+el.dataset.q/100));
 for(const el of document.querySelectorAll("[data-sort]"))el.onclick=()=>cursor(+el.dataset.sort+1);
 for(const el of document.querySelectorAll("[data-replaykey]"))el.onclick=()=>viewSample(el.dataset.replaykey,null,99);
 for(const el of document.querySelectorAll("[data-long]"))el.onclick=()=>viewSample(el.dataset.long,runs[el.dataset.long].samples.find(s=>s.wake.line==el.dataset.line));
 for(const el of document.querySelectorAll("[data-group]")){
  el.onmouseenter=()=>document.querySelectorAll("[data-group]").forEach(v=>v.classList.toggle("dim",v.dataset.group!==el.dataset.group));
  el.onmouseleave=()=>document.querySelectorAll(".dim").forEach(v=>v.classList.remove("dim"));
 }
 for(const svg of [...document.querySelectorAll(".chart")].slice(0,2))svg.onpointermove=e=>{
  const x=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse()).x;
  const limit=inv(Math.min(1,Math.max(0,(x-42)/480)));
  $("inspect").textContent="≤ "+time(Math.round(limit))+"　"+all.map(g=>labels[g.mode]+" "+fmt(100*g.values.filter(s=>s.ns<=limit).length/g.values.length,2)+"%").join("　");
 };
 $("saveStats").onclick=()=>save("comparison.csv","run,n,p50_ns,p95_ns,p99_ns,over_1ms\n"+all.flatMap(x=>x.rounds.map(t=>[t.key,t.samples.length,...quantiles.map(p=>t.rank(p).ns),t.samples.filter(s=>s.ns>1e6).length].join(","))).join("\n"),"text/csv");
 cursor(Math.ceil(.95*n));
}

function buildReport(r){
 const c=r.config,st=r.stats,s=r.rank(100),t=traceOf(r,s),tail=r.samples.filter(v=>v.ns>1e6);
 const other=/^r/.test(r.key)?runs["r"+r.key[1]+"-"+(r.mode==="load"?"baseline":"load")]:null;
 const title="SchedLens · "+(labels[r.mode]||guides[r.mode])+" / "+r.key;
 const link=(name,data)=>`<a download="${name}" href="data:text/plain;charset=utf-8,${encodeURIComponent(data)}">${name}</a>　`;
 const rawLines=r.raw.split("\n");
 const parts=[
 ["实验目的与环境",`${guides[r.mode]} ${r.key==="fixture"?"教学算例":r.key==="live"?"本机 Linux 实测":"Ubuntu 24.04 · WSL2 存档"}。内核线程号 ${r.tid}。`],
 ["实验参数与实际配置",`<pre>${esc(JSON.stringify(c,null,2))}</pre>`],
 ["调度延迟统计",`本轮 ${r.samples.length} 组。${quantiles.map(p=>"P"+p+" "+time(r.rank(p).ns)).join("　")}。`],
 ["延迟分布",`超过 1 ms 的有 ${tail.length} 组，占 ${fmt(100*tail.length/r.samples.length,2)}%。最长值是 P50 的 ${r.rank(50).ns?fmt(s.ns/r.rank(50).ns,2)+" 倍":"比值不可用"}。`],
 ["CPU 调度行为",`切入分布　${cpuCounts(r.samples)}。最长等待期间目标迁移 ${t.moves.length} 次，所在 CPU 中间切换 ${t.relevant.length} 次。`],
 ["最长等待追溯",`第 ${s.wake.line} → ${s.end.line} 行。${s.end.ns} − ${s.wake.ns} = ${s.ns} ns（${time(s.ns)}）。按连续切换重建的区间　${[...t.totals].map(([id,d])=>tidName(id)+" "+time(d)).join("，")}。<details><summary>关联事件</summary><pre>${esc(t.events.map(e=>e.line+" "+rawLines[e.line-1]).join("\n"))}</pre></details>`],
 ["对照与可能原因",other?`以 ${other.key} 为参照，P99 变化 ${delta(other.rank(99).ns/1000,r.rank(99).ns/1000)} µs。${contrast(other,r)}`:"本次没有绑定配套对照。请用相同环境和时长单独改变一项配置后再比较。"],
 ["样本质量与一致性",st?`尝试 ${st.attempts}，收到 ${st.received}，丢失 ${st.drops}。内核与离线配对一致 ${r.matched} / ${r.samples.length}。${r.pass?"通过配对与计数检查":"需复核，请勿直接纳入汇总"}。<pre>${esc(JSON.stringify(st,null,2))}</pre>`:"教学样例没有内核计数。"],
 ["结论与范围",`本轮${tail.length?"出现毫秒级长等待，需要结合 P99 与最大值检查尾部":"没有超过 1 ms 的等待"}。单轮结果仅适用于当前环境。调度区间可能包含中断或虚拟机暂停，不能据此断定唯一原因。`],
 ["关联源码与数据",`<p>采集 src/sched.bpf.c → 保存 src/collector.cpp → 配对与统计 src/analyze.cpp → 回放 web/trace.js</p>${link("events.jsonl",r.raw)}${link("samples.csv",r.csv)}${link("config.json",JSON.stringify(c,null,2))}${link("trace.js",parseTrial.toString()+"\n"+traceOf.toString())}`]
 ];
 return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{max-width:820px;margin:auto;padding:4vw;font:17px/1.8 system-ui;color:#272539}h2{border-top:1px solid #ccc;padding-top:1em;font-size:21px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f5fb;padding:16px}a{display:inline-block}</style><h1>${esc(title)}</h1>${parts.map(([h,v],i)=>`<h2>${i+1}　${h}</h2>${v}`).join("")}`;
}
function exportReport(){save(run.key+"-analysis.html",run.analysis??=buildReport(run),"text/html")}
