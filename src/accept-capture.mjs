// Fresh, isolated read only. No arbitrary file names from prior manifests.
import path from 'node:path';
import {writeFile,mkdir} from 'node:fs/promises';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {withFreshRead} from './resources.mjs';
import {scripts} from './native-scripts.mjs';
import {factsScript} from './native-facts.mjs';
import {manufactureScript} from './manufacturing.mjs';
import {readOwnedRouting,routingScript} from './p3.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {need,file,store,shaFile,read,same} from './confirmation-record.mjs';

export const snapshotFiles=['pcb-document.json','routing.json','connectivity.json','drc.json',
  'schematic-net.json','pcb-net.json','fabrication.zip','bom-native.csv'];
export const captureInput=z.object({captureDirectory:file,outputDirectory:file,action:z.literal('capture')}).strict();
export async function captureAcceptance(input,a){
  const {captureDirectory:base,outputDirectory:dir}=captureInput.parse(input);
  need(a?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const source=path.join(base,'trial.eprj2');
  const prior=await read(path.join(base,'summary.json'));
  const doc=await read(path.join(base,'pcb-document.json'));
  const digest=await shaFile(source);
  need(prior.sourceSha256===digest&&prior.status==='ok'&&prior.headless===true&&prior.sourceUnchanged===true&&
    prior.resourceCleanup?.status==='ok'&&prior.resourceCleanup.sessionNoLongerAlive&&doc.documentUuid&&
    doc.projectUuid&&doc.status==='ok'&&!doc.truncated,'ACCEPT_BASELINE_REQUIRED');
  return captureSaved(a,base,source,digest,doc,dir);
}

// Internal reuse for a newly saved and closed trial. No editor session from
// the write is reused. The caller must bind the original PCB and saved digest.
export async function captureSaved(a,base,source,digest,doc,dir){
  need(a?.headlessOnly&&source===path.join(base,'trial.eprj2')&&
    await shaFile(source)===digest&&doc.status==='ok'&&doc.documentUuid&&!doc.truncated,'ACCEPT_SAVED_REQUIRED');
  const doctor=await a.dispatch('jlc_eda_doctor',{});
  need(doctor.editorConnected,'EDITOR_REQUIRED');
  const sessions=async()=>(await a.call(['session','list'])).value;
  const before=await sessions();
  await mkdir(dir,{mode:0o700});
  await store(dir,'intent',{version:VERSION,action:'capture',captureDirectory:base,sourceSha256:digest,document:doc.documentUuid});
  const summary=await withFreshRead(a,source,async fresh=>{
    // The editor allocates a fresh project ID per inspection path. The
    // file digest and PCB document ID bind separate reads of this board.
    need(fresh.inspectionCopy&&fresh.freshDiskContext&&fresh.sourceSha256===digest&&
      fresh.project?.uuid&&fresh.path!==source,'FRESH_REOPEN_REQUIRED');
    const sid=fresh.sessionId;
    const isolated=async()=>{
      const rows=await sessions(),matches=rows.filter(r=>r.sessionId===sid);
      need(!before.some(r=>r.sessionId===sid)&&matches.length===1&&matches[0].headless===true&&
        matches[0].origin==='cli'&&matches[0].status==='alive'&&matches[0].path===fresh.path&&
        !rows.some(r=>!r.headless&&!before.some(p=>p.sessionId===r.sessionId)),'HIDDEN_COPY_REQUIRED');
    };
    await isolated();
    const boards=fresh.boards.filter(b=>b.pcbDocumentUuid===doc.documentUuid);
    need(boards.length===1&&boards[0].schematicPageUuids.length===1,'ACCEPT_SINGLE_PAGE_REQUIRED');
    const b=boards[0],t={sessionId:sid,expectedProjectUuid:fresh.project.uuid,
      schematicUuid:b.schematicUuid,schematicPageUuid:b.schematicPageUuids[0],
      schematicPageUuids:b.schematicPageUuids,pcbDocumentUuid:b.pcbDocumentUuid};
    for(const kind of ['schematic','pcb']){
      const documentUuid=kind==='pcb'?t.pcbDocumentUuid:t.schematicPageUuid;
      const target={...t,kind,documentUuid};
      need((await a.invoke(sid,scripts.focus(target))).status==='ok','ACCEPT_DOCUMENT_NOT_READY');
      const raw=await a.invokeLossless(sid,factsScript({...target,operation:kind==='pcb'?'pcb_netlist':'netlist'}),45000);
      need(raw.status==='ok','ACCEPT_NETLIST_UNAVAILABLE');
      const parsed=JSON.parse(raw.source);
      need(parsed.projectId===fresh.project.uuid,'ACCEPT_FOREIGN_NETLIST');
      await store(dir,kind+'-net',parsed);
    }
    const actual=await a.jlc_eda_read_document({...t,documentUuid:t.pcbDocumentUuid,kind:'pcb',
      includePins:true,includeGeometry:true,limit:200});
    const routing=await readOwnedRouting(a,t);
    need(actual.status==='ok'&&!actual.truncated&&actual.documentUuid===doc.documentUuid&&actual.projectUuid===fresh.project.uuid&&
      routing.status==='ok'&&routing.layers===2,'ACCEPT_LAYER_OR_SCOPE');
    await store(dir,'pcb-document',actual);
    await store(dir,'routing',routing);
    const drc=await a.invokeLossless(sid,routingScript({...t,operation:'check'}),60000);
    need(drc.status==='ok'&&drc.strict===true&&drc.userInterface===false&&Array.isArray(drc.errors)&&
      same(drc.beforeRules,drc.afterRules)&&same(drc.beforeRules,routing.ruleConfiguration),'ACCEPT_STRICT_RULES');
    await store(dir,'drc',drc);
    for(const [kind,name] of [['gerber','fabrication.zip'],['bom','bom-native.csv']]){
      const result=await a.invoke(sid,manufactureScript({...t,kind}),60000,18*1024**2);
      need(result.status==='ok'&&result.data,'ACCEPT_EXPORT_FAILED');
      const bytes=Buffer.from(result.data,'base64');
      need(bytes.length&&bytes.length===result.bytes,'ACCEPT_TRUNCATED_EXPORT');
      await writeFile(path.join(dir,name),bytes,{flag:'wx',mode:0o600});
    }
    const conn=await a.jlc_eda_read_connectivity(t);
    need(conn.status==='ok'&&conn.netlist?.projectUuid===fresh.project.uuid,'ACCEPT_CONNECTIVITY_UNAVAILABLE');
    await store(dir,'connectivity',conn);
    await isolated();
    return {status:'ok',headless:true,sessionId:sid,documentUuid:doc.documentUuid,boardName:b.name,layers:2,
      editor:doctor.installedVersion,components:actual.components.length,comparison:conn.comparison?.status,
      strictErrors:drc.errors.map(r=>({name:r.name,count:r.count})),sourceSha256:digest,sourceUnchanged:await shaFile(source)===digest,
      sha256:await shaFile(path.join(dir,'fabrication.zip'))};
  });
  await store(dir,'summary',summary);
  need(summary.status==='ok'&&summary.sourceUnchanged&&summary.resourceCleanup?.status==='ok'&&
    summary.resourceCleanup.sessionNoLongerAlive&&await shaFile(source)===digest,'ACCEPT_INCOMPLETE_READ');
  const files={};
  for(const name of ['intent.json','summary.json',...snapshotFiles])files[name]=await shaFile(path.join(dir,name));
  const receipt={version:VERSION,status:'captured',documentUuid:doc.documentUuid,sourceSha256:digest,files,
    manufacturingReady:false,outputDirectory:dir,nativeMutationRequested:false};
  const result={...receipt,seal:boardDigest(receipt)};
  await store(dir,'receipt',result);
  return result;
}
