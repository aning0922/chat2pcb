import {cam} from './bench-board.mjs';
import {boardDigest} from './board-snapshot.mjs';

// Select only true MCU return pins and plated header returns from the
// compiled netlist. Never infer a via or a ground bond by proximity.
export function returnChecks(parts){
  const pads=parts.flatMap(c=>c.terminals.map(t=>({...t,key:c.ref+'.'+t.number,ref:c.ref})));
  const ground=pads.filter(p=>p.net==='GND');
  const target=ground.filter(p=>p.ref==='U1'&&['GND','VSS'].includes(p.name)&&p.layer===1);
  const bypass=ground.filter(p=>p.ref==='C1'&&p.layer===1);
  const headers=ground.filter(p=>p.ref.startsWith('J')&&p.layer===12&&p.plated);
  if(target.length!==1||bypass.length!==1||headers.length<2||
     headers.length!==parts.filter(p=>p.ref.startsWith('J')&&p.terminals.some(x=>x.net==='GND')).length)
    throw Error('GROUND_TARGET_UNPROVEN');
  return [bypass[0],...headers.sort((a,b)=>a.key.localeCompare(b.key))].map(p=>[p.key,target[0].key]);
}

// A copper-zone clearance is not a routing clearance. Never change the
// track/via projection to fit the ground estimate, or reuse a board hash
// calculated with different routing rules.
export function groundRules(snapshot){
  const r=snapshot.projectedRules,config=snapshot.rules?.config;
  const fail=()=>{throw Object.assign(Error('GROUND_RULES_UNPROVEN'),{code:'GROUND_RULES_UNPROVEN'});};
  const entries=Object.values(config?.Spacing?.['Safe Spacing']??{}).filter(x=>x.isSetDefault);
  const s=entries[0],table=s?.tables?.['1']?.content;
  if(entries.length!==1||!['mil','mm'].includes(s.unit)||!table||Object.keys(s.tables).length!==1||
    !Array.isArray(s.row)||!Array.isArray(s.column)||!s.column.every((k,i)=>s.row[i]===k)||
    new Set(s.row).size!==s.row.length||!s.row.includes('Copper/Plane Zone'))fail();
  const value=k=>{
    const i=s.row.indexOf('Copper/Plane Zone'),j=s.row.indexOf(k);
    const amount=table[Math.max(i,j)]?.[Math.min(i,j)];
    if(j<0||Math.min(i,j)>=s.column.length||!Number.isFinite(amount)||amount<=0)fail();
    return +(s.unit==='mm'?amount/.0254:amount).toFixed(6);
  };
  const clearances=Object.fromEntries(['Track','Via','TH Pad','SMD Pad','Hole'].map(k=>[k,value(k)]));
  // The actual pour API uses an inset of zone-to-outline + half width + 0.03 mm.
  const edge=value('Board Outline')+r.trackWidthMil/2+.03/.0254;
  if(!Number.isFinite(edge)||!(r.trackWidthMil>0))fail();
  return {...r,zone:{clearance:Math.max(...Object.values(clearances)),edge:+edge.toFixed(6),clearances}};
}

export function trialCase(c,rules,checks){
  const {lines,holes}=c.trial.copper;
  const pads=Object.fromEntries(c.parts.map(p=>[p.ref,p.terminals.map(t=>[t.number,t.net,t.layer,t.x,t.y,t.rotation,t.shape,t.hole])]));
  return {id:c.fingerprint,board:c.board,pads,checks,
    rules:{clearance:rules.zone?.clearance??rules.clearanceMil,width:rules.trackWidthMil,
      edge:rules.zone?.edge??(rules.copperToEdgeMil+rules.trackWidthMil/2+.03/.0254),viaDiameter:rules.viaDiameterMil},
    lines:lines.map(l=>[l.net,l.layer,l.startX,l.startY,l.endX,l.endY,l.lineWidth]),
    vias:holes.map(h=>[h.net,h.x,h.y,h.holeDiameter,h.diameter])};
}

