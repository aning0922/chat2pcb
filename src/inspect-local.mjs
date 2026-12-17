// Dedicated diagnostic. The normal automatic router still requires a
// qualified layout and its own native routing receipt.
import {parallelSnap} from './repair-geometry.mjs';
import {boardDigest} from './board-snapshot.mjs';

const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const equal=(a,b)=>boardDigest(a)===boardDigest(b);

// Keep benchmark comparisons on their requested widths. Only the explicit
// copper inspection may widen the default to a unique fixed native width.
export function inspectTrackRules(config,rules){
  const defaults=Object.values(config?.config?.Physics?.Track??{}).filter(v=>v?.isSetDefault===true);
  const table=defaults[0]?.form?.data;
  if(defaults[0]?.form?.status===0||defaults.length!==1||!table||Object.keys(table).join()!=='1'||
    !['mm','mil'].includes(defaults[0].unit))return null;
  const {minValue,maxValue}=table['1']??{};
  if(!Number.isFinite(minValue)||!Number.isFinite(maxValue)||minValue<=0||minValue>maxValue)return null;
  const toMil=v=>Math.round(v/(defaults[0].unit==='mm'?.0254:1)*1e6)/1e6;
  const min=toMil(minValue),max=toMil(maxValue);
  const fits=w=>w>=min-.000001&&w<=max+.000001;
  need(Object.values(rules.widths).every(fits),'LOCAL_NET_WIDTH_CONFLICT');
  const width=min===max&&rules.width<min?min:rules.width;
  need(fits(width),'LOCAL_WIDTH_CONFLICT');
  return {min,max,requested:rules.width,width};
}

export function parallelRisks(group){
  const lines=group.lines.map(([net,layer,x,y,u,v,w])=>({net,layer,a:[x,y],b:[u,v],radius:w/2}));
  const hits=[];
  for(const [i,a] of lines.entries())for(let j=0;j<i;j++){
    const b=lines[j];
    if(a.net===b.net&&a.layer===b.layer&&parallelSnap(a,b))hits.push([i,j]);
  }
  return hits;
}

export function localObjects(plan,report){
  const pick=report.congestion?.inspection??report.congestion?.best??report.congestion?.diagnostic;
  need(plan?.congestion&&plan.tag===pick?.tag&&boardDigest(plan)===report.congestion.planDigest,
    'LOCAL_PLAN_CHANGED');
  const {check,coverage,connections}=plan;
  need(plan.status==='found'&&coverage.status==='complete'&&coverage.demands>0&&
    plan.connectedEdges===coverage.demands&&connections.length===coverage.demands&&
    !plan.deferred.length&&!plan.congestion.missing.length&&plan.loops.status!=='unresolved'&&
    check.remaining===0&&!Object.keys(check.disconnected).length&&
    check.issueCount===check.issues.length,'LOCAL_PLAN_INCOMPLETE');
  const edge=report.identity.edgeContacts??[];
  const lands=edge.map(e=>e.land).sort();
  if(edge.length){
    // Only exact, independently witnessed lands qualify for inspection.
    // Never turn the resulting board into a selected design.
    need(edge.every(e=>e.portMil)&&new Set(lands).size===edge.length&&
      equal(check.issues.map(([code,id])=>code==='PLATED_EDGE_REVIEW'?id:null).sort(),lands)&&
      equal(check.edgeApproaches.filter(e=>e.landed).map(e=>e.land).sort(),lands)&&
      check.edgeApproaches.length===lands.length,'LOCAL_EDGE_CHECK');
  }else need(check.eligible&&!check.issueCount,'LOCAL_GEOMETRY_CHECK');
  const objects=[
    ...plan.lines.map(([net,layer,startX,startY,endX,endY,lineWidth])=>
      ({kind:'Line',net,layer,startX,startY,endX,endY,lineWidth})),
    ...plan.vias.map(([net,x,y,holeDiameter,diameter])=>({kind:'Via',net,x,y,holeDiameter,diameter}))];
  need(objects.length>0&&objects.length<=4000&&objects.every(o=>connections.some(d=>d.net===o.net)),
    'LOCAL_COPPER_SCOPE');
  return objects;
}

