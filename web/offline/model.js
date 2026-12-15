"use strict";
// 浏览器离线排程。与本机版 scheduler.hpp 采用相同的时间片边界和同优先级规则。
function simulateOffline(tasks,mode,quantum) {
  const frames=[], queue=[], left=tasks.map(t=>t.burst);
  const first=tasks.map(()=>-1),finish=tasks.map(()=>0);
  const byPriority=(a,b)=>tasks[a].priority-tasks[b].priority || tasks[a].arrival-tasks[b].arrival || a-b;
  let running=-1,used=0;
  while(left.some(n=>n>0)) {
    const now=frames.length;
    tasks.forEach((t,i)=>{if(t.arrival===now)queue.push(i)});
    let reason="";
    if(mode==="rr" && running>=0 && used===quantum) {
      queue.push(running);
      running=-1;
      reason="时间片用完，原任务排到队尾。";
    }
    if(mode==="priority" || mode==="preempt") {
      if(mode==="preempt" && running>=0 && queue.some(i=>tasks[i].priority<tasks[running].priority)) {
        queue.push(running);
        running=-1;
        reason="更高优先级的任务到达，暂停原任务。";
      }
      queue.sort(byPriority);
    }
    if(running<0 && queue.length) {
      running=queue.shift();
      used=0;
      reason+=(mode==="fcfs" || mode==="rr")?"取出队首任务。":"选择就绪任务中优先级最高的一个。";
    } else if(running<0) reason="没有任务就绪，CPU 空闲。";
    else if(mode==="rr") reason="时间片还剩 "+(quantum-used)+" 格，继续执行。";
    else reason=mode==="preempt"?"没有更高优先级的任务，继续执行。":"当前任务尚未完成，不能中途换人。";
    if(running>=0) {
      if(first[running]===-1)first[running]=now;
      used++;
      if(--left[running]===0) {
        finish[running]=now+1;
        reason+="本格结束时完成。";
      }
    }
    frames.push({running,waiting:[...queue],remaining:[...left],reason});
    if(running>=0 && left[running]===0)running=-1;
  }
  return {frames,metrics:tasks.map((t,i)=>({
    response:first[i]-t.arrival,finish:finish[i],turnaround:finish[i]-t.arrival,wait:finish[i]-t.arrival-t.burst
  }))};
}

if(typeof module!=="undefined")module.exports=simulateOffline;