const round=x=>+x.toFixed(5);
export function costReturns(result,checks){
  if(!Array.isArray(result.returns)||!Array.isArray(result.missing)||
    ![result.gapMM,result.uncoveredMM].every(n=>Number.isFinite(n)&&n>=0))throw Error('GROUND_ESTIMATE_INVALID');
  const paths=checks.map(([start,end])=>{
    const matches=result.returns.filter(x=>x.start===start&&x.end===end);
    const p=matches.length===1?matches[0].path:null;
    if(!p)return {start,end,proven:false};
    if(p.net!=='GND'||p.start!==start||p.end!==end||!(p.projectedMm>0&&Number.isFinite(p.projectedMm))||
      !Number.isInteger(p.transitions)||p.transitions<0)throw Error('GROUND_ESTIMATE_PAIR');
    return {start,end,proven:true,projectedMm:p.projectedMm,transitions:p.transitions,startLayer:p.startLayer};
  });
  const missing=paths.filter(x=>!x.proven).length;
  // This is a routing preference. It does not qualify real copper, signal
  // integrity, or load current. Reserve the original safety checks.
  const loss=paths.reduce((n,p)=>n+(p.proven?(p.start==='C1.2'?1:.27)*(p.projectedMm+3*p.transitions):35),0);
  // A long uninterrupted slot below SCK is costlier than several small
  // clearances near header pads. Prefer a contiguous reference underneath
  // the clock and both data directions, keeping local bypass as the first key.
  const spi=['SCK','MOSI','MISO','CS_N'],byNet=result.gapByNet??{};
  const gaps=spi.map(net=>byNet[net]?.longest??0);
  if(!gaps.every(x=>Number.isFinite(x)&&x>=0))throw Error('GROUND_ESTIMATE_RANGE');
  const i2c=['SCL','SDA'].map(net=>byNet[net]?.longest??0);
  if(!i2c.every(x=>Number.isFinite(x)&&x>=0))throw Error('GROUND_ESTIMATE_RANGE');
  const serialLoss=4*gaps[0]+2*(gaps[1]+gaps[2])+gaps[3];
  return {scope:'estimated-two-layer-fill',paths,missing,groups:result.groups,
    gaps:Object.fromEntries(Object.entries(byNet).map(([n,g])=>[n,g.longest])),
    ...(byNet.SCL?{i2cGaps:{SCL:i2c[0],SDA:i2c[1]}}:{}),
    ...(byNet.SCK?{spiGaps:Object.fromEntries(spi.map((n,i)=>[n,gaps[i]])),spiCost:round(serialLoss)}:{}),
    gapMM:result.gapMM,uncoveredMM:result.uncoveredMM,discardedIslands:result.discardedIslands,
    score:round(loss+serialLoss+1.3*result.gapMM+.25*result.uncoveredMM+20*Math.max(0,result.groups-1))};
}

export async function rankReturns(candidates,rules,signal,run=cam){
  const rows=candidates.filter(c=>c.trial.status==='pass'&&c.trial.module&&!c.trial.module.ground);
  for(let i=0;i<rows.length;i+=4){
    signal?.throwIfAborted();
    const work=rows.slice(i,i+4);
    const cases=work.map(c=>trialCase(c,rules,returnChecks(c.parts)));
    const proposals=await run({controllerTrials:cases});
    if(proposals.length!==cases.length)throw Error('GROUND_ESTIMATE_COUNT');
    for(const [j,c]of work.entries()){
      const raw=proposals[j];
      if(raw.id!==c.fingerprint)throw Error('GROUND_ESTIMATE_SOURCE');
      const ground=costReturns(raw,cases[j].checks),m=c.trial.module;
      m.ground={...ground,input:boardDigest(cases[j]),...(rules.zone?{zone:rules.zone,
        byNet:raw.gapByNet,intervals:raw.intervals}: {})};
      m.routeScore=m.score;
      m.score=round(m.routeScore+ground.score);
    }
  }
}
