// Read evidence at the same project, footprint and pin identity. A matching
// electrical assignment is not evidence of a matching designator or package.
import path from 'node:path';
import {readFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const signature=pins=>pins.map(p=>JSON.stringify([p.number,p.net??''])).sort();
const samePins=(a,b)=>JSON.stringify(signature(a))===JSON.stringify(signature(b));
export function diagnoseBindings(pcb,connectivity,raw){
  const netlist=connectivity?.netlist;
  need(pcb?.status==='ok'&&pcb.truncated===false&&pcb.projectUuid&&
    connectivity?.status==='ok'&&pcb.projectUuid===connectivity.projectUuid&&
    pcb.projectUuid===netlist?.projectUuid&&Array.isArray(netlist.components)&&
    Array.isArray(pcb.components),'BINDING_SOURCE_MISMATCH');
  const issues=[],aliases=[],absent=[],models=[];
  const physical=pcb.components;
  const named=new Set(physical.map(c=>c.designator?.toUpperCase()));
  const targets=new Set();
  const symbols=netlist.components.filter(c=>c.convertToPcb);
  for(const c of physical){
    const matches=symbols.filter(s=>c.uniqueId&&s.uniqueId===c.uniqueId);
    if(matches.length!==1||physical.filter(p=>p.uniqueId===c.uniqueId).length!==1){
      issues.push({code:'UNBOUND_PCB_COMPONENT',ref:c.designator,id:c.id,uniqueId:c.uniqueId,
        pads:c.pins?.map(p=>[p.number,p.net])});
      continue;
    }
    const s=matches[0];
    for(const pin of s.pins)if(!c.pins.some(p=>p.number===pin.number))
      absent.push({uniqueId:c.uniqueId,ref:c.designator,number:pin.number,name:pin.name,net:pin.net,
        assignment:pin.net?'assigned':'no-net-listed'});
    const model=!!s.footprintUuid&&s.footprintUuid===c.footprint?.uuid;
    if(!model)models.push({ref:c.designator,uniqueId:c.uniqueId,schematic:s.footprintUuid,pcb:c.footprint?.uuid});
    if(c.designator===s.designator)continue;
    const alias={uniqueId:c.uniqueId,id:c.id,from:c.designator,to:s.designator,
      footprint:s.footprintUuid,pins:s.pins.map(p=>[p.number,p.net])};
    const key=s.designator?.toUpperCase();
    // A library-free part may have no supplier code. Require both
    // original native netlists and the exact device instance in this case.
    const source=raw?.logical?.components?.[c.uniqueId],target=raw?.electrical?.components?.[c.uniqueId];
    const device=c.device?.uuid?.uuid??c.device?.uuid;
    const exact=typeof device==='string'&&device.length>0&&source&&target&&
      [raw.logical,raw.electrical].every(t=>t.projectId===pcb.projectUuid&&t.version==='2.0.0')&&
      source.props.Designator===s.designator&&target.props.Designator===c.designator&&
      [source,target].every(t=>t.props.Device===device&&t.props.Footprint===s.footprintUuid&&
        Object.entries(t.pinInfoMap).every(([n,p])=>p.number===n&&typeof p.net==='string')&&
        samePins(s.pins,Object.values(t.pinInfoMap)));
    const supplier=s.supplierId&&s.manufacturerPart;
    if(!model||!s.pins.length||!samePins(s.pins,c.pins)||!s.designator||!c.designator||
      !/^[A-Za-z][\w.-]{0,79}$/.test(s.designator)||named.has(key)||targets.has(key)||
      c.primitiveLock!==false||(!supplier&&!exact)||(s.supplierId??'')!==(c.supplierId??'')||
      (s.manufacturerPart??'')!==(c.manufacturerPart??''))
      issues.push({code:'UNPROVEN_DESIGNATOR',ref:c.designator});
    targets.add(key);
    aliases.push(alias);
  }
  const comparison=connectivity.comparison;
  const matches=comparison?.status==='matched'&&!comparison.mismatches?.length&&!comparison.issues?.length;
  const ready=matches&&aliases.length>0&&physical.length===symbols.length&&named.size===physical.length&&
    !issues.length&&!absent.length&&!models.length&&!netlist.issues?.length;
  return {comparison:comparison?.status,issues,absent,models,aliases,canAlign:ready,documentUuid:pcb.documentUuid};
}

export async function captureBindings(dir,hashes){
  const load=async name=>{
    const file=path.join(dir,name);
    need((await stat(file)).size<=32*1024*1024,'BINDING_SIZE');
    const buf=await readFile(file);
    return {sha:createHash('sha256').update(buf).digest('hex'),value:JSON.parse(buf)};
  };
  let pair;
  try{pair=await load('connectivity.json');}
  catch(e){if(e.code==='ENOENT')return;throw e;}
  const doc=await load('pcb-document.json');
  need(doc.sha===hashes['pcb-document.json'],'BINDING_SOURCE_CHANGED');
  return {...diagnoseBindings(doc.value,pair.value),connectivitySha256:pair.sha};
}

// Project the observed, aligned names back to the original trial keys only
// for geometric comparison. The raw native document and netlist are retained.
export function originalRefs(doc,aliases){
  if(!aliases?.length)return doc;
  const changes=new Map();
  for(const a of aliases){
    const group=doc.components.filter(c=>c.uniqueId===a.uniqueId);
    const c=group[0];
    need(group.length===1&&c.designator===a.to&&c.footprint?.uuid===a.footprint&&
      samePins(c.pins,a.pins.map(([number,net])=>({number,net})))&&!changes.has(a.to),
      'ALIGNED_IDENTITY_CHANGED');
    changes.set(a.to,a.from);
  }
  return {...doc,components:doc.components.map(c=>({...c,designator:changes.get(c.designator)??c.designator}))};
}
export function originalGeometry(data,aliases){
  if(!aliases?.length)return data;
  const names=new Map(aliases.map(a=>[a.to,a.from]));
  return {...data,components:data.components.map(c=>({...c,ref:names.get(c.ref)??c.ref}))};
}

const MM=.0254;
const delta=(a,b)=>Math.hypot(a.xMil-b.xMil,a.yMil-b.yMil);
const samePosition=(a,b)=>a.number===b.number&&a.net===b.net&&delta(a,b)<.12;

// Report the physical reason for a blocked opposite-face arrangement. The
// projected package extent is conservative. It does not prove a 3D collision.
export function mechanicalReview(data,options,blocked){
  const {edgeContacts=[],edgeRulesMM,mechanicalHoles=[]}=data.identity;
  const holes=mechanicalHoles.map(h=>{
    const required=h.plated?Math.max(edgeRulesMM?.through??0,edgeRulesMM?.hole??0):null;
    const requiredMM=required||null;
    return {...h,requiredMM,shortfallMM:requiredMM?Math.max(0,Number((requiredMM-h.gapMM).toFixed(7))):null};
  });
  const intrusions=[];
  if(blocked?.code==='FIXED_CONFLICT'){
    const owner=data.components.find(c=>c.ref===blocked.ref);
    const fit=(a,b)=>{
      if(!a||!b?.bounds||a.layer===b.layer)return;
      const {minX,minY,maxX,maxY}=b.bounds;
      for(const p of a.pads.filter(t=>t.layer!==a.layer)){
        const x=p.rotation*Math.PI/180,c=Math.abs(Math.cos(x)),s=Math.abs(Math.sin(x));
        const dx=(p.width*c+p.height*s)/2,dy=(p.width*s+p.height*c)/2;
        const gap=Math.hypot(Math.max(0,minX-p.x-dx,p.x-dx-maxX),Math.max(0,minY-p.y-dy,p.y-dy-maxY))*MM;
        const overlapX=Math.min(maxX,p.x+dx)-Math.max(minX,p.x-dx);
        const overlapY=Math.min(maxY,p.y+dy)-Math.max(minY,p.y-dy);
        if(gap<options.partGapMM||overlapX>0&&overlapY>0)
          intrusions.push({land:a.ref+'.'+p.number,net:p.net,opposingBody:b.ref,side:b.layer,
            gapMM:gap,overlapMM:[overlapX,overlapY].map(v=>Math.max(0,v*MM))});
      }
    };
    for(const ref of blocked.blockers??[]){
      const other=data.components.find(c=>c.ref===ref);
      fit(owner,other);fit(other,owner);
    }
  }
  return {edgeContacts:edgeContacts.length,holes,intrusions,requiresAssemblyReview:intrusions.length>0};
}

// Bind native errors by the preserved primitive ID, terminal, net, NC position
// and DRC witness, never by counts or the order of the error list.
export function edgeReview(original,actual,sourcePads,drc,approaches){
  if(!actual.length&&!original.length)return;
  const rows=drc.errors.flatMap(e=>e.list?.flatMap(g=>g.list??[])??[]);
  const consumed=new Set(),seen=new Set();
  const contacts=actual.map(c=>{
    const src=sourcePads.filter(p=>samePosition(c,p));
    const before=original.filter(p=>samePosition(c,p)&&Math.abs(c.diameterMM-p.diameterMM)<.0001);
    const approach=approaches.filter(p=>p.land===c.land&&p.net===c.net&&p.landed&&
      c.portMil&&Math.hypot(p.port[0]-c.portMil[0],p.port[1]-c.portMil[1])<.12);
    const id=src.length===1?src[0].id:undefined;
    const evidence=[];
    if(id&&!seen.has(id))for(const type of ['TH Pad','Hole']){
      const idx=rows.flatMap((row,i)=>{
        const a=row.explanation?.errData;
        if(row.errorType!=='Clearance Error'||row.errorObjType!=='Board Outline to '+type||
          a?.obj2!==id||a.obj1Type!=='Board Outline'||a.obj2Type!==type||
          a.obj2Suffix!=='('+c.net+'): '+id||a.minDistance!==0||!row.objs?.includes(id)||
          !(Math.hypot(row.pos?.x*10-c.xMil,row.pos?.y*10-c.yMil)*MM<c.diameterMM/2))return [];
        return [i];
      });
      if(idx.length===1&&!consumed.has(idx[0])){
        const row=rows[idx[0]];
        consumed.add(idx[0]);
        evidence.push({type,id:row.globalIndex,required:row.explanation.param?.shouldBe,position:row.pos});
      }
    }
    seen.add(id);
    const paired=!!id&&before.length===1&&before[0].land===c.land&&
      before[0].kind===c.kind&&Math.abs(before[0].retained-c.retained)<.00001&&
      c.kind==='plated-edge-contact'&&c.ringCoverage?.length===2&&c.ringCoverage.every(v=>v>=.9999)&&
      approach.length===1&&evidence.length===2;
    return {land:c.land,net:c.net,primitiveId:id,paired,errors:evidence};
  });
  const errors=drc.errors.reduce((n,e)=>n+e.count,0);
  return {status:'review-required',contacts,paired:contacts.filter(c=>c.paired).length,
    outsideErrors:Math.max(0,errors-consumed.size),fullyAttributed:drc.status==='ok'&&drc.strict===true&&
      drc.userInterface===false&&errors===rows.length&&contacts.length===original.length&&
      errors===consumed.size&&contacts.every(c=>c.paired),waived:0};
}

// An unnetted, annulus-free round hole can be named by a V2 standalone
// pad or by an NC record. Require unique drill witnesses on both sides.
// Only reconcile representation. Never relocate the component or resize a cut.
export function matchDrillRecords(group,reference,exchange){
  const aliases=[];
  const same=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x-y)<.001;
  const bare=p=>p&&p.net===''&&p.layer===12&&['C','O'].includes(p.shape)&&p.hole>0&&
    same(p.width,p.hole)&&same(p.height,p.hole)&&!p.slot&&!p.unplated&&
    (!p.drill||p.drill[1]===0&&p.drill[2]===0&&same(p.drill[0],p.hole));
  const proven=(identity,c,holes)=>{
    if(!identity?.standalone?.includes(c.ref)||c.pads.length!==1||!bare(c.pads[0]))return false;
    const p=c.pads[0];
    const evidence=(identity.mechanicalHoles??[]).filter(h=>h.ref===c.ref&&h.number===p.number&&
      h.plated===true&&!h.crossesOutline&&same(h.diameterMM/.0254,p.hole)&&same(h.xMil,p.x)&&same(h.yMil,p.y));
    return evidence.length===1&&holes?.includes(c.ref+'.'+p.number);
  };
  const components=exchange.components.map(c=>{
    if(!exchange.identity?.mechanical?.[c.ref]||
       !proven(exchange.identity,c,exchange.connectivity?.holesWithoutAnnulus))return c;
    const p=c.pads[0];
    const matching=group.components.filter(q=>q.locked&&proven(reference.identity,q,reference.authorCopper?.holesWithoutAnnulus)&&
      q.layer===c.layer&&same(q.x,c.x)&&same(q.y,c.y)&&q.pads[0].number===p.number&&
      same(q.pads[0].x,p.x)&&same(q.pads[0].y,p.y)&&same(q.pads[0].hole,p.hole));
    if(matching.length!==1)return c;
    const q=matching[0];
    if(c.ref===q.ref)return c;
    need(!aliases.some(v=>v.to===q.ref)&&!exchange.components.some(x=>x.ref===q.ref),'AMBIGUOUS_DRILL_BINDING');
    aliases.push({from:c.ref,to:q.ref,xMil:p.x,yMil:p.y,diameterMil:p.hole});
    return {...c,ref:q.ref,pads:[{...p,shape:q.pads[0].shape,drill:q.pads[0].drill}]};
  });
  return {normalized:{...exchange,components},aliases};
}

