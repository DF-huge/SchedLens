"use strict";
const $=id=>document.getElementById(id);
const stage=$("stage"),offline=!!window.SL_DATA;
const esc=s=>String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const labels={baseline:"单线程基线",load:"同核竞争",wide:"放宽亲和性",nice10:"同核 nice 10",nice19:"同核 nice 19"};
const modes=Object.keys(labels);
const guides={
  baseline:"目标绑定一颗 CPU，没有额外对手。它醒来就能立即执行吗？",
  load:"加入两条持续计算的线程。多数等待和少数慢等待会一起变长吗？",
  wide:"保留两名对手，只放宽目标的绑核范围。实际会在哪颗 CPU 上切入？",
  nice10:"同核竞争保持不变，目标 nice 从 0 调到 10。相对权重降低，长等待怎样变化？",
  nice19:"同核竞争保持不变，目标 nice 调到 19。低权重能解释每一次等待吗？",
  fixture:"固定教学样例。找到同一目标的唤醒和切入，排除其他线程。",
  migrate:"每完成 10 份工作，尝试切换目标的绑核。实际改绑和内核迁移应分别核对。"
};
const names={wake_new:"新建唤醒",wake:"唤醒",migrate:"迁移",switch:"切换"};
const fmt=(v,d=3)=>Number(v.toFixed(d)).toLocaleString("en-US",{maximumFractionDigits:d});
const time=n=>n==null?"未知":n>=1e9?fmt(n/1e9)+" s":n>=1e6?fmt(n/1e6,6)+" ms":n>=1e3?fmt(n/1e3)+" µs":n+" ns";
const tidName=id=>id==null?"未知":id===0?"空闲":"TID "+id;
const options=(obj,value)=>Object.entries(obj).map(([k,v])=>`<option value="${k}" ${k==value?"selected":""}>${v}</option>`).join("");
const pct=(v,total)=>100*v/(total||1)+"%";
const palette=["#bba1ff","#75c5ea","#ef899f","#dce291","#d2b99a"];
const runs={}, state={key:"r1-nice19",rank:100,custom:null,at:0,playing:false,speed:1,zoom:1,left:0,highlight:null,a:"baseline",b:"load",round:1,lesson:0};
let page="",frame,run,sample,trace,colors,sourceCode,liveBusy=false,liveNote="";
function save(name,text,type="text/plain"){
 const a=document.createElement("a");a.download=name;a.href=URL.createObjectURL(new Blob([text],{type:type+";charset=utf-8"}));
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
function useRun(key,rank=100,custom=null){
 Object.assign(state,{key,rank,custom,at:0,left:0,zoom:1,highlight:null});
 run=runs[key];sample=custom||run.rank(rank);trace=traceOf(run,sample);
 colors=new Map([...new Set(trace.spans.map(s=>s.tid))].map((id,i)=>[id,id==null?"#485165":id===0?"#515969":palette[i%palette.length]]));
}
function go(dest){
 if(location.hash==="#"+dest) route();else location.hash=dest;
}
function viewSample(key,s=null,rank=100){if(/^r[1-5]-/.test(key))state.round=+key[1];useRun(key,rank,s);go("observe")}
function compare(a,b){Object.assign(state,{a,b});go("compare")}
function route(){
 stop();clearInterval(labTimer);
 page=location.hash.slice(1)||"home";
 if(!["home","observe","lab","compare","course"].includes(page))page="home";
 document.querySelectorAll("nav a").forEach(a=>a.setAttribute("aria-current",a.hash==="#"+page?"page":"false"));
 if(page==="home"){useRun("r1-nice19");viewer(true)}
 if(page==="observe")viewer(false);
 if(page==="lab")lab();
 if(page==="compare")analysis();
 if(page==="course")course();
 window.scrollTo(0,0);
}
const moduleInfo=[
 ["Linux 调度事件","线程状态变化 → 调度记录","sched_wakeup / sched_switch / sched_migrate_task","Linux · sched 切换与唤醒观测点"],
 ["eBPF 观测点","内核上下文 → 事件时间与 CPU","struct event · ctx->pid / next_pid","src/sched.bpf.c · on_wakeup / on_switch"],
 ["哈希表配对","唤醒起点 → 首次切入的配对","pending · 线程号 → 起点时间","src/sched.bpf.c · bpf_map_lookup_elem"],
 ["环形缓冲区","事件结构体 → 顺序传输的字节","BPF_MAP_TYPE_RINGBUF · events","src/sched.bpf.c · emit"],
 ["C++ 收集器","记录字节 → 按类型解读的字段","include/event.h · struct event","src/collector.cpp · ring_buffer__consume / on_event"],
 ["JSONL 原始记录","事件字段 → 每行一条可复查记录","type / ns / tid / next","src/collector.cpp · on_event"],
 ["离线分析器","唤醒和切换 → 等待时间分布","samples.csv / summary.json","src/analyze.cpp · nearest_rank"],
 ["可视化报告","配对与分位点 → 原始证据","时间线 / 表格 / HTML","web/trace.js · traceOf"]
];
function scenario(){
 const c=run.config, key=run.key, demo=key==="fixture", current=key==="live";
 return `<section class="config"><div class="row"><h2>实验条件</h2>
 <select id="round" aria-label="回放轮次">${options({1:"第 1 轮",2:"第 2 轮",3:"第 3 轮",4:"第 4 轮",5:"第 5 轮"},state.round)}</select>
 <button id="example" class="${demo?"marked":""}">教学样例</button>
 ${offline?"":'<button id="liveToggle">本机采集</button>'}</div>
 <div class="modes">${modes.map(m=>`<button data-case="${m}" aria-pressed="${!current&&m===run.mode}">${labels[m]}</button>`).join("")}</div>
 <div class="plan"><div>${(c.actual_target_cpus||[0,1]).map(cpu=>`<div class="lane"><b>CPU ${cpu}</b><span>目标 · ${demo?"样例":"nice "+c.actual_nice}</span>${(c.competitors||[]).filter(t=>t.actual_cpus.includes(cpu)).map((t,i)=>`<i>对手 ${i+1} · nice ${t.actual_nice}</i>`).join("")}</div>`).join("")}</div>
 <div><b>${demo?"样例模拟两颗调度 CPU":`可用 ${c.available_cpus?.length??"未知"} 颗 · 目标初始允许 ${c.actual_target_cpus?.length??"未知"} 颗 · ${c.competitor_count} 个对手`}</b><p>${guides[run.mode]}</p></div></div>
 ${offline?"":`<div id="livePanel" ${current||liveBusy||liveNote?"":"hidden"}><div class="row">待采集配置 <select aria-label="待采集配置" id="liveMode">${options({...labels,migrate:"主动跨核迁移"},run.mode)}</select><button id="startLive" ${liveBusy?"disabled":""}>开始真实采集</button><span id="liveNote">${esc(liveNote)}</span></div><p>仅本机 · 需先在启动终端执行 sudo -v。完成前下方保留当前结果。</p>${runs.live?'<button id="lastLive">打开本页最近实测</button>':""}</div>`}</section>`;
}
function viewer(home){
 const c=run.config, id=run.tid;
 const choices=Object.fromEntries(trace.events.map((e,i)=>[i,`行 ${e.line} · ${names[e.type]} · ${time(e.ns-sample.wake.ns)}`]));
 const n=sample.ns;
 stage.innerHTML=`${home?`<div class="hero"><div><small>LINUX　/　真实内核事件回放</small><h1>线程醒了，为什么还要等 <em>${Math.round(n/1e6)} 毫秒</em>？</h1>
 <p>跟着线程 ${id} 看一次真实的同核竞争。唤醒时它已经就绪，等到切入才获得 CPU。</p></div>
 <div class="row"><button id="experiment" class="accent">开始调度实验　↗</button><a href="#lab">探索算法</a><a href="#principle" id="principleLink">技术原理 ↓</a></div></div>`:scenario()}
 <section id="player" class="player">
 <div class="row top"><small>${state.key==="fixture"?"教学样例":state.key==="live"?"本机实测":"实测存档　/　第 "+state.key[1]+" 轮"}　·　${labels[run.mode]||run.mode}　·　${state.custom?"自选样本":state.rank===100?"最长等待":"P"+state.rank}</small>
 <button id="full">全屏演示 ⛶</button></div>
 <div class="instruments">
 <div><label>目标线程　/　TID ${id}</label><strong id="phase"></strong></div>
 <div><label id="where">CPU ${sample.end.cpu} 正在运行</label><strong id="nowThread"></strong></div>
 <div><label>已等待　/　${time(n)}</label><strong id="elapsed"></strong></div>
 <div><label>中间切换　/　排队所在核</label><strong id="count"></strong></div></div>
 <div class="tracks"><div id="railLabels"></div><div id="plot"><div id="bars"></div><div id="brush" hidden></div><div id="needle"></div></div></div>
 <div class="legend">${[...colors].map(([tid,color])=>`<span><i style="background:${color}"></i>${tidName(tid)}</span>`).join("")}</div>
 <div class="scrub"><input id="seek" aria-label="等待区间" type="range" min="0" max="${Math.max(n,1)}" value="0"></div>
 <div class="row playback">
 <button id="play" class="accent">播放</button><button id="reset" title="从头播放">重播</button>
 <button id="prev">上一个</button><button id="next">下一个</button>
 <select id="jump" aria-label="跳转原始事件">${options(choices,0)}</select>
 <select id="speed" aria-label="播放速度">${options({0.25:"0.25×",0.5:"0.5×",1:"1×",2:"2×",4:"4×"},state.speed)}</select>
 <button id="less" aria-label="缩小">−</button><button id="zoom">1×</button><button id="more" aria-label="放大">＋</button>
 <span id="rate"></span></div>
 <div class="explain"><b id="ev"></b><span id="why"></span></div>
 <div id="verdict" hidden></div></section>
 <p class="hint">拖动轨道框选放大，按住 Shift 拖动平移。点击彩色区间追踪线程，点击事件点跳转。灰色空白表示缺少连续记录。</p>
 ${home?`<div class="facts">${[["25","轮实测"],[fmt(Object.values(runs).filter(r=>/^r/.test(r.key)).reduce((acc,r)=>acc+r.samples.length,0)),"组有效配对"],["5","种实验条件"],["4","种教学算法"],[Object.values(runs).filter(r=>/^r/.test(r.key)).every(r=>r.pass)?"一致":"复核","内核与离线配对"]].map(([v,t])=>`<div><strong>${v}</strong>${t}</div>`).join("")}</div>`:""}
 <div class="split"><section><h2>这次等待发生了什么？</h2>
 <p>第 ${sample.wake.line} 行，TID ${id} 被唤醒，目标 CPU ${sample.wake.target??"未知"}。${trace.moves.map(m=>`第 ${m.line} 行迁移到 CPU ${m.target}。`).join("")}第 ${sample.end.line} 行，CPU ${sample.end.cpu} 切入该线程。</p>
 <p class="mono">${sample.end.ns} − ${sample.wake.ns} = ${n} ns</p>
 <div id="totals">${totalsHTML()}</div><p class="hint">按相邻切换的 prev 与 next 核验并裁剪到排队区间。区间可能含中断或虚拟 CPU 暂停，不能当作精确执行时间或延迟贡献率。</p>
 <details><summary>核对整轮切入与迁移</summary><p>${cpuCounts(run.samples)}。测量窗口内目标迁移 ${run.rows.filter(e=>e.type==="migrate"&&e.tid===run.tid&&e.ns>=(c.window_start_ns??0)&&e.ns<=(c.window_end_ns??Infinity)).length} 次。</p><pre>${esc(JSON.stringify(c,null,2))}</pre></details>
 <details><summary>查看原始 JSON 和事件行号</summary><pre id="raw"></pre></details></section>
 <section><h2>典型等待时长对比</h2><p>${run.samples.length} 组样本　·　${run.stats?`内核一致 ${run.matched} 组　·　上报丢失 ${run.stats.drops}　·　${run.pass?'配对检查通过':'需要复核'}`:"教学数据"}</p>
 ${[50,95,99,100].map(p=>`<button class="rank" data-rank="${p}" aria-pressed="${!state.custom&&state.rank===p}"><b>${p===100?"最长":"P"+p}</b><span><i style="width:${pct(run.rank(p).ns,run.rank(100).ns)}"></i></span>${time(run.rank(p).ns)}</button>`).join("")}
 <div class="row"><button id="pairCompare">对照分析 ↗</button><button id="export">下载分析报告</button><button id="lessonGo">教学实验</button></div></section></div>
 <section id="principle"><h2>从内核事件到报告</h2><p>按处理顺序展示的源码示意。回放使用已经采集的文件，未记录内核函数调用栈。</p><div class="chain">${moduleInfo.map((m,i)=>`<button data-step="${i}">${m[0]}</button>`).join("")}</div><div id="detail"></div></section>
 <div class="row exports"><button id="csv">配对 CSV</button><button id="json">配置和统计 JSON</button><button id="rawDownload">原始事件 JSONL</button>
 ${run.report?`<a href="${esc(run.report)}" target="_blank">C++ 单轮报告 ↗</a>`:""}</div>`;
 bindViewer(home);
}
function totalsHTML(){
 return [...trace.totals].map(([id,d])=>`<div class="amount"><b>${tidName(id)}</b><span><i style="background:${colors.get(id)||"#727885"};width:${pct(d,sample.ns)}"></i></span>${time(d)}</div>`).join("");
}
function stop(){cancelAnimationFrame(frame);state.playing=false;if($("play"))$("play").textContent="播放"}
function play(){
 if(state.playing)return stop();
 if(state.at>=sample.ns)state.at=0;
 if(!sample.ns)return seek(0);
 state.playing=true;$("play").textContent="暂停";
 let last=performance.now();
 function step(t){
   const elapsed=Math.max(0,t-last);last=t;
   seek(state.at+elapsed*sample.ns*state.speed/15000);
   if(state.at>=sample.ns)stop();else frame=requestAnimationFrame(step);
 }
 frame=requestAnimationFrame(step);
}
function paint(){
 const n=sample.ns||1, width=n/state.zoom;
 state.left=Math.max(0,Math.min(state.left,n-width));
 const pos=t=>(t-state.left)/width*100;
 const lanes=["相对时间",...trace.cpus.map(c=>"CPU "+c),"目标 "+run.tid,"唤醒 / 切换","迁移","等待区间"];
 $("railLabels").innerHTML=lanes.map(t=>`<div>${t}</div>`).join("");
 const strip=(a,b,t,color,attrs="")=>`<button class="slice" style="left:${pos(a)}%;width:${(b-a)/width*100}%;background:${color}" ${attrs}>${t}</button>`;
 const line=body=>`<div class="rail">${body}</div>`;
 const axis=Array.from({length:5},(_,i)=>`<span style="left:${i*25}%;">${time(Math.round(state.left+width*i/4))}</span>`).join("");
 $("bars").innerHTML=line(axis)+trace.cpus.map(cpu=>line(trace.spans.filter(s=>s.cpu===cpu).map(s=>strip(s.a,s.b,(s.b-s.a)/width>.063?tidName(s.tid).replace("TID ",""):"",colors.get(s.tid),`data-thread="${s.tid}" title="${tidName(s.tid)} · ${time(s.a)} → ${time(s.b)} · ${time(s.b-s.a)} · 行 ${s.prev?.line??"?"} → ${s.next?.line??"?"}"`)).join(""))).join("")+
 line(trace.path.map(p=>strip(p.a,p.b,`就绪 · CPU ${p.cpu??"?"}`,"#ffbe60","data-go="+p.a)).join(""))+
 [false,true].map(move=>line(trace.events.map((e,i)=>move===(e.type==="migrate")?`<button class="dot ${e.type}" style="left:${pos(e.ns-sample.wake.ns)}%" data-index="${i}" title="行 ${e.line} · ${names[e.type]} · CPU ${e.cpu} · ${time(e.ns-sample.wake.ns)}"></button>`:"").join(""))).join("")+
 line(strip(0,n,time(sample.ns),"#f5d69b",'data-go="'+sample.ns+'"'));
 $("zoom").textContent=fmt(state.zoom,1)+"×";
 $("less").disabled=state.zoom===1;$("more").disabled=state.zoom>=128;
 highlight();
}
function highlight(){
 document.querySelectorAll("[data-thread]").forEach(b=>b.classList.toggle("dim",state.highlight!=null&&b.dataset.thread!==state.highlight));
}
function alignRaw(){
 const raw=$("raw");
 if(!raw.parentElement.open)return;
 raw.scrollTop=0;
 const mark=raw.querySelector("mark");
 if(mark)raw.scrollTop=mark.getBoundingClientRect().top-raw.getBoundingClientRect().top-raw.clientHeight/2;
}
function seek(value,index){
 const n=sample.ns||1,t=state.at=Math.min(sample.ns,Math.max(0,value)),done=t===sample.ns;
 const i=index??trace.events.findLastIndex(e=>e.ns-sample.wake.ns<=t);
 const e=trace.events[i],cpu=done?sample.end.cpu:trace.path.find(p=>p.a<=t&&p.b>t)?.cpu;
 const now=done?run.tid:trace.spans.find(p=>p.cpu===cpu&&p.a<=t&&p.b>t)?.tid;
 const count=trace.relevant.filter(e=>e.ns-sample.wake.ns<=t).length;
 const w=n/state.zoom;
 if(t<state.left||t>state.left+w){state.left=t-w/2;paint()}
 $("needle").style.left=pct(t-state.left,w);
 $("seek").value=t;$("jump").value=i;$("prev").disabled=t===0;$("next").disabled=done;
 $("elapsed").textContent=time(Math.round(t));$("count").textContent=count+" / "+trace.relevant.length;
 $("phase").textContent=done?"已切入 · 运行":"已就绪 · 等待";
 $("phase").style.color=done?"var(--green)":"var(--gold)";
 $("where").textContent="CPU "+(cpu??"?")+" 正在运行";$("nowThread").textContent=tidName(now);
 $("ev").textContent="行 "+e.line+"　"+names[e.type]+"　+"+time(e.ns-sample.wake.ns);
 $("why").textContent=e===sample.wake?"线程已具备运行条件，还没有获得 CPU。":e.type==="migrate"?`目标从 CPU ${e.cpu} 迁到 CPU ${e.target}，继续计时。`:`CPU ${e.cpu} 从 ${tidName(e.prev)} 切到 ${tidName(e.next)}。`+(done?"目标获得执行机会，计时结束。":"目标仍在等候。");
 $("verdict").hidden=!done;
 if(done)recordAction("finish");
 if($("raw").dataset.row==e.line)return;
 $("raw").dataset.row=e.line;
 document.querySelectorAll("[data-index]").forEach(b=>b.classList.toggle("chosen",+b.dataset.index===i));
 $("raw").innerHTML=trace.events.map((x,j)=>{
  const line=esc(x.line+"  "+run.lines[x.line-1]);
  return j===i?"<mark>▶ "+line+"</mark>":"  "+line;
 }).join("\n");alignRaw();
 document.querySelectorAll("[data-step]").forEach((b,k)=>b.classList.toggle("pulse",(done?k>=4:e===sample.wake?k<=2:e.type==="migrate"?k===0:k===3)));
}

function bindViewer(home){
 const n=sample.ns;
 run.lines??=run.raw.split("\n");
 const compareNow=()=>compare(run.mode==="load"||run.mode==="baseline"?"baseline":"load",modes.includes(run.mode)&&run.mode!=="baseline"?run.mode:"load");
 $("verdict").innerHTML=`<div><b>等待 ${time(n)}　·　中间切换 ${trace.relevant.length} 次</b><p>${run.config.actual_target_cpus?`初始绑核 ${run.config.actual_target_cpus.join(" / ")}，目标 nice ${run.config.actual_nice}。`:""}${run.config.competitor_count?"同核排队与调度权重可能影响长尾。对照组只能检验关联，无法分摊每个因素的耗时。":"单次等待无法说明普遍规律。"} 下方可核对各段时间。</p></div><button class="accent" id="testZero">${run.mode==="nice19"?"对照 nice 0 实测 →":"查看对照 →"}</button>`;
 $("testZero").onclick=compareNow;$("pairCompare").onclick=compareNow;
 if(home){
  $("experiment").onclick=()=>go("observe");
  $("principleLink").onclick=e=>{e.preventDefault();$("principle").scrollIntoView()};
 }else{
  document.querySelectorAll("[data-case]").forEach(b=>b.onclick=()=>viewSample("r"+state.round+"-"+b.dataset.case));
  $("round").onchange=e=>{state.round=+e.target.value;viewSample("r"+state.round+"-"+(modes.includes(run.mode)?run.mode:"baseline"))};
  $("example").onclick=()=>viewSample("fixture");
  if(!offline){
    $("liveToggle").onclick=()=>{$("livePanel").hidden=!$("livePanel").hidden};
    $("startLive").onclick=startLive;
    if($("lastLive"))$("lastLive").onclick=()=>viewSample("live");
  }
 }
 $("lessonGo").onclick=()=>go("course");
 $("csv").onclick=()=>save(run.key+".csv",run.csv,"text/csv");
 $("rawDownload").onclick=()=>save(run.key+".jsonl",run.raw);
 $("json").onclick=()=>save(run.key+".json",JSON.stringify({config:run.config,stats:run.stats,matched:run.matched,n:run.samples.length,p50_ns:run.rank(50).ns,p95_ns:run.rank(95).ns,p99_ns:run.rank(99).ns},null,2),"application/json");
 $("export").onclick=exportReport;
 document.querySelectorAll("[data-rank]").forEach(b=>b.onclick=()=>{
   if(home)return viewSample(run.key,null,+b.dataset.rank);
   stop();useRun(run.key,+b.dataset.rank);viewer(home);stop();$("player").scrollIntoView();
 });
 $("prev").onclick=()=>{stop();seek(trace.events.findLast(e=>e.ns<sample.wake.ns+state.at)?.ns-sample.wake.ns||0)};
 $("next").onclick=()=>{stop();seek((trace.events.find(e=>e.ns>sample.wake.ns+state.at)?.ns??sample.end.ns)-sample.wake.ns)};
 $("play").onclick=play;$("reset").onclick=()=>{stop();seek(0);play()};
 $("seek").oninput=e=>{stop();seek(+e.target.value)};
 $("jump").onchange=e=>{stop();const i=+e.target.value;seek(trace.events[i].ns-sample.wake.ns,i)};
 const rate=()=>{$("rate").textContent="真实 "+time(n)+"　/　演示 "+fmt(15/state.speed)+" 秒"};
 $("speed").onchange=e=>{state.speed=+e.target.value;rate()};rate();
 $("full").onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await $("player").requestFullscreen()}catch{$("player").classList.toggle("expanded")}};
 const scale=z=>{stop();state.zoom=Math.min(128,Math.max(1,z));state.left=state.at-n/state.zoom/2;paint();seek(state.at)};
 $("less").onclick=()=>scale(state.zoom/2);$("more").onclick=()=>scale(state.zoom*2);$("zoom").onclick=()=>scale(1);
 const plot=$("plot");
 let drag;
 const rel=e=>Math.min(1,Math.max(0,(e.clientX-plot.getBoundingClientRect().left)/plot.clientWidth));
 plot.onpointerdown=e=>{stop();drag={x:rel(e),left:state.left,pan:e.shiftKey,target:e.target};plot.setPointerCapture(e.pointerId)};
 plot.onpointermove=e=>{
  if(!drag)return;
  const x=rel(e);
  if(drag.pan){
    state.left=drag.left+(drag.x-x)*n/state.zoom;paint();
    $("needle").style.left=pct(state.at-state.left,n/state.zoom);
  }else{
   Object.assign($("brush").style,{left:Math.min(x,drag.x)*100+"%",width:Math.abs(x-drag.x)*100+"%"});$("brush").hidden=false;
  }
 };
 plot.onpointercancel=()=>{drag=null;$("brush").hidden=true};
 plot.onpointerup=e=>{
   if(!drag)return;
   const {x,pan,target}=drag,y=rel(e),w=n/state.zoom;
   plot.onpointercancel();if(pan)return;
   if(Math.abs(y-x)>.015){
     state.left+=Math.min(x,y)*w;state.zoom=Math.min(128,state.zoom/Math.abs(y-x));paint();seek(state.left);
   }else if(target.dataset.index!=null){
     const i=+target.dataset.index;seek(trace.events[i].ns-sample.wake.ns,i);
   }else {
     const id=target.dataset.thread;
     if(id!=null){state.highlight=state.highlight===id?null:id;highlight()}
     seek(state.left+y*w);
   }
 };
 for(const b of document.querySelectorAll("[data-step]"))b.onclick=()=>{
  const [name,desc,fields,src]=moduleInfo[b.dataset.step];
  for(const item of document.querySelectorAll("[data-step]"))item.setAttribute("aria-pressed",item===b);
  $("detail").textContent=`${name}　·　${desc}　/　${fields}　/　${src}　·　本次 TID ${run.tid}，行 ${sample.wake.line} → ${sample.end.line}，${time(n)}`;
 };
 document.querySelector("[data-step]").click();
 paint();seek(state.at);recordAction("select");
 $("raw").parentElement.ontoggle=()=>{if($("raw").parentElement.open)alignRaw()};
 if(home&&state.rank===100&&!matchMedia("(prefers-reduced-motion: reduce)").matches)play();
}
async function request(path,options){
 const r=await fetch(path,options);if(!r.ok)throw Error("请求失败 "+r.status);return r;
}
async function startLive(){
 if(liveBusy)return;
 liveBusy=true;
 function note(msg){liveNote=msg;if($("liveNote"))$("liveNote").textContent=msg}
 $("startLive").disabled=true;
 const mode=$("liveMode").value;
 try{
  note("等待采集…");
  const response=await request("/api/runs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({case:mode})});
  let result=await response.json();
  const id=result.folder;
  while(result.state==="running"){
    note("采集中 · "+result.events+" 条事件 · "+result.samples+" 组配对");
    await new Promise(r=>setTimeout(r,600));
    result=await (await request("/api/status")).json();
    if(result.folder!==id)throw Error("实验已切换，请打开经典版查看");
  }
  if(result.state!=="done")throw Error(result.error||"请检查采集权限");
  const base=result.report.slice(0,-11);
  const [raw,config,csv]=await Promise.all(["events.jsonl","config.json","samples.csv"].map(async f=>(await request(base+f)).text()));
  runs.live=parseTrial("live",{raw,config:JSON.parse(config),csv,report:result.report});
  runs.live.analysis=buildReport(runs.live);
  note("已完成 "+mode+"，可导出本次结果。");
  if(page==="observe"){liveBusy=false;viewSample("live")}
 }catch(e){note("未能完成。请确认同一 Ubuntu 终端已运行 sudo -v 并启动服务。"+e.message)}
 finally{liveBusy=false;if($("startLive"))$("startLive").disabled=false}
}
async function boot(){
 const data=window.SL_DATA||await (await request("/api/archive")).json();
 sourceCode=data.source;
 for(const [key,entry] of Object.entries(data))if(key!=="source"){
   runs[key]=parseTrial(key,entry);
   if(offline)runs[key].report="./reports/"+key+"/report.html";
 }
 window.addEventListener("hashchange",route);
 useRun(state.key);route();
}
boot().catch(e=>{stage.textContent="无法读取实验记录，请检查数据或重新构建。"+e.message;console.error(e)});
