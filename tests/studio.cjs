const {chromium}=require("playwright"),assert=require("node:assert/strict"),fs=require("fs");
const url=process.argv[2]||require("node:url").pathToFileURL(require("node:path").resolve("build/static-site/index.html")).href;
(async()=>{
 const b=await chromium.launch({executablePath:process.env.BROWSER_PATH||undefined,headless:true,args:["--disable-background-networking","--no-first-run","--disable-extensions"]});
 try{
 const p=await b.newPage({viewport:{width:1440,height:940},reducedMotion:"reduce"});
 p.setDefaultTimeout(9000);
 const errors=[];
 p.on("pageerror",e=>{errors.push(String(e));console.log(e.message)});
 p.on("console",e=>{if(e.type()==="error")errors.push(e.text().slice(0,130))});
 if(url.startsWith("file:"))await p.context().setOffline(true);
 const click=q=>p.locator(q).click(),txt=q=>p.locator(q).innerText(),nav=id=>click("nav a[href='#"+id+"']");
 const shot=name=>p.screenshot({path:"build/studio-"+name+".png"});
 await p.goto(url);await p.waitForSelector("#play");
 assert.equal(await txt("#count"),"0 / 35");await click("#next");assert.equal(await txt("#count"),"1 / 35");
 await click("#more");assert.equal(await txt("#zoom"),"2×");await click("#zoom");
 await click("#play");await p.waitForTimeout(140);await click("#play");
 const finish=async()=>{await p.locator("#seek").press("End");await p.waitForSelector("#verdict:visible")};
 await finish();assert.equal(await txt("#elapsed"),"122.068944 ms");
 await shot("observation");
 await click("#testZero");assert.equal(await p.inputValue("#a"),"load");assert.equal(await p.inputValue("#b"),"nice19");
 await click("#challenge");assert.match(await txt("main"),/24 \/ 995/);
 assert.match(await txt("#readout"),/190/);await click("[data-q='99']");assert.match(await txt("#readout"),/198/);
 await shot("comparison");
 await click("#scale");await click("#locate");await p.waitForSelector("#player");
 assert.match(await txt("main"),/自选样本/);
 for(const q of [50,95,99,100]){
   await click("[data-rank='"+q+"']");
   assert.ok(await p.evaluate(q=>sample===run.rank(q)&&$("raw").textContent.includes(run.lines[sample.end.line-1])&&$("jump").options[0].text.includes("行 "+sample.wake.line+" ")&&sample.end.ns-sample.wake.ns===sample.ns,q));
 }
 await p.selectOption("#round","5");await click("[data-case=wide]");assert.equal(await p.evaluate(()=>run.key),"r5-wide");
 const download=async selector=>{const [file]=await Promise.all([p.waitForEvent("download"),click(selector)]);return fs.readFileSync(await file.path(),"utf8")};
 const report=await download("#export");assert.equal(report.match(/<h2>/g).length,10);
 await nav("lab");await click("#newTask");assert.equal(await p.locator("[data-del]").count(),4);
 await click("#store");await click("[data-del='3']");await click("#restore");assert.equal(await p.locator("[data-del]").count(),4);
 await click("[data-preset='紧急任务抢占']");await click("#stepLab");await shot("priority");
 await nav("course");
 for(let i=0;i<5;i++){
  await click("[data-lesson='"+i+"']");await p.fill("#predict","先预测，再查证");await click("#practice");
  if(i===0||i===4)await finish();
  if(i===1)await click("#stepLab");
  if(i===2)await click("[data-q='99']");
  if(i===3)await p.selectOption("#b","wide");
  await nav("course");await p.waitForSelector("#answer");
  if(i===2||i===3)await p.selectOption("#answer",{index:i===2?2:3});
  else await p.fill("#answer",["300","B","","","1448 35"][i]);
  if(i===4)await p.selectOption("#reason","possible");
  await click("#verify");assert.match(await txt("#feedback"),/已通过/);
 }
 assert.match(await download("#notebook"),/完成 5 \/ 5/);await shot("course");
 for(const w of [350,390,768,1366,1920,2560]){
  await p.setViewportSize({width:w,height:w===1366?768:1000});
  for(const k of ["lab","compare","course","home","observe"]){
   await nav(k);await p.waitForFunction(k=>page===k,k);
   if(w===390&&k==="home")await shot("mobile");
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),w+" "+k);
  }
 }
 assert.deepEqual(errors,[]);
 console.log("Studio OK",url,"· 5 modules · 5 lessons · report · 6 viewport widths");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