// The editor can reverse segments or join collinear pieces at creation.
// Signed endpoints on the stored 0.0001 mil lattice cancel only on the
// same infinite line, net, layer and width. This preserves multiplicity,
// including gaps and overlaps. Never use this to forgive changes on reopen.
function sameSegments(before,after){
  if(!before.length||!after.length)return false;
  const events=new Map(),unit=x=>Math.round(x*10000);
  function gcd(a,b){while(b)[a,b]=[b,a%b];return a;}
  // Crossing 45-degree tracks can create a half-unit vertex. Accept
  // either nearest tie only when the native vertex is unambiguous.
  const key=(o,x,y)=>JSON.stringify([o.net,o.layer,unit(o.lineWidth),x,y]);
  const observed=new Set(after.flatMap(o=>[key(o,unit(o.startX),unit(o.startY)),key(o,unit(o.endX),unit(o.endY))]));
  let ties=0,maxDeltaMil=0;
  const candidates=n=>Math.abs(n*1e4-Math.floor(n*1e4)-.5)<1e-7?[Math.floor(n*1e4),Math.ceil(n*1e4)]:[unit(n)];
  const vertex=(o,x,y)=>{
    const xs=candidates(x),ys=candidates(y);
    if(xs.length===1&&ys.length===1)return [xs[0],ys[0]];
    const hits=xs.flatMap(i=>ys.filter(j=>observed.has(key(o,i,j))).map(j=>[i,j]));
    if(hits.length!==1)return [NaN,NaN];
    ties++;
    maxDeltaMil=Math.max(maxDeltaMil,Math.abs(x-hits[0][0]/1e4),Math.abs(y-hits[0][1]/1e4));
    return hits[0];
  };
  for(const [list,delta] of [[before,1],[after,-1]])for(const o of list){
    if(o.kind!=='Line'||delta<0&&o.primitiveLock!==true)return false;
    let [x,y,u,v,w]=[o.startX,o.startY,o.endX,o.endY,o.lineWidth].map(unit);
    if(delta>0){
      [x,y]=vertex(o,o.startX,o.startY);
      [u,v]=vertex(o,o.endX,o.endY);
    }
    if(![x,y,u,v,w].every(Number.isSafeInteger)||w<=0||x===u&&y===v)return false;
    if(u<x||u===x&&v<y)[x,y,u,v]=[u,v,x,y];
    const dx=u-x,dy=v-y;
    // A rounded diagonal intersection may be one lattice unit away
    // from 45 degrees. Preserve its exact rational slope in the key.
    const unitLength=gcd(dx,Math.abs(dy));
    for(const [px,py,value] of [[x,y,delta],[u,v,-delta]]){
      const key=JSON.stringify([o.net,o.layer,w,dx/unitLength,dy/unitLength,px,py]);
      events.set(key,(events.get(key)??0)+value);
    }
  }
  return [...events.values()].every(value=>value===0)&&{ties,maxDeltaMil};
}

export function checkLocalCopper(expected,route,after,retainedVias=new Set()){
  need(route.status==='ok'&&route.engine==='local'&&!route.nativeResult&&route.sha256===boardDigest(expected)&&
    route.ids.length===expected.length&&new Set(route.ids).size===expected.length,'LOCAL_RECEIPT');
  const pool=new Map(after.objects.filter(o=>['Line','Via','Arc'].includes(o.kind)&&!o.componentOwnership&&!retainedVias.has(o.primitiveId))
    .map(o=>[o.primitiveId,o]));
  let maxDeltaMil=0;
  const missing=[],changed=[],absent=[];
  for(const [i,obj] of expected.entries()){
    const id=route.ids[i],actual=pool.get(id);
    if(!actual){missing.push(id);absent.push(obj);continue;}
    pool.delete(id);
    if(actual.primitiveLock!==true)changed.push({id,k:'primitiveLock'});
    for(const [k,v] of Object.entries(obj)){
      if(typeof v!=='number'||k==='layer'){
        if(actual[k]!==v)changed.push({id,k});
      }else{
        const diff=Math.abs(v-actual[k]);
        if(!Number.isFinite(diff)||diff>.00011)changed.push({id,k});
        if(Number.isFinite(diff))maxDeltaMil=Math.max(maxDeltaMil,diff);
      }
    }
  }
  const identicalIds=!missing.length&&!pool.size;
  const match=!identicalIds&&sameSegments(absent,[...pool.values()]);
  const resegmented=!!match;
  if(match)maxDeltaMil=Math.max(maxDeltaMil,match.maxDeltaMil);
  return {matched:!changed.length&&(identicalIds||resegmented),identicalIds,resegmented,expected:expected.length,
    missing,changed,extra:[...pool.keys()],maxDeltaMil,halfGridEndpoints:match?.ties??0};
}

