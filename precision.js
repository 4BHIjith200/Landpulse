// All coordinates and sensor events stay in this page.
function createPrecision({state, $, startWatch, refresh, addPoint, limit, toENU, toast}) {
  const button = $('capture'), target = $('destination'), motion = $('motion');
  const status = $('result'), sensor = $('sensor'), progress = $('elapsed');
  const maxAge = 2500, settle = 5000, duration = 60000;
  let run = null;
  const median = values => {
    const a = [...values].sort((x,y)=>x-y), i = Math.floor(a.length/2);
    return a.length%2 ? a[i] : (a[i-1]+a[i])/2;
  };
  const distance = (p,q) => Math.hypot(p.east-q.east,p.north-q.north);
  function center(points) {
    let weight=0, east=0, north=0, lat=0, lng=0;
    for (const p of points) {
      const w = 1/Math.max(1,p.accuracy)**2;
      weight+=w;
      east+=w*p.east; north+=w*p.north;
      lat+=w*p.lat; lng+=w*p.lng;
    }
    return {east:east/weight,north:north/weight,lat:lat/weight,lng:lng/weight};
  }
  function analyze(samples) {
    const origin=samples[0];
    const points=samples.map(p=>({...p,...toENU(p.lat,p.lng,origin)}));
    const mid={east:median(points.map(p=>p.east)),north:median(points.map(p=>p.north))};
    const radii=points.map(p=>distance(p,mid));
    const m=median(radii), mad=median(radii.map(r=>Math.abs(r-m)));
    const cutoff=Math.max(1.5,m+3*1.4826*mad);
    points.forEach((p,i)=>{ p.ok=radii[i]<=cutoff; });
    const kept=points.filter(p=>p.ok);
    const avg=center(kept);
    const spread=Math.sqrt(kept.reduce((s,p)=>s+distance(p,avg)**2,0)/kept.length);
    const size=Math.max(1,Math.floor(kept.length/3));
    const drift=distance(center(kept.slice(0,size)),center(kept.slice(-size)));
    return {points,kept,avg,spread,drift};
  }
  function display({points,kept,avg,spread,drift}) {
    $('detail').hidden=false;
    const ctx=$('scatter').getContext('2d');
    const range=Math.max(3,Math.ceil(Math.max(...points.map(p=>distance(p,avg)))));
    ctx.clearRect(0,0,640,340);
    ctx.strokeStyle='#304862'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(0,170); ctx.lineTo(640,170);
    ctx.moveTo(320,0); ctx.lineTo(320,340); ctx.stroke();
    for (const radius of [75,150]) {
      ctx.beginPath(); ctx.arc(320,170,radius,0,2*Math.PI); ctx.stroke();
    }
    ctx.font='22px system-ui';ctx.fillStyle='#bfdbfe';
    ctx.fillText('N ↑',20,33);ctx.fillText(range+' m ring',16,315);
    for (const p of points) {
      ctx.fillStyle=p.ok?'#5eead4':'#fb923c';
      ctx.beginPath();
      ctx.arc(320+(p.east-avg.east)*150/range,170-(p.north-avg.north)*150/range,6,0,2*Math.PI);
      ctx.fill();
    }
    $('metrics').textContent=kept.length+' kept · '+(points.length-kept.length)+' outliers · '+run.skipped+' weak\n';
    $('metrics').append(document.createElement('br'),'RMS spread '+spread.toFixed(2)+' m · Drift '+drift.toFixed(2)+' m');
  }
  function finish(message) {
    if (!run) return;
    clearInterval(run.timer);
    window.removeEventListener('devicemotion',onMotion);
    run=null;
    motion.disabled=target.disabled=false;
    button.textContent='Start Precision Pin';
    status.textContent=message;
    sensor.textContent='Motion monitoring off';
    toast(message);
  }
  function reset(reason) {
    run.from=Date.now()+settle;
    run.samples=[];run.skipped=0;run.reason=reason;
    progress.value=0;$('detail').hidden=true;
  }
  function vector(obj, keys) {
    return obj && keys.every(k=>Number.isFinite(obj[k])) ? keys.map(k=>obj[k]) : null;
  }
  function onMotion(e) {
    if (!run || !run.listening) return;
    const axes=['x','y','z'];
    const a=vector(e.acceleration,axes), g=vector(e.accelerationIncludingGravity,axes);
    const rot=vector(e.rotationRate,['alpha','beta','gamma']);
    if (!a && !g && !rot) return;
    const now=Date.now();
    if (!run.lastMotion || now-run.lastMotion>maxAge) reset('Settling');
    run.lastMotion=now;
    const accel=a ? Math.hypot(...a) : g ? Math.abs(Math.hypot(...g)-9.81) : 0;
    const moving=accel>0.85 || (rot && Math.hypot(...rot)>12);
    if (moving) reset('Movement detected');
    run.channels=[a||g?'Accelerometer':'',rot?'Gyroscope':''].filter(Boolean).join(' + ');
  }
  function fix(p,time) {
    if (!run || !run.started || document.hidden || time<run.from || time>Date.now()+100 || Date.now()-time>maxAge) return;
    if (run.listening && (!run.lastMotion || Date.now()-run.lastMotion>maxAge)) return;
    const list=run.samples;
    if (list.length && time-list[list.length-1].time<900) return;
    if (!(p.accuracy>0 && p.accuracy<=run.max)) {run.skipped++;return;}
    list.push({...p,time});
    run.stats=analyze(list);
    display(run.stats);
  }
  function tick() {
    if (!run || !run.started) return;
    const now=Date.now();
    if (document.hidden) return cancel();
    if (now-run.started>150000) return finish('Timed out. No pin saved. Try again under open sky.');
    if (run.listening && (!run.lastMotion || now-run.lastMotion>maxAge)) {
      if (now-(run.lastMotion||run.started)>5000)
        return finish('Motion data unavailable. Uncheck motion to retry with GPS only.');
      status.textContent='Waiting for motion data…';
      return;
    }
    sensor.textContent=(run.channels||'GPS only · Hold still')+' · Limit '+run.max+' m';
    const elapsed=(now-run.from)/1000;
    if (elapsed<0) {status.textContent=run.reason+' · Hold still '+Math.ceil(-elapsed)+' s';return;}
    refresh();
    if (!run) return;
    progress.value=elapsed;
    const list=run.samples;
    status.textContent='Sampling '+Math.floor(elapsed)+' s · '+list.length+' fixes · '+run.skipped+' weak';
    if (list.length<20 || elapsed<duration/1000) return;
    const {kept,avg,spread,drift}=run.stats;
    const last=kept[kept.length-1];
    if (kept.length<20 || last.time-kept[0].time<55000 || now-last.time>4000) {
      status.textContent='Waiting for 20 retained fixes spanning at least 55 s…';
      return;
    }
    if (spread>1.5 || drift>2 || kept.length<0.8*list.length)
      return finish('Unstable readings. No pin saved. Repeat this corner.');
    const accuracy=median(kept.map(p=>p.accuracy));
    const id=run.target;
    if (id) {
      const ref=state.points.find(p=>p.id===id);
      if (!ref) return finish('Corner removed. Check cancelled.');
      const gap=toENU(avg.lat,avg.lng,ref).dist;
      return finish('Repeat offset '+gap.toFixed(2)+' m · Original corner unchanged');
    }
    const n=kept.length;
    finish('Stable sample · '+n+' fixes · Median GPS radius '+accuracy.toFixed(1)+' m');
    addPoint({label:'Precision '+(state.points.length+1)+' (N='+n+')',lat:avg.lat,lng:avg.lng,accuracy});
  }
  button.onclick=async()=>{
    if (run) return finish('Capture cancelled. No pin saved.');
    if (state.averaging) return toast('Finish Avg Pin first.');
    const job=run={target:target.value,max:Math.min(5,limit()),lastMotion:0};
    button.textContent='Cancel capture'; motion.disabled=target.disabled=true;
    status.textContent='Preparing capture…'; $('detail').hidden=true;progress.value=0;
    if (motion.checked) {
      try {
        if (!window.DeviceMotionEvent) throw Error();
        if (typeof DeviceMotionEvent.requestPermission==='function' &&
            await DeviceMotionEvent.requestPermission()!=='granted') throw Error();
      } catch {
        if (job===run) finish('Motion access unavailable. Uncheck motion to use GPS only.');
        return;
      }
      if (job!==run) return;
      if (document.hidden) return cancel();
      job.listening=true;
      window.addEventListener('devicemotion',onMotion);
    }
    if (!startWatch() || job!==run) return;
    job.started=Date.now();
    reset('Settling');
    job.timer=setInterval(tick,500);
    tick();
  };
  function cancel(){if (run) finish('Capture stopped. No pin saved.');}
  document.addEventListener('visibilitychange',()=>{if(document.hidden) cancel();});
  function sync(){
    const selected=target.value;
    target.replaceChildren(new Option('Record a new corner',''));
    for (const p of state.points) target.add(new Option('Check '+p.label,p.id));
    if (state.points.some(p=>p.id===selected)) target.value=selected;
    if (run && run.target && !target.value) cancel();
  }
  return {fix,cancel,sync,active:()=>!!run};
}
