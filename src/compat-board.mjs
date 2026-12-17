// Explicit exchange-file compatibility checks. Imports and inspections use
// disposable headless projects. Proposed edits are always separate archives.
import {copyFile,mkdir,mkdtemp,readFile,realpath,writeFile,stat,unlink,rmdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {pcbScript} from './pcb.mjs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {withFreshRead} from './resources.mjs';
import {scripts} from './native-scripts.mjs';
import {factsScript} from './native-facts.mjs';
import {readOwnedRouting,routingScript} from './p3.mjs';
import {manufactureScript} from './manufacturing.mjs';
import {cam} from './bench-board.mjs';
import {boardTarget,rerouteBoard} from './reroute-board.mjs';
import {diagnoseBindings} from './board-diagnostics.mjs';
import {boardDigest} from './board-snapshot.mjs';

const file=z.string().max(4096).refine(path.isAbsolute);
const label=z.string().min(1).max(100);
const fields={source:file,boardName:label.optional(),outputDirectory:file};
const explicit=z.object({
  restoreLands:z.array(label).length(1).optional(),linkHeader:label.optional(),
  alignDesignators:z.literal(true).optional(),
  useSchematicDevices:z.literal(true).optional(),
  unwrapWireSegments:z.literal(true).optional(),reconcilePassives:z.literal(true).optional(),
  backPassives:z.array(label).min(1).max(24).refine(v=>new Set(v).size===v.length).optional(),
  flexContacts:z.object({insetMM:z.number().finite().min(.01).max(.15)}).strict().optional(),
  socketed:z.object({part:label,socket:label}).strict().optional(),
  clearOrphanOverrides:z.array(label).min(1).max(30).refine(a=>a.length===new Set(a).size).optional(),
  boreTrial:z.object({ref:label,maxMM:z.number().finite().positive().max(1)}).strict().optional()
}).strict().refine(v=>Object.keys(v).length>0&&
  (!(v.useSchematicDevices||v.socketed||v.unwrapWireSegments||v.flexContacts)||Object.keys(v).length===1)&&
  (!(v.backPassives||v.reconcilePassives)||Object.keys(v).every(k=>['backPassives','reconcilePassives'].includes(k)))&&
  [v.restoreLands,v.linkHeader,v.useSchematicDevices,v.socketed,v.unwrapWireSegments,v.alignDesignators||v.clearOrphanOverrides].filter(Boolean).length<=1);
export const compatInput=z.discriminatedUnion('action',[
  z.object({...fields,action:z.literal('capture'),hostProject:file,flexEvidence:z.literal(true).optional()}).strict(),
  z.object({...fields,action:z.literal('prepare'),captureDirectory:file,edits:explicit}).strict(),
  z.object({...fields,action:z.literal('test'),captureDirectory:file,edits:explicit,hostProject:file,benchmarkRequest:file}).strict()
]);
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const store=(dir,key,value)=>writeFile(path.join(dir,key+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
const sha=b=>createHash('sha256').update(b).digest('hex');
const hash=async f=>sha(await readFile(f));
const same=(x,y)=>boardDigest(x)===boardDigest(y);
const names=['pcb-document','routing','drc','connectivity','schematic-net','pcb-net'];
const base={version:VERSION,manufacturingReady:false,selected:null};

export function compareNativePair(logical,electrical){
  need(logical?.projectId&&logical.projectId===electrical?.projectId&&logical.version==='2.0.0'&&
    logical.version===electrical.version&&logical.components&&electrical.components,'COMPAT_PAIR_SCOPE');
  const onlySchematic=[],onlyPcb=[],refs=[],models=[],missing=[],extra=[],different=[],overrides=[];
  let matched=0;
  const left=new Map(Object.entries(logical.components)),right=new Map(Object.entries(electrical.components));
  need(left.size>0&&right.size>0,'COMPAT_EMPTY_NETLIST');
  for(const [uid,c] of left){
    const p=right.get(uid);
    if(!p){onlySchematic.push({uid,ref:c.props.Designator});continue;}
    const ref=p.props.Designator;
    if(c.props.Designator!==ref)refs.push({uid,schematic:c.props.Designator,pcb:ref});
    for(const field of ['Device','Footprint'])if(c.props[field]!==p.props[field])
      models.push({uid,ref,field,schematic:c.props[field],pcb:p.props[field]});
    if(!Object.hasOwn(c.props,'Standardization Check')&&p.props['Standardization Check']==='false')
      overrides.push({uid,ref,property:'Standardization Check',pcb:'false'});
    for(const [number,pin] of Object.entries(c.pinInfoMap)){
      if(!Object.hasOwn(p.pinInfoMap,number)){missing.push({uid,ref,number,name:pin.name,net:pin.net});continue;}
      const pad=p.pinInfoMap[number];
      if(typeof pin.net!=='string'||pin.net!==pad.net||number!==pin.number||number!==pad.number)
        different.push({uid,ref,number,schematic:pin.net,pcb:pad.net});
      else matched++;
    }
    for(const number of Object.keys(p.pinInfoMap))if(!Object.hasOwn(c.pinInfoMap,number))extra.push({uid,ref,number});
  }
  for(const [uid,c] of right)if(!left.has(uid))onlyPcb.push({uid,ref:c.props.Designator});
  return {onlySchematic,onlyPcb,refs,models,missing,extra,different,overrides,matched};
}

// Surface only evidence-backed actions. Every edit remains opt-in and
// will be checked again against the unmodified V2 archive before writing.
export function sourceAdvice(logical,electrical,pair,bindings){
  const steps=[];
  const noConflicts=!pair.different.length&&!pair.extra.length&&!pair.missing.length&&
    !pair.onlyPcb.length&&!pair.overrides.length;
  if(pair.different.length&&pair.matched===0&&pair.different.every(p=>p.schematic===''&&p.pcb)&&
    Object.values(logical.components).every(c=>Object.values(c.pinInfoMap).every(p=>p.net==='')))
    steps.push({edits:{unwrapWireSegments:true},review:'inspect-wire-structure',requiresReimport:true});
  if(!pair.different.length&&!pair.models.length&&!pair.extra.length&&!pair.refs.length&&!pair.missing.length&&
    !pair.overrides.length&&pair.onlySchematic.length>0&&pair.onlySchematic.length===pair.onlyPcb.length&&
    pair.onlyPcb.every(p=>/^\$[1-9]\d*$/.test(p.uid)&&/^[RC][1-9]\d*$/.test(p.ref)&&
      pair.onlySchematic.filter(s=>s.ref===p.ref).length===1)){
    const evidence=pair.onlyPcb.map(({uid,ref})=>{
      const other=pair.onlySchematic.find(s=>s.ref===ref);
      const a=logical.components[other.uid],b=electrical.components[uid];
      return {ref,old:uid,proposed:other.uid,oldLabel:b.props.Name,label:a.props.Name,
        oldSupplier:b.props['Supplier Part'],supplier:a.props['Supplier Part'],
        unassigned:Object.values(a.pinInfoMap).filter(p=>!p.net).map(p=>p.number)};
    });
    steps.push({edits:{reconcilePassives:true},review:'detached-passives',requiresBomReview:true,
      requiresGeometryProof:true,evidence});
  }
  if(noConflicts&&bindings.canAlign&&!pair.models.length&&!pair.onlySchematic.length)
    steps.push({edits:{alignDesignators:true},evidence:pair.refs,review:'designators'});
  if(noConflicts&&bindings.comparison==='matched'&&!bindings.issues.length&&!pair.onlySchematic.length&&
    !pair.refs.length&&pair.models.length&&pair.models.every(v=>v.field==='Device')){
    const evidence=pair.models.map(({uid,ref})=>{
      const props=t=>t.components[uid].props;
      const read=t=>Object.fromEntries(['Device','Value','Supplier Part','Manufacturer Part','Footprint']
        .map(k=>[k,props(t)[k]??null]));
      return {uid,ref,source:read(logical),board:read(electrical)};
    });
    steps.push({edits:{useSchematicDevices:true},review:'bill-of-materials',evidence});
  }
  if(noConflicts&&pair.onlySchematic.length===1&&!pair.models.length&&!pair.refs.length){
    const {uid,ref}=pair.onlySchematic[0],part=logical.components[uid];
    const pins=Object.values(part.pinInfoMap);
    if(pins.length>=4&&pins.length%2===0&&pins.every(p=>p.net==='')){
      const matches=Object.entries(electrical.components).filter(([id,p])=>
        /^(SK|XS|SOCKET|J)[0-9]+$/i.test(p.props.Designator)&&p.props['Supplier Footprint']&&
        p.props['Supplier Footprint']===part.props['Supplier Footprint']&&
        Object.keys(p.pinInfoMap).length===pins.length&&pins.every(t=>{
          const n=p.pinInfoMap[t.number]?.net;
          return n&&n===logical.components[id]?.pinInfoMap[t.number]?.net&&
            (n===t.name||['VCC+','VDD+'].includes(t.name)&&t.name.slice(0,-1)===n);
        }));
      if(matches.length===1)steps.push({review:'socket-assembly',edits:{socketed:{part:ref,socket:matches[0][1].props.Designator}},
        retainBom:true,pinCount:pins.length,requiresFootprintCheck:true});
    }
  }
  return steps;
}

// Regenerate a stale single-layer pour only in a newly imported flex proposal.
// The original archive, capture and all existing project sessions remain read-only.
async function rebuildFlex(a,dir,imported,boardName,sessions){
  const folder=await realpath(await mkdtemp(path.join(tmpdir(),'pcb-flex-')));
  const edit=path.join(folder,'trial.eprj2'),work=path.join(dir,'trial.eprj2');
  need(a.headlessOnly&&/^[\x20-\x7e]+$/.test(edit),'FLEX_HIDDEN_REQUIRED');
  await copyFile(imported.path,edit,constants.COPYFILE_EXCL);
  const before=await sessions();
  need(await hash(edit)===imported.outputSha256,'FLEX_COPY_CHANGED');
  await store(dir,'refresh-intent',{edit,work,source:imported.outputSha256,boardName});
  const opened=(await a.call(['open','--path',edit,'--headless','true'],35000)).value;
  const sid=opened.sessionId;
  need(opened.headless===true&&opened.path===edit&&sid&&!before.some(r=>r.sessionId===sid),'FLEX_HIDDEN_REQUIRED');
  const guard=async()=>{
    for(let i=0;;i++){
      const rows=await sessions();
      need(!rows.some(s=>!s.headless&&!before.some(b=>s.sessionId===b.sessionId)),'VISIBLE_SESSION_CHANGED');
      const matches=rows.filter(r=>r.sessionId===sid);
      if(!matches.length&&i<6){await delay(300);continue;}
      const [s]=matches;
      need(matches.length===1&&s.origin==='cli'&&s.status==='alive'&&s.headless&&s.path===edit,'FLEX_HIDDEN_REQUIRED');
      return;
    }
  };
  let savedOk=false;
  try{
    await store(dir,'open',opened);
    await guard();
    let info=await a.invoke(sid,scripts.project({waitForReady:true}));
    for(let i=0;info.status!=='ok'&&i<8;i++){
      await delay(350);
      await guard();
      info=await a.invoke(sid,scripts.project({waitForReady:true}));
    }
    await store(dir,'project',info);
    need(info.status==='ok','FLEX_NATIVE_UNAVAILABLE');
    const t=await boardTarget(a,info,sid,boardName);
    const raw=await readOwnedRouting(a,t);
    const pours=raw.objects.filter(o=>o.kind==='Pour'),p=pours[0];
    need(raw.status==='ok'&&pours.length===1&&p.net&&p.layer===1&&!p.primitiveLock&&
      p.pourFillMethod==='solid'&&p.pourName,'FLEX_SINGLE_POUR_REQUIRED');
    await guard();
    const fill=await a.invokeLossless(sid,routingScript({...t,operation:'rebuild_plane',planeId:p.primitiveId,
      plan:{name:p.pourName,layer:p.layer,net:p.net}}),60000);
    await store(dir,'rebuild',fill);
    need(fill.status==='ok'&&fill.rebuilt?.length,'FLEX_FILL_UNCONFIRMED');
    await guard();
    const saved=await a.invoke(sid,pcbScript({...t,operation:'save'}),45000);
    await store(dir,'save',saved);
    need(saved.nativeSaveResult===true,'SAVE_UNCONFIRMED');
    savedOk=true;
  }finally{
    await guard();
    const closed=(await a.call(['session','close','--session',sid,'--destroy'],27000)).value;
    await store(dir,'close',closed);
    need(closed.status==='closed'&&!(await sessions()).some(s=>s.sessionId===sid&&s.status==='alive'),'CLOSE_FAILED');
    if(!savedOk&&await hash(edit)===imported.outputSha256){
      await unlink(edit);
      await rmdir(folder);
    }
  }
  const digest=await hash(edit);
  await copyFile(edit,work,constants.COPYFILE_EXCL);
  need(await hash(work)===digest&&await hash(edit)===digest&&await hash(imported.path)===imported.outputSha256,
    'FLEX_SEAL_MISMATCH');
  await store(dir,'seal',{edit,work,digest,sessionId:sid});
  await unlink(edit);
  await rmdir(folder);
  return {path:work,outputSha256:digest};
}

async function capture(q,a,sourceHash,refresh=false){
  need(a?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const dir=q.outputDirectory,hostHash=await hash(q.hostProject);
  const doctor=await a.dispatch('jlc_eda_doctor',{});
  need(doctor.editorConnected,'EDITOR_REQUIRED');
  const sessions=async()=>(await a.call(['session','list'])).value;
  const before=await sessions();
  async function isolated(ctx){
    const rows=await sessions();
    need(ctx.inspectionCopy&&ctx.freshDiskContext&&!before.some(s=>s.sessionId===ctx.sessionId)&&
      !rows.some(s=>!s.headless&&!before.some(b=>s.sessionId===b.sessionId))&&
      rows.some(s=>s.sessionId===ctx.sessionId&&s.path===ctx.path&&s.headless===true&&s.origin==='cli'),
      'HIDDEN_COPY_REQUIRED');
  }
  const imported=await withFreshRead(a,q.hostProject,async host=>{
    await isolated(host);
    need(host.sourceSha256===hostHash&&await hash(q.source)===sourceHash,'COMPAT_SOURCE_CHANGED');
    return a.dispatch('jlc_eda_create_work_project',{outputDirectory:path.join(dir,'import'),
      requestId:'compat-'+randomUUID(),projectImport:{sourcePath:q.source,sessionId:host.sessionId,expectedProjectUuid:host.project.uuid}});
  });
  await store(dir,'imported',imported);
  need(imported.status==='ok'&&imported.resourceCleanup?.status==='ok'&&imported.readback?.resourceCleanup?.status==='ok'&&
    imported.sourceSha256===sourceHash&&await hash(imported.path)===imported.outputSha256,'COMPAT_IMPORT_UNCONFIRMED');
  const sealed=refresh?await rebuildFlex(a,dir,imported,q.boardName,sessions):imported;
  const summary=await withFreshRead(a,sealed.path,async fresh=>{
    await isolated(fresh);
    need(fresh.sourceSha256===sealed.outputSha256,'COMPAT_NATIVE_CHANGED');
    const boards=fresh.boards.filter(b=>!q.boardName||b.name===q.boardName);
    need(boards.length===1&&boards[0].schematicPageUuids.length===1,'COMPAT_SINGLE_BOARD_PAGE');
    const b=boards[0],sid=fresh.sessionId;
    const t={sessionId:sid,expectedProjectUuid:fresh.project.uuid,pcbDocumentUuid:b.pcbDocumentUuid,
      schematicUuid:b.schematicUuid,schematicPageUuid:b.schematicPageUuids[0],schematicPageUuids:b.schematicPageUuids};
    const raw=async(kind,documentUuid,operation)=>{
      const target={...t,kind,documentUuid,operation};
      const focus=await a.invoke(sid,scripts.focus(target));
      need(focus.status==='ok','COMPAT_DOCUMENT_NOT_READY');
      const r=await a.invokeLossless(sid,factsScript(target),45000);
      need(r.status==='ok','COMPAT_RAW_NETLIST_UNAVAILABLE');
      const parsed=JSON.parse(r.source);
      need(parsed.projectId===fresh.project.uuid,'COMPAT_NETLIST_TARGET');
      await store(dir,kind+'-net',parsed);
      return parsed;
    };
    const logical=await raw('schematic',t.schematicPageUuid,'netlist');
    const electrical=await raw('pcb',t.pcbDocumentUuid,'pcb_netlist');
    const doc=await a.jlc_eda_read_document({...t,documentUuid:t.pcbDocumentUuid,kind:'pcb',
      includePins:true,includeGeometry:true,limit:200});
    const routing=await readOwnedRouting(a,t);
    need(doc.status==='ok'&&!doc.truncated&&routing.status==='ok'&&routing.layers===2,'COMPAT_BOARD_READ');
    await store(dir,'pcb-document',doc);await store(dir,'routing',routing);
    const drc=await a.invokeLossless(sid,routingScript({...t,operation:'check'}),60000);
    await store(dir,'drc',drc);
    need(drc.status==='ok'&&drc.strict===true&&drc.userInterface===false&&Array.isArray(drc.errors)&&
      same(drc.beforeRules,drc.afterRules)&&same(drc.beforeRules,routing.ruleConfiguration),'COMPAT_RULES_CHANGED');
    const f=await a.invoke(sid,manufactureScript({...t,kind:'gerber'}),60000,18*1024**2);
    need(f.status==='ok','COMPAT_GERBER_EXPORT');
    const bytes=Buffer.from(f.data,'base64');
    need(bytes.length===f.bytes,'COMPAT_TRUNCATED_GERBER');
    await writeFile(path.join(dir,'fabrication.zip'),bytes,{flag:'wx',mode:0o600});
    const conn=await a.jlc_eda_read_connectivity(t);
    await store(dir,'connectivity',conn);
    need(conn.status==='ok'&&conn.netlist?.projectUuid===logical.projectId,'COMPAT_UNBOUND_CONNECTIVITY');
    await isolated(fresh);
    const pair=compareNativePair(logical,electrical),bindings=diagnoseBindings(doc,conn,{logical,electrical});
    return {status:'ok',headless:true,boardName:b.name,sourceSha256:fresh.sourceSha256,sha256:sha(bytes),
      comparison:conn.comparison?.status,pair,bindings,proposals:sourceAdvice(logical,electrical,pair,bindings),
      errors:drc.errors.map(e=>({name:e.name,count:e.count})),sourceUnchanged:await hash(sealed.path)===fresh.sourceSha256};
  });
  await store(dir,'summary',summary);
  need(summary.status==='ok'&&summary.sourceUnchanged&&summary.resourceCleanup?.sessionNoLongerAlive&&
    summary.resourceCleanup.status==='ok'&&await hash(q.hostProject)===hostHash&&
    await hash(q.source)===sourceHash,'COMPAT_REOPEN_INCOMPLETE');
  if(q.flexEvidence){
    const evidence=await cam({flexEvidence:true,source:q.source,boardName:summary.boardName,fabrication:path.join(dir,'fabrication.zip')});
    need(evidence.hashes.source===sourceHash&&evidence.hashes.fabrication===summary.sha256,'FLEX_CAPTURE_CHANGED');
    const files={};
    for(const key of names)files[key]=await hash(path.join(dir,key+'.json'));
    return {...base,status:'flex_review',sourceHash,files,fabrication:summary.sha256,boardName:summary.boardName,
      pair:summary.pair,evidence,errors:summary.errors,outputDirectory:dir,nativeMutationRequested:true,copyOnly:true};
  }
  const baseline=await cam({source:q.source,boardName:summary.boardName,fabrication:path.join(dir,'fabrication.zip')});
  const seen=await cam({captureDirectory:dir});
  need(baseline.hashes.source===sourceHash&&seen.hashes.fabrication===summary.sha256&&
    same(baseline.bounds,seen.bounds)&&baseline.radius===seen.radius&&
    same(baseline.identity.contourMil??null,seen.identity.contourMil??null),'COMPAT_SOURCE_FAB_MISMATCH');
  const files={};
  for(const key of names)files[key]=await hash(path.join(dir,key+'.json'));
  return {...base,status:'captured',sourceHash,files,fabrication:summary.sha256,boardName:summary.boardName,
    ...(refresh?{sealed,flex:baseline.identity.flex}:{}),
    pair:summary.pair,bindings:summary.bindings,errors:summary.errors,proposals:summary.proposals,
    holes:seen.identity.mechanicalHoles,castellations:seen.identity.castellations,
    pinProjection:baseline.identity.pinProjection??[],shapeCount:baseline.identity.componentShapes?.length??0,
    footprintOverrides:baseline.identity.footprintOverrides,connectivity:seen.connectivity,
    outputDirectory:dir,nativeMutationRequested:true,copyOnly:true};
}

// Internal use by revise-board. Only plans derived from matched, re-opened
// component identities are supplied by the constraint engine.
export async function parameterProposal(source,captureDirectory,outputDirectory,boardName,parameterCandidates,sourceHash){
  need(await hash(source)===sourceHash,'REVISION_SOURCE_CHANGED');
  await mkdir(outputDirectory,{mode:0o700});
  const edits={parameterCandidates};
  await store(outputDirectory,'intent',{action:'revise',sourceHash,edits,boardName});
  const result=await proposal({source,captureDirectory,outputDirectory,boardName,edits},sourceHash);
  await store(outputDirectory,'result',result);
  return result;
}

async function proposal(q,sourceHash){
  const dir=q.captureDirectory;
  const load=async key=>JSON.parse(await readFile(path.join(dir,key+'.json'),'utf8'));
  const record=await load('result'),summary=await load('summary');
  need(record.status===(q.edits.flexContacts?'flex_review':'captured')&&record.sourceHash===sourceHash&&summary.headless===true&&
    summary.status==='ok'&&summary.resourceCleanup?.sessionNoLongerAlive&&summary.sourceUnchanged&&
    (!q.boardName||q.boardName===record.boardName),'COMPAT_CAPTURE_REQUIRED');
  const data={};
  for(const key of names){
    const bytes=await readFile(path.join(dir,key+'.json'));
    need(sha(bytes)===record.files[key],'COMPAT_CAPTURE_CHANGED');
    data[key]=JSON.parse(bytes);
  }
  const flex=q.edits.flexContacts;
  const g=flex?await cam({flexEvidence:true,source:q.source,boardName:record.boardName,fabrication:path.join(dir,'fabrication.zip')}):
    await cam({captureDirectory:dir});
  if(flex)need(same(g,record.evidence)&&g.hashes.source===sourceHash,'FLEX_BINDING');
  need(g.hashes.fabrication===record.fabrication&&record.fabrication===summary.sha256,'COMPAT_FAB_CHANGED');
  const doc=data['pcb-document'],logical=data['schematic-net'],electrical=data['pcb-net'];
  const alignment=diagnoseBindings(doc,data.connectivity,{logical,electrical}),pair=compareNativePair(logical,electrical);
  if(q.edits.useSchematicDevices)need(alignment.comparison==='matched'&&!alignment.issues.length&&
    pair.models.length>0&&pair.models.every(v=>v.field==='Device')&&
    ![pair.onlyPcb,pair.missing,pair.refs,pair.overrides].some(v=>v.length),'COMPAT_DEVICE_SCOPE');
  const socket=q.edits.socketed&&pair.onlySchematic.length===1&&pair.onlySchematic[0].ref===q.edits.socketed.part&&
    ![pair.missing,pair.refs,pair.onlyPcb,pair.models,pair.overrides].some(v=>v.length);
  const unwrap=q.edits.unwrapWireSegments&&pair.different.length>0&&pair.matched===0&&
    pair.different.every(d=>d.schematic===''&&d.pcb)&&Object.values(logical.components)
      .every(c=>Object.values(c.pinInfoMap).every(pin=>pin.net===''));
  need(unwrap||!q.edits.unwrapWireSegments&&!pair.different.length&&
    (!pair.onlySchematic.length||socket||q.edits.reconcilePassives)&&!pair.extra.length,'COMPAT_ACTIVE_NET_DIFFERENCE');
  const geometry=flex?{flex:g.flex,gerber:g.gerber,drc:data.drc.errors}:{...g.identity,bounds:g.bounds,radius:g.radius,holesWithoutAnnulus:g.connectivity.holesWithoutAnnulus};
  const {payload,...info}=await cam({compatibility:true,source:q.source,sourceHash,boardName:record.boardName,
    edits:q.edits,doc,logical,electrical,geometry,alignment});
  const bytes=Buffer.from(payload,'base64');
  need(sha(bytes)===info.sha256&&await hash(q.source)===sourceHash,'COMPAT_PROPOSAL_CHANGED');
  const copy=path.join(q.outputDirectory,'candidate.epro');
  await writeFile(copy,bytes,{flag:'wx',mode:0o600});
  const extras=info.changes.filter(c=>c.kind==='socketed-part').map(c=>{
    const src=logical.components[c.uniqueId].props;
    return {ref:c.ref,quantity:1,socket:c.socket,part:src['Manufacturer Part'],supplier:c.supplier,
      package:src['Supplier Footprint'],device:c.device,pins:c.pins};
  });
  if(extras.length){
    await store(q.outputDirectory,'assembly-parts',{sourceHash,proposal:info.sha256,extras,manufacturingReady:false});
    const table=[['位号','数量','装入插座','器件型号','供应商编号','封装','核对事项'],
      ...extras.map(p=>[p.ref,p.quantity,p.socket,p.part,p.supplier,p.package,'核对原生料单，勿重复采购。核对方向与脚号。'])];
    const csv=table.map(row=>row.map(v=>{
      const s=String(v??'').replace(/[\r\n\t]/g,' ');
      return '"'+(/^[\s]*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';
    }).join(',')).join('\r\n')+'\r\n';
    await writeFile(path.join(q.outputDirectory,'assembly-supplement.csv'),'\uFEFF'+csv,{flag:'wx',mode:0o600});
  }
  return {...base,...info,...(extras.length?{assemblyParts:extras}:{}),status:'proposed',sourceHash,copy,requiresReimport:true,requiresIndependentReview:true,
    ...(q.edits.useSchematicDevices||q.edits.reconcilePassives?{requiresBomReview:true}:{}),
    ...(q.edits.socketed||q.edits.backPassives||q.edits.flexContacts?{requiresAssemblyReview:true}:{}),
    nativeMutationRequested:false,outputDirectory:q.outputDirectory};
}

export async function compatibilityBoard(input,adapter){
  const q=compatInput.parse(input);
  if(q.action!=='prepare')need(adapter?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const st=await stat(q.source);
  need(/\.epro$/i.test(q.source)&&st.isFile()&&st.size>0&&st.size<=8*1024**2,'COMPAT_V2_ARCHIVE_REQUIRED');
  const sourceHash=await hash(q.source);
  await mkdir(q.outputDirectory,{mode:0o700});
  await store(q.outputDirectory,'intent',{sourceHash,action:q.action,edits:q.edits,boardName:q.boardName});
  const result=q.action==='capture'?await capture(q,adapter,sourceHash):
    q.action==='test'?await testProposal(q,adapter,sourceHash):await proposal(q,sourceHash);
  await store(q.outputDirectory,'result',result);
  return result;
}

const readJson=async f=>JSON.parse(await readFile(f,'utf8'));

export function verifyProposalDelta(before,after,changes){
  const {doc,routing,connectivity}=before;
  const previous=doc.components;
  const fresh=after.doc.components;
  const names=new Map(changes.filter(c=>c.kind==='align-designator').map(c=>[c.from,c.to]));
  need(previous.length===fresh.length&&new Set(previous.map(c=>c.id)).size===previous.length&&
    new Set(fresh.map(c=>c.uniqueId)).size===fresh.length&&doc.documentUuid===after.doc.documentUuid&&
    same(routing.ruleConfiguration,after.routing.ruleConfiguration),'COMPAT_RULES_OR_BOARD_CHANGED');
  const preserved=['Line','Arc','Via','Polyline','Region','Fill'];
  const signature=s=>s.objects.filter(o=>preserved.includes(o.kind)).sort((a,b)=>a.primitiveId.localeCompare(b.primitiveId));
  const original=structuredClone(signature(routing));
  const flex=changes.some(t=>t.kind==='contact-inset');
  const endpoints=changes.filter(t=>t.kind==='outline-end');
  need(flex||!endpoints.length,'FLEX_REVIEW_REQUIRED');
  for(const m of endpoints){
    const line=original.find(o=>o.primitiveId===m.id),arc=original.find(o=>o.primitiveId===m.arc);
    need(line?.kind==='Polyline'&&line.layer===11&&line.polygon[2]==='L'&&!line.primitiveLock&&
      arc?.kind==='Polyline'&&arc.layer===11&&['ARC','CARC'].includes(arc.polygon[2])&&[0,3].includes(m.index)&&
      same(line.polygon.slice(m.index,m.index+2),m.before)&&
      [arc.polygon.slice(0,2),arc.polygon.slice(-2)].some(x=>same(x,m.after))&&
      Math.hypot(m.before[0]-m.after[0],m.before[1]-m.after[1])*.0254<=.002,'FLEX_EDGE_CHANGED');
    line.polygon.splice(m.index,2,...m.after);
  }
  if(flex){
    const pour=r=>r.objects.filter(t=>t.kind==='Pour');
    need(pour(routing).length===1&&same(pour(routing),pour(after.routing)),'FLEX_POUR_CHANGED');
  }
  need(same(original,signature(after.routing)),'COMPAT_GEOMETRY_CHANGED');
  const result=[];
  for(const c of previous){
    const ref=names.get(c.designator)??c.designator;
    const hits=fresh.filter(p=>p.designator===ref);
    const p=hits[0];
    const link=changes.find(x=>x.kind==='schematic-counterpart'&&x.ref===ref);
    const binding=changes.find(t=>t.kind==='rebound-passive'&&t.ref===ref);
    const back=changes.find(t=>t.kind==='back-passive'&&t.ref===ref);
    const uid=link?.uniqueId??binding?.uniqueId??c.uniqueId;
    const replacement=binding??changes.find(t=>t.kind==='schematic-device'&&t.uniqueId===uid);
    if(back)need(back.uniqueId===uid&&c.layer===1&&p.layer===2&&p.footprint?.uuid===back.footprint&&
      c.pins.length===2&&c.pins.every(t=>t.layer===1&&!t.hole),'BACK_PASSIVE_CHANGED');
    const identity=v=>v.device?.uuid?.uuid??v.device?.uuid;
    need(hits.length===1&&uid&&uid===p.uniqueId&&p.id===c.id&&c.footprint?.uuid&&p.footprint?.uuid===c.footprint.uuid&&
      c.device?.uuid&&(replacement?replacement.old===identity(c)&&replacement.device===identity(p):
        same(c.device.uuid,p.device?.uuid??null)&&['supplierId','manufacturerPart'].every(k=>c[k]===p[k]))&&
      ['x','y','layer','rotation','mirror','primitiveLock'].every(k=>back&&k==='layer'||c[k]===p[k]),
      'COMPAT_POSE_OR_MODEL_CHANGED');
    const expected={...c.properties};
    if(binding){
      const [a,b,d]=[before.logical,after.logical,after.electrical].map(t=>t.components[uid]);
      const prior=before.electrical.components[binding.oldUid];
      const pins=t=>Object.entries(t.pinInfoMap).map(([n,row])=>[n,row.net]).sort();
      const corrected=structuredClone(a);
      for(const flag of binding.flags){
        need(corrected.pinInfoMap[flag.pin]?.net===''&&flag.net&&binding.pins.some(([n,v])=>n===flag.pin&&v===flag.net),
          'DETACHED_FLAG_CONFLICT');
        corrected.pinInfoMap[flag.pin].net=flag.net;
      }
      need(c.uniqueId===binding.oldUid&&prior.props.Device===binding.old&&prior.props.Name===binding.oldName&&
        same(corrected,b)&&same(pins(prior),binding.pins)&&same(pins(d),binding.pins)&&same(pins(b),binding.pins)&&
        [a,b,d].every(t=>t.props.Designator===ref&&t.props.Device===binding.device&&
          t.props.Footprint===binding.footprint&&t.props.Name===binding.name&&t.props['Supplier Part']===binding.supplier&&
          t.props['Manufacturer Part']===binding.manufacturer)&&p.name===binding.name&&p.supplierId===binding.supplier&&
        p.manufacturerPart===binding.manufacturer,'DETACHED_REIMPORT_CHANGED');
      expected['Channel ID']=binding.channel;
      for(const k of new Set([...Object.keys(expected),...Object.keys(p.properties)])){
        if(expected[k]===p.properties[k])continue;
        need(!/^(3D |Footprint$|Unique ID$|Channel ID$|Group ID$|Reuse Block$)/i.test(k)&&
          prior.props[k]===expected[k]&&d.props[k]===p.properties[k]&&(k!=='Value'||b.props[k]===d.props[k]),
          'DETACHED_PROPERTY_CHANGED');
        if(Object.hasOwn(p.properties,k))expected[k]=p.properties[k];else delete expected[k];
      }
    }else if(replacement){
      const parts=[before.logical,after.logical,after.electrical].map(t=>t?.components?.[uid]);
      const prior=before.electrical?.components?.[uid];
      need(replacement.ref===ref&&prior?.props.Device===replacement.old&&
        parts.every(t=>t?.props.Device===replacement.device&&t.props.Footprint===replacement.footprint&&
          t.props.Designator===ref&&(t.props.Value??null)===replacement.value&&
          (t.props['Supplier Part']??null)===replacement.supplier&&
          (t.props['Manufacturer Part']??null)===replacement.manufacturer)&&
        (p.supplierId??null)===replacement.supplier&&(p.manufacturerPart??null)===replacement.manufacturer&&
        same(parts[0],parts[1]),'COMPAT_DEVICE_BINDING_CHANGED');
      // Only library attributes proven on both sides of the reimport
      // may diverge. Identity, 3D transform and layout metadata stay fixed.
      for(const k of new Set([...Object.keys(expected),...Object.keys(p.properties)])){
        if(p.properties[k]===expected[k])continue;
        need(!/^(3D |Footprint$|Unique ID$|Channel ID$|Group ID$|Reuse Block$)/i.test(k)&&
          prior.props[k]===expected[k]&&parts.every(t=>t.props[k]===p.properties[k]),
          'COMPAT_DEVICE_PROPERTY_CHANGED');
        if(Object.hasOwn(p.properties,k))expected[k]=p.properties[k];else delete expected[k];
      }
    }
    if(link)expected['Channel ID']=link.channel;
    const removed=changes.find(x=>x.kind==='pcb-only-disabled-property'&&x.ref===ref);
    if(removed){
      need(removed.field==='Standardization Check'&&expected[removed.field]==='false','COMPAT_PROPERTY_CHANGED');
      delete expected[removed.field];
    }
    need(same(expected,p.properties),'COMPAT_PROPERTY_CHANGED');
    const pool=p.pins.slice();
    for(const old of c.pins){
      const i=pool.findIndex(pin=>same(back?{...old,layer:2}:old,pin));
      need(i>=0,'COMPAT_PIN_CHANGED');
      pool.splice(i,1);
    }
    const extra=changes.filter(x=>x.kind==='unassigned-land'&&x.ref===ref);
    need(extra.length===pool.length&&extra.every(x=>pool.filter(y=>y.number===x.pin&&y.net===''&&
      [1,2].includes(y.layer)).length===1),'COMPAT_NEW_LAND_MISMATCH');
    result.push({ref,before:c.designator,uniqueId:uid,kept:c.pins.length,added:pool.map(v=>v.number)});
  }
  const graph=conn=>new Map(conn.netlist.components.map(c=>[c.uniqueId,c]));
  const old=graph(connectivity),next=graph(after.connectivity);
  const added=changes.filter(c=>c.kind==='schematic-counterpart');
  const socketed=changes.filter(c=>c.kind==='socketed-part');
  need(socketed.length<=1,'SOCKET_SCOPE');
  need(old.size===connectivity.netlist.components.length&&next.size===after.connectivity.netlist.components.length&&
    next.size===old.size+added.length-socketed.length&&after.connectivity.comparison?.status==='matched','COMPAT_LOGICAL_DELTA');
  for(const [id,c]of old){
    const socket=socketed.find(v=>v.uniqueId===id);
    if(socket){
      const proof=after.connectivity.comparison.assemblyOnly?.filter(s=>s.uniqueId===id);
      const part=proof?.[0],holder=next.get(socket.socketUid);
      need(proof?.length===1&&!next.has(id)&&part.addIntoPcb===false&&part.allNoConnect&&
        c.designator===part.designator&&part.designator===socket.ref&&c.pins.every(p=>!p.net)&&
        part.device===socket.device&&part.footprint===socket.footprint&&part.supplier===socket.supplier&&
        same(part.pinNumbers,socket.pins.map(p=>p[0]).sort())&&holder?.designator===socket.socket&&
        socket.pins.every(([n,name,net])=>c.pins.some(t=>t.number===n&&t.name===name)&&
          holder.pins.some(t=>t.number===n&&t.net===net)),'SOCKET_REIMPORT_MISMATCH');
      continue;
    }
    const peer=next.get(id);
    const binding=changes.find(v=>v.kind==='rebound-passive'&&v.uniqueId===id);
    const expected=binding?structuredClone(c):c;
    for(const flag of binding?.flags??[]){
      const pin=expected.pins.find(t=>t.number===flag.pin);
      need(pin?.net===''&&flag.net,'DETACHED_PIN_CONFLICT');
      pin.net=flag.net;
    }
    need(peer&&same(expected,peer),'COMPAT_SCHEMATIC_CHANGED');
  }
  for(const a of added){
    const c=next.get(a.uniqueId);
    need(c&&c.designator===a.ref&&c.footprintUuid===a.footprint&&c.symbolUuid===a.symbol&&
      same(a.pins,Object.fromEntries(c.pins.map(p=>[p.number,p.net]))),'COMPAT_HEADER_CHANGED');
  }
  return {status:'matched',components:result,keptRules:true,keptRoutesBeforeTrial:true};
}

export function remapBenchmark(input,changes){
  const aliases=new Map(changes.filter(c=>c.kind==='align-designator').map(c=>[c.from,c.to]));
  const ref=v=>aliases.get(v)??v;
  const pin=v=>{const split=v.lastIndexOf('.');return split<0?v:ref(v.slice(0,split))+v.slice(split);};
  const preserve=changes.flatMap(c=>c.kind==='socketed-part'?[c.socket]:
    ['schematic-counterpart','unassigned-land'].includes(c.kind)?[c.ref]:[]);
  return {...input,locked:[...new Set([...input.locked.map(ref),...preserve])],primary:input.primary?.map(ref),
    loops:input.loops?.map(l=>l.map(pin)),groups:input.groups?.map(g=>g.map(ref)),
    distances:input.distances?.map(d=>({...d,from:pin(d.from),to:pin(d.to)}))};
}

// The only allowed local model difference has a witnessed parent, exact old
// pads and the explicitly requested, unassigned pads. NC holes may be renamed
// during import, so bind each by measured position and diameter as well.
export function verifyReimport(record,fresh,plan){
  need(record.sourceHash===plan.sourceHash&&fresh.sourceHash===plan.sha256&&record.boardName===fresh.boardName&&
    fresh.boardName===plan.boardName,'COMPAT_REIMPORT_BINDING');
  const pair=fresh.pair;
  need(pair.matched>0&&!pair.onlyPcb.length&&!pair.onlySchematic.length&&!pair.different.length&&!pair.missing.length&&
    !pair.extra.length&&!pair.refs.length&&!pair.overrides.length,'COMPAT_REIMPORT_UNRESOLVED');
  for(const m of pair.models){
    need(m.field==='Footprint'&&plan.changes.some(c=>(c.kind==='unassigned-land'||c.kind==='local-footprint'&&c.local===m.pcb)&&c.ref===m.ref&&
      c.uniqueId===m.uid&&c.source===m.schematic)&&fresh.footprintOverrides.some(f=>f.ref===m.ref&&
      f.libraryPresent&&f.library===m.schematic&&f.actual===m.pcb&&!f.missingNumbers.length&&!f.newNumbers.length),
      'COMPAT_UNPROVEN_MODEL');
  }
  if(plan.changes.some(c=>c.kind==='contact-inset')){
    need(record.status==='flex_review'&&fresh.sealed?.outputSha256&&fresh.holes.length===0&&
      same(record.evidence.flex,fresh.flex),'FLEX_FILM_CHANGED');
    return;
  }
  const shifts=plan.changes.filter(c=>c.kind==='mounting-hole-hypothesis');
  const close=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x-y)<.0001;
  need(record.holes.length===fresh.holes.length&&shifts.every(c=>record.holes.some(h=>h.ref===c.ref&&
    close(h.xMil,c.beforeMil[0])&&close(h.yMil,c.beforeMil[1])&&close(h.diameterMM,c.diameterMM))),
    'COMPAT_HOLE_CHANGED');
  const available=fresh.holes.slice();
  for(const h of record.holes){
    const change=shifts.find(c=>c.ref===h.ref);
    const [x,y]=change?.afterMil??[h.xMil,h.yMil];
    const hits=available.filter(t=>t.plated===h.plated&&t.crossesOutline===h.crossesOutline&&
      close(t.diameterMM,h.diameterMM)&&close(t.xMil,x)&&close(t.yMil,y)&&
      (change?t.gapMM>=change.requiredMM-1e-6:close(t.gapMM,h.gapMM)));
    need(hits.length===1,'COMPAT_HOLE_CHANGED');
    available.splice(available.indexOf(hits[0]),1);
  }
}

async function testProposal(q,a,sourceHash){
  const dir=q.outputDirectory;
  const {captureDirectory,edits}=q;
  const profile=await readJson(q.benchmarkRequest);
  need(profile.captureDirectory&&!profile.source&&!profile.eagleBoard&&!profile.groundPlane&&!profile.compareAgent&&
    Array.isArray(profile.locked),'COMPAT_TRACE_PROFILE_REQUIRED');
  const plan=await compatibilityBoard({action:'prepare',source:q.source,boardName:q.boardName,captureDirectory,edits,
    outputDirectory:path.join(dir,'proposed')});
  need(plan.sourceHash===sourceHash&&await hash(plan.copy)===plan.sha256,'COMPAT_PROPOSAL_CHANGED');
  const folder=path.join(dir,'reimport');
  const request={action:'capture',source:plan.copy,hostProject:q.hostProject,boardName:plan.boardName,outputDirectory:folder};
  let fresh;
  if(edits.flexContacts){
    await mkdir(folder,{mode:0o700});
    await store(folder,'intent',{sourceHash:plan.sha256,action:'capture',refresh:true,boardName:plan.boardName});
    fresh=await capture(request,a,plan.sha256,true);
    await store(folder,'result',fresh);
  }else fresh=await compatibilityBoard(request,a);
  const evidence=async root=>({doc:await readJson(path.join(root,'pcb-document.json')),
    routing:await readJson(path.join(root,'routing.json')),connectivity:await readJson(path.join(root,'connectivity.json')),
    ...((edits.useSchematicDevices||edits.socketed||edits.reconcilePassives)&&(root===captureDirectory||root===folder)?{
      logical:await readJson(path.join(root,'schematic-net.json')),electrical:await readJson(path.join(root,'pcb-net.json'))}:{})});
  const before=await evidence(captureDirectory),after=await evidence(folder);
  if(edits.unwrapWireSegments){
    // Syntax-only recovery must not bless a relabelled net or silently
    // propagate a conflicting source into copper.
    const raw=await readJson(path.join(folder,'schematic-net.json'));
    const pcb=await readJson(path.join(folder,'pcb-net.json'));
    const assigned=t=>Object.values(t.components).reduce((n,c)=>n+
      Object.values(c.pinInfoMap).filter(p=>p.net).length,0);
    need(same(before.routing.ruleConfiguration,after.routing.ruleConfiguration)&&
      same(before.routing.objects,after.routing.objects)&&await hash(plan.copy)===plan.sha256&&
      await hash(q.source)===sourceHash,'COMPAT_WIRE_BOARD_CHANGED');
    return {...base,status:'incomplete',nativeMutationRequested:true,inspectionOnly:true,copyOnly:true,
      sourceHash,outputDirectory:dir,proposal:plan.copy,changes:plan.changes,comparison:fresh.bindings.comparison,
      assignedPins:{schematic:assigned(raw),pcb:assigned(pcb)},pair:fresh.pair,proposals:fresh.proposals,
      strictErrors:fresh.errors,geometryIssues:['REVIEW_RESTORED_WIRE_ASSIGNMENTS']};
  }
  const delta=verifyProposalDelta(before,after,plan.changes);
  await store(dir,'delta',delta);
  verifyReimport(await readJson(path.join(captureDirectory,'result.json')),fresh,plan);
  if(edits.flexContacts){
    const issues=['FLEX_CONNECTOR_REVIEW_REQUIRED'];
    const {opens,shorts,unresolved}=fresh.connectivity;
    need(fresh.status==='captured'&&fresh.bindings.comparison==='matched'&&fresh.sealed&&
      await hash(fresh.sealed.path)===fresh.sealed.outputSha256&&await hash(q.source)===sourceHash&&
      await hash(plan.copy)===plan.sha256,'FLEX_FINAL_BINDING');
    const pass=!opens.length&&!shorts.length&&!unresolved.length&&!fresh.errors.length;
    return {...base,status:'incomplete',inspectionOnly:true,copyOnly:true,nativeMutationRequested:true,
      sourceHash,outputDirectory:dir,proposal:plan.copy,changes:plan.changes,delta,modelDifferences:fresh.pair.models,
      comparison:fresh.bindings.comparison,strictErrors:fresh.errors,geometryIssues:issues,
      flex:fresh.flex,work:fresh.sealed.path,diskHash:fresh.sealed.outputSha256,
      preservedRouting:pass?'inspected':'incomplete',opens,shorts,unresolved};
  }
  const replaceable=edits.reconcilePassives||edits.backPassives;
  if(replaceable){
    const drc=await readJson(path.join(folder,'drc.json'));
    need(drc.errors.every(e=>/clearance|spacing|unrouted/i.test(e.name)||
      (e.name==='Connection Error'||e.name==='Physical Error'&&e.list.every(t=>['Track','Via Diameter'].includes(t.name)))),
      'COMPAT_NON_ROUTING_FAULT');
    need(!edits.backPassives?.some(ref=>profile.locked.includes(ref)),'BACK_PASSIVE_LOCKED');
  }else need(fresh.errors.every(e=>/clearance|spacing|unrouted/i.test(e.name)),'COMPAT_NON_ROUTING_FAULT');
  const bench=remapBenchmark(profile,plan.changes);
  if(bench.ruleSource)bench.ruleSource={source:plan.copy,boardName:plan.boardName};
  await store(dir,'benchmark',{...bench,congestion:'always',captureDirectory:folder,outputDirectory:path.join(dir,'comparison')});
  const retry=await rerouteBoard({action:'inspect-local',benchmarkRequest:path.join(dir,'benchmark.json'),
    hostProject:q.hostProject,boardName:plan.boardName,outputDirectory:path.join(dir,'trial'),source:plan.copy},a,hash);
  const reopened=await evidence(path.join(retry.finalDirectory??path.join(dir,'trial'),'capture'));
  need(same(after.routing.ruleConfiguration,reopened.routing.ruleConfiguration)&&
    same(after.connectivity.comparison?.assemblyOnly??[],reopened.connectivity.comparison?.assemblyOnly??[])&&
    same(after.connectivity.netlist.components,reopened.connectivity.netlist.components)&&
    await hash(q.source)===sourceHash&&await hash(plan.copy)===plan.sha256,'COMPAT_FINAL_BINDING');
  const flags=retry.geometryIssues.slice();
  if(fresh.pinProjection?.length&&!flags.includes('FIXED_THROUGH_BODY_REVIEW'))flags.push('THROUGH_BODY_PROJECTION_REVIEW');
  if(edits.boreTrial)flags.push('MECHANICAL_APPROVAL_REQUIRED');
  if(edits.useSchematicDevices||edits.reconcilePassives)flags.push('BOM_REVIEW_REQUIRED');
  if(edits.backPassives)flags.push('BACK_ASSEMBLY_REVIEW_REQUIRED');
  if(edits.socketed)flags.push('SOCKET_ASSEMBLY_REVIEW_REQUIRED');
  return {...base,status:retry.status==='inspected'&&!flags.length?'trial_verified':'incomplete',sourceHash,
    inspectionOnly:true,nativeMutationRequested:true,copyOnly:true,outputDirectory:dir,proposal:plan.copy,
    changes:plan.changes,delta,pinProjection:fresh.pinProjection,modelDifferences:fresh.pair.models,
    routingStatus:retry.status,assemblyParts:plan.assemblyParts,
    preliminaryDrc:fresh.errors,strictErrors:retry.strictErrors,
    comparison:retry.comparison,geometryIssues:flags,metrics:retry.metrics,loops:retry.loops,
    opens:retry.copper.opens,shorts:retry.copper.shorts,unresolved:retry.copper.unresolved,diskHash:retry.diskHash};
}
