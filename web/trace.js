"use strict";
// Inputs are stored verbatim for line-number inspection. Never infer CPU time
// from a gap between unrelated switches.
function parseTrial(key, data) {
  const rows=data.raw.trimEnd().split(/\r?\n/).map((line,i)=>({...JSON.parse(line),line:i+1}));
  const tid=rows[0].tid, stats=rows.find(e=>e.type==="stats");
  let reversed=0;
  const samples=[], pending=new Map();
  const cfg=data.config, from=cfg.window_start_ns??0, to=cfg.window_end_ns??Infinity;
  for(const e of rows) {
    if(e.type==="exit")pending.delete(e.tid);
    if((e.type==="wake"||e.type==="wake_new") && e.tid===tid && !pending.has(tid)) pending.set(tid,e);
    if(e.type!=="switch" || e.next!==tid || !pending.has(tid))continue;
    const wake=pending.get(tid);
    pending.delete(tid);
    if(e.ns<wake.ns){reversed++;continue}
    if(wake.ns<from || e.ns>to)continue;
    samples.push({wake,end:e,ns:e.ns-wake.ns,key});
  }
  if(!samples.length)throw Error(key+" 没有有效样本");
  const csv="tid,wake_line,switch_line,wake_ns,run_ns,run_cpu,delay_ns\n"+
    samples.map(({wake,end,ns})=>[tid,wake.line,end.line,wake.ns,end.ns,end.cpu,ns].join(",")).join("\n")+"\n";
  if(data.csv && data.csv.trim().replaceAll("\r","")!==csv.trim())throw Error(key+" 原始配对与样本表不一致");
  const pairs=new Map();
  for(const e of rows)if(e.type==="sample" && e.tid===tid && e.start_ns>=from && e.ns<=to){
    const k=[e.start_ns,e.ns,e.cpu].join();
    pairs.set(k,(pairs.get(k)||0)+1);
  }
  let matched=0;
  for(const s of samples){
    const k=[s.wake.ns,s.end.ns,s.end.cpu].join(),count=pairs.get(k);
    if(count){matched++;if(count===1)pairs.delete(k);else pairs.set(k,count-1)}
  }
  const sorted=samples.slice().sort((a,b)=>a.ns-b.ns||a.wake.line-b.wake.line);
  const longest=samples.find(s=>s.ns===sorted.at(-1).ns);
  const rank=p=>p===100?longest:sorted[Math.ceil(sorted.length*p/100)-1];
  return {key,mode:cfg.case||"fixture",...data,rows,tid,stats,samples,sorted,csv,matched,rank,
    pass:!!stats && stats.target_exited===true && stats.kernel_tid===tid && rows[0].kernel_tid===tid &&
      cfg.window_start_ns!=null && cfg.window_end_ns!=null && !pending.size && !reversed && matched===samples.length && !pairs.size && stats.drops===0 &&
      stats.received===stats.attempts && stats.received===rows.length-2 && stats.reversed===0 && stats.insert_failures===0};
}
function traceOf(run,s) {
  const {wake,end,ns}=s;
  const moves=run.rows.filter(e=>e.type==="migrate" && e.tid===run.tid && e.ns>=wake.ns && e.ns<=end.ns).sort((a,b)=>a.ns-b.ns||a.line-b.line);
  const path=[],cpus=new Set([end.cpu,...run.config.actual_target_cpus||[]]);
  let cpu=wake.target,t=0;
  for(const m of moves.concat(end)){
    if(m!==end)cpus.add(m.cpu);
    const until=m.ns-wake.ns;
    if(cpu!=null)cpus.add(cpu);
    path.push({a:t,b:until,cpu:cpu===(m===end?end.cpu:m.cpu)?cpu:null});
    cpu=m.target;t=until;
  }
  const spans=[], totals=new Map(), changes=[];
  for(const id of cpus){
    const switches=run.rows.filter(e=>e.type==="switch" && e.cpu===id);
    const inner=switches.filter(e=>e.ns>wake.ns && e.ns<end.ns);
    changes.push(...inner);
    const before=switches.filter(e=>e.ns<=wake.ns).at(-1);
    const after=id===end.cpu?end:switches.find(e=>e.ns>=end.ns);
    let prev=before,a=0;
    for(const next of [...inner,after]){
      const b=next?Math.min(ns,next.ns-wake.ns):ns;
      const valid=!run.stats?.drops && prev && next && prev.next===next.prev && next.ns>=prev.ns;
      const thread=valid?prev.next:null;
      if(b>a)spans.push({a,b,cpu:id,tid:thread,prev,next});
      for(const p of path)if(p.cpu===id){
        const dt=Math.min(p.b,b)-Math.max(p.a,a);
        if(dt>0)totals.set(thread,(totals.get(thread)||0)+dt);
      }
      a=b;prev=next;
    }
  }
  for(const p of path)if(p.cpu==null)totals.set(null,(totals.get(null)||0)+p.b-p.a);
  const relevant=changes.filter(e=>path.some(p=>p.cpu===e.cpu && e.ns-wake.ns>=p.a && e.ns-wake.ns<p.b));
  const events=[wake,...[...changes,...moves].sort((a,b)=>a.ns-b.ns||a.line-b.line),end];
  return {events,changes,relevant,spans,totals,path,cpus:[...cpus].sort((a,b)=>a-b),moves};
}
if(typeof module!=="undefined")module.exports={parseTrial,traceOf};
