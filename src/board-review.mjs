import path from 'node:path';
import {functionalGroups} from './functional-groups.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {need,read,same,checkFiles,shaFile} from './confirmation-record.mjs';
import {assessBoard,referenceReview} from './design-quality.mjs';

const mm=v=>+(v*.0254).toFixed(6);
const xy=(x,y)=>[mm(x),mm(y)];
const byRef=(a,b)=>a.ref.localeCompare(b.ref,'en',{numeric:true});
const plain=o=>JSON.parse(JSON.stringify(o));

// A portable view of measured facts. The transfer code never accepts
// such a view as input or trusts a caller to certify an accepted board.
export function boardReview(plan,v,doc,routing,source,layers){
  need(doc?.status==='ok'&&!doc.truncated&&routing?.layers===2&&v.plan===plan.digest&&
    v.status==='verified'&&v.manufacturingReady===false&&v.pins===plan.pinCount&&
    layers.source===v.sha256&&same(layers.hashes,v.films.hashes)&&same(layers.nc,v.films.nc)&&
    Object.keys(layers.differenceMM2).length>=7&&Object.values(layers.differenceMM2).every(n=>n===0),'REVIEW_BINDING');
  const level=assessBoard(plan,v,doc,routing);
  const parts=doc.components.map(c=>{
    const model=plan.parts.find(p=>p.ref===c.designator);
    const pose=v.poses.find(p=>p.ref===c.designator);
    need(model&&pose&&model.pins===c.pins.length&&model.supplierId===c.supplierId&&
      model.manufacturerPart===c.manufacturerPart&&model.package===c.footprint.name,'REVIEW_PART');
    const bbox=c.primitiveBounds;
    return {ref:model.ref,id:c.uniqueId,kind:model.kind,role:model.role,part:c.manufacturerPart,supplier:c.supplierId,
      footprint:c.footprint.name,footprintId:c.footprint.uuid,locked:!!c.primitiveLock,layer:c.layer,
      angle:pose.angle,at:xy(c.x,c.y),bounds:[...xy(bbox.minX,bbox.minY),...xy(bbox.maxX,bbox.maxY)],
      pins:c.pins.map(p=>({id:p.id,number:p.number,net:p.net,at:xy(p.x,p.y),angle:p.rotation,layer:p.layer,
        name:model.functions?.[Number(p.number)-1]??p.name})).sort((a,b)=>+a.number- +b.number)};
  }).sort(byRef);
  const netlist=parts.flatMap(c=>c.pins.map(p=>[c.ref+'.'+p.number,p.net]));
  need(parts.length===plan.parts.length&&new Set(parts.map(p=>p.id)).size===parts.length&&
     new Set(netlist.map(([pin])=>pin)).size===plan.pinCount&&
     netlist.every(([pin,net])=>plan.nodes[net]?.includes(pin)),'REVIEW_PINS');
  const headers=new Set(plan.constraints.ports.map(p=>p.key));
  const connectors=parts.filter(p=>headers.has(p.ref)).map(({ref,id,at,angle,layer})=>({ref,id,at,angle,layer}));
  need(connectors.length===headers.size,'REVIEW_PORTS');
  const objects=routing.objects;
  const outlines=objects.filter(c=>c.kind==='Polyline'&&c.layer===11).map(({polygon,lineWidth})=>[polygon,lineWidth]);
  const lines=objects.filter(c=>c.kind==='Line').map(o=>({id:o.primitiveId,net:o.net,layer:o.layer,
    from:xy(o.startX,o.startY),to:xy(o.endX,o.endY),width:mm(o.lineWidth)}));
  const vias=objects.filter(c=>c.kind==='Via').map(o=>({id:o.primitiveId,net:o.net,at:xy(o.x,o.y),
    diameter:mm(o.diameter),drill:mm(o.holeDiameter)}));
  need(outlines.length&&lines.length===v.lines&&vias.length===v.vias&&v.vias===layers.nc.viaSubset,'REVIEW_COPPER');
  const identity={outline:boardDigest(outlines),rules:boardDigest(routing.ruleConfiguration),netlist:boardDigest(netlist),
    ports:boardDigest(connectors),materials:boardDigest(parts.map(p=>[p.ref,p.id,p.supplier,p.part,p.footprintId])),
    traces:boardDigest({lines,vias})};
  const binding={design:plan.digest,source:source.sha256,board:v.sha256,verification:v.seal,films:layers.hashes};
  const body=plain({schema:'diy.board-review/v1',units:'mm',origin:'top-left',positiveY:'up',binding,identity,
    size:plan.spec.board,parts,groups:functionalGroups(plan),connectors,lines,vias,paths:v.paths,loops:v.functional,projection:v.reference.actual,
    returns:level.returns,review:referenceReview(v,level),drills:layers.nc,differenceMM2:layers.differenceMM2,
    checks:{strictErrors:v.strictErrors,opens:v.opens,shorts:v.shorts,remaining:v.remaining,unresolved:v.unresolved},
    pending:v.issues.map(t=>t.code),manufacturingReady:false});
  return {...body,digest:boardDigest(body)};
}

export async function reviewAccepted(root,verified){
  const {plan,before,source}=verified;
  const files=await Promise.all(['reopened/pcb-document','reopened/routing','manufacturing-layers']
    .map(k=>read(path.join(root,k+'.json'))));
  const review=boardReview(plan,before,...files.slice(0,2),source,files[2]);
  await checkFiles(before.proof);
  need(await shaFile(before.board)===before.sha256&&same(before,await read(path.join(root,'verification.json'))),
    'FEEDBACK_SOURCE_CHANGED');
  return review;
}
