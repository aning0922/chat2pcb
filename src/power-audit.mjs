// Inspect measured paths by pin identity. Do not substitute a closer
// capacitor for an inconvenient previously specified supply or return.
import {criticalLoops} from './bench-trials.mjs';
import {nominal} from './design-constraints.mjs';

const supply=/^(?:VDD(?:A|IO|IN|\d+)?|AVDD|DVDD|VIN|VCC(?:A|IO)?|VBAT|VS)(?:_\d+)?$/i;
const ground=/^(?:VSS[A-Z]*|GND|AGND|DGND|PGND)(?:_\d+)?$/i;
const terminal=(ref,n)=>ref+'.'+n;
const endpoint=(t,n)=>t.pins[n];
const tags=(item)=>[item.p['Manufacturer Part'],item.p.FootprintName,item.p.DeviceName].join(' ');
function role(item){
  if(!item)return 'unknown';
  if(/^(?:J|CON|CN|USB|HDR|FPC|H)\d+/i.test(item.ref)||
    /(?:FPC|FFC|HDR-|CONN-|HEADER|连接器|排针|排母|插座)/i.test(tags(item)))return 'connector';
  if(/^(?:U|IC)\d+/i.test(item.ref))return 'ic';
  return 'other';
}
const pairs=link=>[link.chipSupply,link.supplyPad,link.returnPad,link.chipReturn];
export function powerAudit(current,logical,declared,loops,groundNets){
  const all=Object.values(logical.components).map(c=>({ref:c.props.Designator,p:c.props,pins:c.pinInfoMap}));
  const existing=declared.map((l,i)=>({owner:l.owner,kind:role(all.find(c=>c.ref===l.owner)),pads:pairs(l),
    totalMM:loops.loops[i]?.totalMm??null}));
  const caps=all.filter(c=>/^C\d+[A-Za-z]?$/i.test(c.ref)&&Object.keys(c.pins).length===2);
  const unique=new Map(),invalid=new Set();
  for(const c of current.components)for(const p of c.pads){
    const k=terminal(c.ref,p.number);
    if(unique.has(k))invalid.add(k);
    unique.set(k,p);
  }
  const span=(a,b)=>{
    const p=unique.get(a),q=unique.get(b);
    return Math.hypot(p.x-q.x,p.y-q.y);
  };
  const rails=[];
  for(const ic of all.filter(t=>role(t)==='ic')){
    const pins=Object.keys(ic.pins);
    const grounds=pins.filter(n=>ground.test(endpoint(ic,n).name)&&groundNets.includes(endpoint(ic,n).net));
    for(const s of pins){
      const p=ic.pins[s];
      if(!supply.test(p.name)||!p.net||groundNets.includes(p.net))continue;
      const options=[];
      // A paired analogue supply (or a numbered digital supply pair)
      // takes precedence over a geometrically nearer unrelated ground pin.
      const paired=/^VDD(A|_\d+)$/i.exec(p.name);
      const typed=paired?grounds.filter(i=>ic.pins[i].name.toUpperCase()==='VSS'+paired[1].toUpperCase()):[];
      const returns=typed.length?typed:grounds;
      for(const c of caps){
        const positive=Object.keys(c.pins).find(i=>c.pins[i].net===p.net);
        if(!positive)continue;
        const negative=Object.keys(c.pins).find(i=>i!==positive);
        for(const g of returns){
          if(ic.pins[g].net!==c.pins[negative].net)continue;
          const link={intent:'decouplingCandidate',owner:ic.ref,key:c.ref,chipSupply:terminal(ic.ref,s),
            chipReturn:terminal(ic.ref,g),supplyPad:terminal(c.ref,positive),returnPad:terminal(c.ref,negative)};
          if(pairs(link).some(k=>!unique.has(k)||invalid.has(k)))continue;
          const length=span(link.chipSupply,link.supplyPad)+span(link.returnPad,link.chipReturn);
          options.push({link,length,farads:nominal(c.ref,c.p)});
        }
      }
      // The three closest pad pairs form a bounded candidate set. Any
      // unresolved centreline remains explicit; connected pours have no
      // unique current trajectory.
      const candidates=options.sort((a,b)=>a.length-b.length).slice(0,3).map(({link,length,farads})=>{
        const m=criticalLoops(current,[link]);
        return {pads:pairs(link),farads,straightMM:Number((length*.0254).toFixed(5)),status:m.status,loop:m.loops[0]};
      });
      const chosen=candidates.filter(x=>x.loop).sort((a,b)=>a.loop.transitions-b.loop.transitions||
        a.loop.totalMm-b.loop.totalMm)[0];
      rails.push({pin:terminal(ic.ref,s),function:p.name,net:p.net,candidates,preferred:chosen?.pads??null});
    }
  }
  const shared=[];
  for(const cap of caps){
    const pins=rails.filter(r=>r.preferred?.[1].startsWith(cap.ref+'.')).map(r=>r.pin);
    if(pins.length>1)shared.push({ref:cap.ref,pins});
  }
  return {declared:existing,rails,shared,scope:'same-net trace candidates only',reference:current.connectivity.reference??
    {status:'single_ground_not_declared'},changedEndpoints:false};
}