// A second fan-out can retrace an existing path at a small offset.
// Drop only a redundant side of a closed, same-width narrow loop.
// Optional branch rewrites keep terminals and vias fixed and always
// require a complete, independent copper check before use.
export function sharedTrunks(group,branch=false){
  const lines=group.lines,drop=new Set(),added=[];
  const ends=l=>[[l[2],l[3]],[l[4],l[5]]];
  const same=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])<1e-6;
  const pins=group.components.flatMap(c=>c.pads).map(p=>[p.x,p.y]);
  for(const v of group.vias)pins.push([v[1],v[2]]);
  for(const [i,j] of parallelRisks(group)){
    if(drop.has(i)||drop.has(j))continue;
    const a=lines[i],b=lines[j];
    if(a[6]!==b[6])continue;
    const [p,q]=ends(a);
    const incident=x=>lines.flatMap((l,k)=>!drop.has(k)&&l[0]===a[0]&&l[1]===a[1]&&
      ends(l).some(t=>same(t,x))?[k]:[]);
    const link=(x,y)=>{
      if(same(x,y))return -1;
      if(Math.hypot(x[0]-y[0],x[1]-y[1])>a[6]/2)return;
      return incident(x).find(k=>k!==i&&k!==j&&lines[k][6]===a[6]&&ends(lines[k]).some(t=>same(t,y)));
    };
    // A shorter branch terminating inside a same-net via on the
    // trunk can duplicate an existing contact. Keep the complete
    // through-via annulus and trunk, and discard only the isolated spur.
    if(branch){
      for(const [short,long] of [[i,j],[j,i]]){
        const [net,,x,y,u,v,w]=lines[long],len=Math.hypot(u-x,v-y);
        if(!len)continue;
        for(const [s,t] of [ends(lines[short]),ends(lines[short]).reverse()]){
          const via=group.vias.find(z=>z[0]===net&&same(t,z.slice(1,3)));
          if(!via||incident(t).length!==1||incident(s).length!==2||pins.some(p=>same(p,s)))continue;
          const along=((t[0]-x)*(u-x)+(t[1]-y)*(v-y))/len;
          const dist=Math.abs((t[0]-x)*(v-y)-(t[1]-y)*(u-x))/len;
          if(along<via[4]/2||len-along<via[4]/2||dist+w/2>=via[4]/2)continue;
          const join=ends(lines[long]).map(pt=>link(pt,s)).find(k=>k>=0);
          if(join===undefined)continue;
          drop.add(short);drop.add(join);
          break;
        }
        if(drop.has(short))break;
      }
      if(drop.has(i)||drop.has(j))continue;
    }
    // When two routes leave a common vertex and overlap for only
    // part of a straight, fan out at the existing downstream junction.
    // Keep all via and pad centres, including that junction itself.
    if(branch){
      for(const [long,short] of [[i,j],[j,i]]){
        if(drop.has(i)||drop.has(j))break;
        const [net,layer,,,,,width]=lines[long];
        for(const [s,t]of [ends(lines[long]),ends(lines[long]).reverse()]){
          if(drop.has(long))break;
          const dx=Math.sign(t[0]-s[0]),dy=Math.sign(t[1]-s[1]);
          if(dx&&dy)continue;
          for(const [a,b]of [ends(lines[short]),ends(lines[short]).reverse()]){
            const bridge=link(s,a);
            if(!(bridge>=0)||incident(s).length!==2||pins.some(v=>same(v,s))||
                (b[0]-a[0])*dx+(b[1]-a[1])*dy<=0)continue;
            const reach=(t[0]-b[0])*dx+(t[1]-b[1])*dy;
            const offset=Math.abs((t[0]-b[0])*dy-(t[1]-b[1])*dx);
            if(offset<.1||offset>width/2||reach<offset+width/2)continue;
            const mid=dx?[b[0]+dx*offset,t[1]]:[t[0],b[1]+dy*offset];
            drop.add(long);drop.add(bridge);
            added.push([net,layer,...b,...mid,width],[net,layer,...mid,...t,width]);
            break;
          }
        }
      }
    }
    if(drop.has(i)||drop.has(j))continue;
    for(const [u,v] of [ends(b),ends(b).reverse()]){
      const left=link(p,u),right=link(q,v);
      if(left===undefined||right===undefined)continue;
      const removable=[[p,left,i],[q,right,i],[u,left,j],[v,right,j]].find(([x,k])=>
        k>=0&&incident(x).length===2&&!pins.some(t=>same(t,x)));
      if(!removable)continue;
      drop.add(removable[1]);
      drop.add(removable[2]);
      break;
    }
  }
  if(!drop.size)return;
  return {lines:lines.filter((_,i)=>!drop.has(i)).concat(added),removed:[...drop],...(added.length?{added}:{})};
}