// V2 rule 7 forbids pours, not tracks. Only a single, fully readable
// no-pour rule is supported by the detached trace-only workflow.
// Editor exports may reverse a closed straight ring. Compare vertices
// exactly up to cyclic rotation and winding, never just area or bounds.
function equivalentPolygon(a,b){
  if(JSON.stringify(a)===JSON.stringify(b))return true;
  const vertices=p=>{
    if(!Array.isArray(p)||p.length<9||p.length>8193||p[2]!=='L'||p.length%2!==1||
        p[0]!==p.at(-2)||p[1]!==p.at(-1)||!p.every((x,i)=>i===2||Number.isFinite(x)))return;
    return [[p[0],p[1]],...Array.from({length:(p.length-5)/2},(_,i)=>[p[i*2+3],p[i*2+4]])]
      .map(x=>JSON.stringify(x));
  };
  const x=vertices(a),y=vertices(b);
  if(!x||!y||x.length!==y.length||new Set(x).size!==x.length)return false;
  const start=y.indexOf(x[0]);
  return start>=0&&[1,-1].some(d=>x.every((v,i)=>v===y[(start+i*d+y.length)%y.length]));
}

export function checkNoPourRegions(expected,inventory){
  const regions=inventory.objects.filter(o=>o.kind==='Region');
  need(regions.length===expected.length&&new Set(regions.map(r=>r.primitiveId)).size===regions.length&&
    new Set(expected.map(r=>r.primitiveId)).size===expected.length,'REGION_COUNT_CHANGED');
  if(!expected.length)return;
  need(!inventory.objects.some(o=>['Pour','Poured'].includes(o.kind)),'POUR_REQUIRES_REGION_CHECK');
  for(const row of expected){
    const observed=regions.find(q=>q.primitiveId===row.primitiveId);
    need(row.primitiveId&&[1,2,12].includes(row.layer)&&row.ruleType?.length===1&&row.ruleType[0]===7&&
      Array.isArray(row.complexPolygon)&&row.complexPolygon.length>=5&&observed?.layer===row.layer&&
      observed.primitiveLock===row.primitiveLock&&observed.lineWidth===row.lineWidth&&
      JSON.stringify(observed.ruleType)===JSON.stringify(row.ruleType)&&
      equivalentPolygon(observed.complexPolygon,row.complexPolygon),'RETAINED_REGION_REQUIRES_REVIEW');
  }
}

// Only a through via proven locked, unnetted and free of component
// ownership on the paired exchange and native snapshot may survive a strip.
export function protectedViaIds(expected=[],routing){
  const ids=new Set();
  for(const e of expected){
    const rows=routing.objects.filter(o=>o.primitiveId===e.id);
    const v=rows[0];
    need(e.id&&!ids.has(e.id)&&rows.length===1&&v.kind==='Via'&&v.net===''&&v.primitiveLock===true&&
      v.viaType===0&&!v.componentOwnership&&e.hole>0&&e.diameter>e.hole&&
      [v.x-e.x,v.y-e.y,v.holeDiameter-e.hole,v.diameter-e.diameter].every(n=>Number.isFinite(n)&&Math.abs(n)<=.00011),
      'PROTECTED_VIA_CHANGED');
    ids.add(e.id);
  }
  return ids;
}
