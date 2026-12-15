const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
// Run after the analyzer via make static-site. All paths are relative to the repository.
const to='build/static-site';
const read=f=>fs.readFileSync(f,'utf8').replaceAll('\r\n','\n');
const write=(f,s)=>{let out=path.join(to,f);fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,s)};
const source=read("include/scheduler.hpp"),trials=read("experiments/repetitions/trials.csv");
const runs={};
function exportRun(name,folder,input) {
  const fixture=name==="fixture",key=fixture?name:"replay-"+name;
  const raw=read(input).trim().split("\n").map(s=>JSON.parse(s));
  const summary=JSON.parse(read(folder+"/summary.json"));
  const tid=raw[0].tid;
  const events=raw.map((e,i)=>({...e,line:i+1,timestamp_ns:String(e.ns)})).filter(e=>!["ready","stats"].includes(e.type));
  const recent=events.filter(e=>fixture||e.type!=="switch"||e.prev===tid||e.next===tid).slice(-18);
  for(const r of recent) if(r.type==="sample")r.delay_ns=r.ns-r.start_ns;
  assert.equal(fixture?summary.n===1:summary.quality.state==='pass',true);
  if(!fixture)assert.equal(read(folder+"/samples.csv"),read("experiments/trials/"+name+"/samples.csv"));
  const sub="reports/"+name;
  for(const file of ["report.html","summary.json","samples.csv"])write(sub+"/"+file,read(folder+"/"+file));
  runs[key]={condition:key,state:"done",tid,events:events.length,recent,summary,folder:sub,report:sub+"/report.html"};
}
exportRun('fixture','build/static-data/fixture','fixtures/example.jsonl');
for(const row of trials.trim().split("\n").slice(1)){
  const [name,mode,status,n,p50,p95,p99]=row.split(",");
  if(status!=="include")continue;
  assert.match(name,/^r[1-5]-(baseline|load|wide|nice10|nice19)$/);
  assert.equal(name.slice(3),mode);
  assert.ok(!Object.hasOwn(runs,"replay-"+name));
  exportRun(name,"build/static-data/"+name,"experiments/trials/"+name+"/events.jsonl");
  const s=runs['replay-'+name].summary;
  assert.deepEqual([s.n,s.p50_ns,s.p95_ns,s.p99_ns],[n,p50,p95,p99].map(Number))
}
assert.equal(Object.keys(runs).length,26);
write("archive.js","const archive="+JSON.stringify({trials,runs,source})+";\n");
for (const file of ["style.css","course.js"]) write(file,read("web/classic/"+file));
write("icon.svg",read("web/icon.svg"));
write("model.js",read("web/offline/model.js"));
const html=read("web/classic/index.html").replaceAll('href="/','href="./').replaceAll('src="/','src="./')
.replace('  <script src="./app.js"','  <script src="./archive.js" defer></script>\n  <script src="./model.js" defer></script>\n  <script src="./app.js"')
.replace('Linux 调度观测台</h1>','Linux 调度观测台 · 教学版</h1>')
.replace(/<option value="migrate">专项[^<]+<\/option>/,'')
.replace(/<option value="mine">[^<]+<\/option>/,'')
.replace('下一轮想改变什么？','想回放哪种条件？').replace('真实观测条件','回放条件')
.replace('开始真实观测','回放所选条件').replace('运行教学样例','查看教学样例')
.replace(/<div class="local-help">.*<\/div>/,'<div class="local-help"><b>实测数据回放</b><p>五种条件各有五轮 Linux 实测。先看基线，再选同核竞争，比较 P99。实时 eBPF 采集需使用本机完整版。</p></div>')
.replace('展开实际运行的 C++ 源码 · scheduler.hpp','查看浏览器算法与本机 C++ 对照源码')
.replace('回到观测台做实验','回放本组记录')
.replace(/真实观测需先在 Ubuntu 启动终端完成 <code>sudo -v<\/code>/,'选择一组存档即可回放')
.replace('正在连接','正在读取存档').replace('等待采集','等待回放');
assert.match(html,/src="\.\/archive\.js"/);
assert.doesNotMatch(html,/sudo -v|开始真实观测|专项 · 主动跨核迁移/);
write("classic.html",html);
write("index.html",read("web/index.html").replace("<!-- embedded -->",'<script src="./data.js" defer></script>'));
const entries={source,fixture:{raw:read("fixtures/example.jsonl"),config:{}}};
for(const k of Object.keys(runs).filter(k=>k.startsWith("replay-"))){
  const name=k.slice(7), base="experiments/trials/"+name+"/";
  entries[name]={raw:read(base+"events.jsonl"),csv:read(base+"samples.csv"),config:JSON.parse(read(base+"config.json"))};
}
write("data.js","window.SL_DATA="+JSON.stringify(entries)+";\n");
for(const f of ["studio.js","analysis.js","workshop.js","trace.js","studio.css"])write(f,read("web/"+f));
const app=read("web/classic/app.js").split("async function refresh()")[0]
.replace("本机服务已连接","教学回放 · 25 轮").replace("已生成报告","回放就绪")
.replace("真实观测需先在 Ubuntu 启动终端完成 sudo -v。","选择一组存档即可回放。")
.replace(/  if \(run.state === "failed"\) \{[\s\S]*?  updateControls\(\);\n\}\s*$/,"  updateControls();\n}\n");
write("app.js",app+read("web/offline/replay-controls.js"));
const lesson=read("web/classic/lesson.js")
.replace(/    const res = await fetch\("\/trials.csv"\);[\s\S]*?\(await res.text\(\)\)/,"    const rows = archive.trials")
.replace(/    const request = async mode => \{[\s\S]*?    const other = /,'    const request = mode => simulateOffline(tasks,mode,mode==="rr"?byId("quantum").valueAsNumber:2);\n    const other = ')
.replace('计算失败，请检查服务并重试。','请检查输入范围。')
.replace('selector.value = selected;\n      updateHint();','replaySelection(selected);')
.split('byId("source-view").ontoggle')[0];
write("lesson.js",lesson+'byId("source-view").ontoggle=()=>setText("source-code","// 教学版 · JavaScript\\n"+simulateOffline.toString()+"\\n\\n// 本机版 · C++\\n"+archive.source);\n');
for(const file of ["app.js","lesson.js","model.js","course.js"]) {
  const code=read(to+"/"+file);
  assert.doesNotMatch(code,/fetch\(|\/api\/|localhost|127\.0\.0\.1/);
  new Function(code);
}
console.log('Exported',to,Object.keys(runs).length,"reports")
