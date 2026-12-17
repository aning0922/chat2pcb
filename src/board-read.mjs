import {association, pcbScript} from './pcb.mjs';
import {routingScript} from './p3.mjs';
import {withFreshRead} from './resources.mjs';
import {MAX_BOARD_COMPONENTS} from './facts.mjs';
import {buildSnapshot,boardDigest} from './board-snapshot.mjs';
import {toSolverBoard} from './board-solve.mjs';
import {mkdtemp,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function readBoardInputs(adapter, path, consume) {
  return withFreshRead(adapter,path,async opened=>{
    if (opened.status!=='ok') return opened;
    const {sessionId,boards,sourceSha256}=opened;
    if (boards?.length!==1 || boards[0].schematicPageUuids?.length!==1)
      return {status:'unsupported',code:'SINGLE_BOARD_AND_PAGE_REQUIRED'};
    const board=boards[0];
    const target={sessionId,expectedProjectUuid:opened.project.uuid};
    const p={...target,schematicPageUuid:board.schematicPageUuids[0],pcbDocumentUuid:board.pcbDocumentUuid};
    const native={...p,schematicUuid:board.schematicUuid};
    const check=association(opened,native);
    if (check.status!=='ok') return check;
    const read=(kind,documentUuid)=>adapter.jlc_eda_read_document({
      ...target,kind,documentUuid,includeGeometry:true,includePins:true,limit:MAX_BOARD_COMPONENTS});
    const schematic=await read('schematic',p.schematicPageUuid);
    if(schematic.status!=='ok')return schematic;
    const pcb=await read('pcb',p.pcbDocumentUuid);
    if(pcb.status!=='ok')return pcb;
    if(pcb.truncated||schematic.truncated)return {status:'unknown',code:'BOARD_COMPONENTS_TRUNCATED'};
    const inventory=await adapter.invokeLossless(sessionId,pcbScript({...native,operation:'inventory'}),30000);
    if(inventory.status!=='ok')return inventory;
    const physical=await adapter.invokeLossless(sessionId,routingScript({...native,operation:'read'}),30000);
    if(physical.status!=='ok')return physical;
    const connectivity=await adapter.jlc_eda_read_connectivity(p);
    if(connectivity.status!=='ok')return connectivity;
    return consume({sourceSha256,board,schematic,pcb,inventory,physical,connectivity});
  });
}

export async function readBoardSnapshot(adapter,source,hashFile){
  const result=await readBoardInputs(adapter,source,async input=>{
    const snapshot=buildSnapshot(input);
    if(await hashFile(source)!==input.sourceSha256)
      return {status:'unknown',code:'BOARD_SOURCE_CHANGED',writable:false};
    const {fingerprint,components,copper,roles,issues,locked,nets,outline,layerCount}=snapshot;
    const solverBoard=issues.length?null:toSolverBoard(snapshot);
    const dir=await mkdtemp(path.join(os.tmpdir(),'jlc-board-'));
    const snapshotPath=path.join(dir,'snapshot.json');
    await writeFile(snapshotPath,JSON.stringify(snapshot),{flag:'wx',mode:0o600});
    if(solverBoard)await writeFile(path.join(dir,'solver-board.json'),JSON.stringify(solverBoard),{flag:'wx',mode:0o600});
    const terminals=components.flatMap(c=>c.terminals);
    return {status:'ok',snapshotPath,sourceSha256:input.sourceSha256,inspectionProjectUuid:input.pcb.projectUuid,fingerprint,
      endpointHash:boardDigest(components.map(c=>[c.key,c.terminals])),rulesHash:boardDigest(snapshot.rules),
      copperHash:boardDigest(copper),semanticSha256:solverBoard?.semanticSha256??null,
      components:components.length,pads:terminals.length,nets:nets.length,nc:terminals.filter(p=>p.status==='nc').length,
      layers:layerCount,bounds: outline?.bbox??null,units:'mil',locked:components.filter(c=>locked.includes(c.key)).map(c=>c.ref).sort(),
      lines:copper.lines?.length??null,vias:copper.vias?.length??null,roles,issues,
      mechanicalClearance:snapshot.mechanicalClearance,trialInputReady:!!solverBoard,writable:false,
      nextAction:issues.length?'请核对所列缺口和既有铜线。此快照仅用于检查。':'已生成离线试算输入。插拔空间和外壳约束仍需核实。'};
  });
  if(result.cleanupRequired)return {...result,status:'unknown',code:'INSPECTION_CLOSE_UNCONFIRMED',trialInputReady:false};
  return result;
}
