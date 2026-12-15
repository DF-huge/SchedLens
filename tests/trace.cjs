const {parseTrial,traceOf}=require("../web/trace.js");
const simulate=require("../web/offline/model.js");
const assert=require("node:assert/strict"),fs=require("node:fs");
const read=f=>fs.readFileSync(f,"utf8");
const all={};let count=0;
for(const line of read("experiments/repetitions/trials.csv").trim().split(/\r?\n/).slice(1)){
 const [key,mode,status,n,p50,p95,p99]=line.split(",");
 if(status!=="include")continue;
 const base="experiments/trials/"+key+"/";
 const r=all[key]=parseTrial(key,{raw:read(base+"events.jsonl"),config:JSON.parse(read(base+"config.json")),csv:read(base+"samples.csv")});
 assert.equal(r.mode,mode);
 assert.ok(r.pass,key);
 assert.deepEqual([r.samples.length,...[50,95,99].map(p=>r.rank(p).ns)],[n,p50,p95,p99].map(Number));
 count+=r.samples.length;
 for(const p of [50,95,99,100]){
  const s=r.rank(p),t=traceOf(r,s);
  assert.equal([...t.totals.values()].reduce((a,b)=>a+b,0),s.ns);
  assert.equal(t.events[0],s.wake);assert.equal(t.events.at(-1),s.end);
 }
}
assert.equal(count,4769);
const r=all["r1-nice19"],s=r.rank(100),t=traceOf(r,s);
assert.deepEqual([r.tid,s.ns,s.wake.line,s.end.line,t.relevant.length],[1448,122068944,148,216,35]);
assert.deepEqual([...t.totals].sort(),[[1323,36183],[1450,62055359],[1451,59977402]]);
t.relevant[0].prev=-999;
assert.ok(traceOf(r,s).totals.get(null)>0);
const f=parseTrial("fixture",{raw:read("fixtures/example.jsonl"),config:{}});
assert.equal(f.rank(100).ns,300000);
assert.deepEqual(traceOf(f,f.rank(100)).path,[{a:0,b:80000,cpu:0},{a:80000,b:300000,cpu:1}]);
assert.throws(()=>parseTrial("bad",{raw:f.raw,config:{},csv:"bad"}));
const duplicate=r.raw.split("\n");duplicate.splice(2,0,duplicate.find(v=>v.includes('"type":"sample"')&&JSON.parse(v).start_ns>=r.config.window_start_ns));
assert.equal(parseTrial("duplicate",{raw:duplicate.join("\n"),config:r.config}).pass,false);
const tasks=[[0,5,3],[1,2,1],[2,1,2],[8,1,1]].map(([arrival,burst,priority])=>({arrival,burst,priority}));
for(const mode of ["fcfs","rr","priority","preempt"]){
 const result=simulate(tasks,mode,2);
 assert.equal(result.frames[1].running,mode==="preempt"?1:0);
 assert.equal(result.frames[2].running,mode==="rr"||mode==="preempt"?1:0);
 assert.equal(result.metrics[3].finish,9);
 assert.ok(result.metrics.every(t=>t.wait>=0&&t.response>=0));
}
console.log("25 trials · 4769 samples · 100 rank traces · migration, gaps and algorithms OK");
