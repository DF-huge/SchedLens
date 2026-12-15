const {chromium}=require("playwright"),assert=require("node:assert/strict"),{pathToFileURL}=require("node:url"),fs=require("fs"),path=require("path");
const site=path.resolve("build/static-site");
(async()=>{
  const b=await chromium.launch({executablePath:process.env.BROWSER_PATH || undefined,headless:true,args:["--disable-background-networking","--no-first-run","--disable-extensions"]});
  try {
    const p=await b.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    p.on('pageerror',e=>{errors.push(String(e));console.log(e.message)});
    p.on('request',r=>{if(!r.url().startsWith("file:"))errors.push(r.url())});
    p.setDefaultTimeout(3000);
    await p.context().setOffline(true);
    await p.goto(pathToFileURL(site+"/classic.html").href);
    const click=q=>p.locator(q).click(), txt=q=>p.locator(q).textContent();
    assert.equal(await txt("#samples"),"198");

    let total=0;
    for(let i=1;i<=5;i++){
      await p.selectOption("#round",String(i));
      for(const mode of ["baseline","load","wide","nice10","nice19"]){
        await click("[data-replay="+mode+"]");
        const name="r"+i+"-"+mode;
        const s=JSON.parse(fs.readFileSync(site+"/reports/"+name+"/summary.json"));
        assert.equal(await txt("#samples"),String(s.n));total+=s.n;
        assert.equal(await p.locator("#report").getAttribute("href"),"reports/"+name+"/report.html");
        assert.equal(await p.locator(".timeline-row").count(),4);
      }
    }
    assert.equal(total,4769);
    await click("#focus-longest");await click("#later");await click("#latest");
    await click("#fixture");assert.equal(await txt("#p95"),"300");
    await click("[data-page=compare]");assert.equal(await p.locator("#trial-rows tr").count(),25);
    await click("[data-metric=p95]");await click("[data-open=observe]");
    await click("[data-page=lab]");await click("#forward");assert.equal(await txt("#running"),"B");
    for(const mode of ["priority","rr","fcfs","preempt"]){
      await click("[data-alg="+mode+"]");assert.ok(await p.locator("#ticks button").count()>0)
    }
    await click("#source-view summary");
    await p.waitForFunction(()=>document.querySelector("#source-code").textContent.length>0);
    assert.match(await txt("#source-code"),/scheduler|namespace lesson/);
    await click("[data-page=course]");
    for(const [i,key] of [1,0,2,1].entries())await click("input[name=q"+i+"][value='"+key+"']");
    await click("#grade");assert.match(await txt("#score"),/100 \/ 100/);
    const [file]=await Promise.all([p.waitForEvent("download"),click("#save-work")]);
    assert.equal(await file.failure(),null);
    for(const width of [390,820,1100]) {
      await p.setViewportSize({width,height:820});
      for(const tab of ['observe','lab','course','compare']){await click("[data-page="+tab+"]");assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),tab+width)}
    }
    assert.deepEqual(errors,[]);
    console.log('PASS offline: 4769, 25 runs + fixture, algorithms, score, export, mobile');
    await p.context().setOffline(false);
    const host=process.env.SCHEDLENS_URL||"http://127.0.0.1:8765";
    if(process.env.CHECK_CPP !== "1") return;
    const status=await p.request.get(host+"/api/status",{timeout:2000}).catch(()=>null);
    assert.ok(status?.ok(),"Start the C++ dashboard at the configured URL for CHECK_CPP=1");
    {
      for (let i=0;i<24;i++){
        const input={tasks:[0,1,2].map(j=>({arrival:(i*j+3)%11,burst:1+(i+j)%9,priority:1+(i+2*j)%5})),mode:["priority","rr","fcfs","preempt"][i%4],quantum:i%6+1};
        const res=await p.request.post(host+"/api/simulate",{data:input,headers:{Origin:host}});
        assert.equal(res.status(),200);
        assert.deepEqual(await p.evaluate(x=>simulateOffline(x.tasks,x.mode,x.quantum),input),await res.json())
      }
      console.log("24 vs C++ PASS")
    }
  }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
