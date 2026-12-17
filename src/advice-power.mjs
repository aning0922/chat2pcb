// Dedicated objective for supply/return studies, never used to qualify
// a via-removal study. All losses are in equivalent mm, not amperes or EMI.
const price=p=>p.lengthMm+3*p.vias;
const charge=t=>(t.mm??t.projectedMm)+3*t.transitions;
const valid=t=>t?.proven!==false&&Number.isFinite(charge(t))&&
  (t.mm??t.projectedMm)>0&&Number.isInteger(t.transitions)&&t.transitions>=0;
const round=n=>+n.toFixed(5);
const key=t=>JSON.stringify([t.start,t.end]);

export function powerCost(t){
  const x=t.loops;
  if(!t.returns.length||!t.returns.every(valid)||!x.feed||!x.entry||!x.bypass||!x.distribution)return null;
  const score=t.totalMm+6*t.vias+price(x.feed)+price(x.entry)+10*price(x.bypass)+price(x.distribution)+
    t.returns.reduce((n,r)=>n+charge(r),0);
  return Number.isFinite(score)?round(score):null;
}
export function powerComparison(a,b){
  const fail=[],paths=[],pre=powerCost(a),post=powerCost(b);
  const idx=new Map(b.returns.map(t=>[key(t),t]));
  if(pre===null||post===null||a.returns.length!==idx.size||idx.size!==b.returns.length||
     new Set(a.returns.map(key)).size!==idx.size)return {reasons:['return'],paths};
  if(b.vias>a.vias+2||b.totalMm>a.totalMm*1.05)fail.push('budget');
  if(!(post<pre-.1))fail.push('cost');
  let gain=price(a.loops.feed)-price(b.loops.feed);
  for(const x of a.returns){
    const y=idx.get(key(x));
    if(!y){fail.push('return');continue;}
    const before=x.mm??x.projectedMm,after=y.mm??y.projectedMm;
    const deltaMm=round(after-before),extra=y.transitions-x.transitions;
    // A new GND bridge may cost two transitions. Charge both, and
    // never buy a longer path on any return by improving some other net.
    const regressed=deltaMm>.01||round(charge(y)-charge(x))>.01;
    if(regressed)fail.push('return-growth');
    paths.push({start:x.start,end:x.end,layer:y.startLayer,before,after,deltaMm,extra,regressed});
    gain=Math.max(gain,charge(x)-charge(y));
  }
  if(gain<=.1)fail.push('no-gain');
  for(const n of new Set([...Object.keys(a.gaps),...Object.keys(b.gaps)])){
    if(!(b.gaps[n]<=a.gaps[n]+.00001))fail.push('gap/'+n);
  }
  return {reasons:[...new Set(fail)],paths};
}
