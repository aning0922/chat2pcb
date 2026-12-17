import path from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {unzipSync} from 'fflate';
import {nativeModelRecords} from './file-model-evidence.mjs';
import {parseDelimited,parseCam,checkBom,csv,sha,mm} from './manufacturing-files.mjs';

const readJson=async p=>JSON.parse(await readFile(p,'utf8'));
const sameAngle=(a,b)=>Math.abs(((a-b)%360+540)%360-180)<1e-7;
const near=(a,b,e)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=e;
const one=(rows,test)=>{const found=rows.filter(test);return found.length===1?found[0]:null;};
const xml=x=>String(x).replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[k]));
function assemblyModels(document,bytes){
 const docs=nativeModelRecords(bytes.toString('base64')),board=docs.get(document.documentUuid),models=[],issues=[];
 const origin=board&&one(board.rows,r=>r.type==='CANVAS')?.body;
 if(!origin||origin.originX!==0||origin.originY!==0)throw Error('MANUFACTURE_ZERO_ORIGIN_REQUIRED');
 const byId=new Map(board.rows.filter(r=>r.type==='COMPONENT').map(r=>[r.id,r.body]));
 const assigned=new Map(board.rows.filter(r=>r.type==='PAD_NET').map(r=>[r.id,r.body.padNet]));
 for(const c of document.components){
  const b=byId.get(c.id),m=docs.get(c.footprint?.uuid),binding=one(board.rows,r=>r.type==='ATTR'&&r.body.parentId===c.id&&r.body.key==='Footprint');
  const o=m&&one(m.rows,r=>r.type==='CANVAS')?.body;
  if(!b||!m||m.docType!=='FOOTPRINT'||binding?.body.value!==m.uuid||!o||o.originX!==0||o.originY!==0||![1,2].includes(b.layerId)||b.layerId!==c.layer||b.attrs?.['Unique ID']!==c.uniqueId||!near(b.x,c.x,.00011)||!near(b.y,c.y,.00011)||!sameAngle(b.angle,c.rotation)){issues.push({code:'ASSEMBLY_INSTANCE_BINDING',ref:c.designator});continue;}
  const modelPads=m.rows.filter(r=>r.type==='PAD'),pins=new Map(c.pins.map(p=>[p.id,p])),angle=b.angle*Math.PI/180;
  // The emitted pin IDs and net assignments establish the transform, including mirrored bottom instances.
  const placements=[];
  for(const mirror of b.layerId===2?['x','y']:['none']){
   const pads=[];let matches=true;
   for(const row of modelPads){
    const v=row.body,id=c.id+row.id,p=pins.get(id),x=mirror==='x'?-v.centerX:v.centerX,y=mirror==='y'?-v.centerY:v.centerY;
    const px=b.x+x*Math.cos(angle)-y*Math.sin(angle),py=b.y+x*Math.sin(angle)+y*Math.cos(angle),net=assigned.get(JSON.stringify(['PAD_NET',c.id,v.num,row.id]));
    if(!p||String(p.number)!==String(v.num)||((net??'')!==(p.net??''))||(!assigned.has(JSON.stringify(['PAD_NET',c.id,v.num,row.id]))&&p.net)||!near(px,p.x,.051)||!near(py,p.y,.051)){matches=false;break;}
    pads.push({id,number:String(v.num),net:p.net??'',x:mm(px),y:mm(py),hole:Math.max(v.hole?.width??0,v.hole?.height??0)>0,plated:p.metallization===true,sourcePad:row.id,sourceLayer:v.layerId,side:p.layer});
   }
   if(matches&&pads.length===pins.size)placements.push({mirror,pads});
  }
  if(!placements.length){issues.push({code:'ASSEMBLY_PAD_TRANSFORM',ref:c.designator});continue;}
  if(placements.length>1&&!placements[0].pads.every((p,i)=>near(p.x,placements[1].pads[i].x,.000001)&&near(p.y,placements[1].pads[i].y,.000001))){issues.push({code:'ASSEMBLY_PAD_TRANSFORM_AMBIGUOUS',ref:c.designator});continue;}
  models.push({ref:c.designator,uniqueId:c.uniqueId,id:c.id,footprintUuid:m.uuid,footprint:c.footprint.name,manufacturerPart:c.manufacturerPart,supplierId:c.supplierId,layer:c.layer,x:mm(b.x),y:mm(b.y),angle:b.angle,mirror:placements.length===1?placements[0].mirror:'same pad positions',pads:placements[0].pads});
 }
 if(models.length!==document.components.length||byId.size!==document.components.length)issues.push({code:'ASSEMBLY_NATIVE_COUNT',modelCount:models.length,documentCount:document.components.length});
 return {models,issues};
}
const coord=x=>{if(!/^[+-]?\d+(?:\.\d+)?mm$/.test(x))return NaN;return Number(x.slice(0,-2));};
export function assemblyPlacements(table,doc,models){
 const lookup=new Map(models.map(c=>[c.ref,c])),parts=new Map(doc.components.map(c=>[c.designator,c])),seen=new Set(),rows=[],issues=[];
 for(const r of table.records){
  const ref=r.Designator,c=lookup.get(ref),p=parts.get(ref);
  if(!c||!p||seen.has(ref)){issues.push({code:'ASSEMBLY_CPL_REF',ref});continue;}seen.add(ref);
  const refMm=[coord(r['Ref X']),coord(r['Ref Y'])],midMm=[coord(r['Mid X']),coord(r['Mid Y'])],padMm=[coord(r['Pad X']),coord(r['Pad Y'])],rotation=String(r.Rotation??'').trim();
  const side=c.layer===1?'T':'B',b=p.primitiveBounds,candidates=c.pads.filter(v=>near(padMm[0],v.x,.000501)&&near(padMm[1],v.y,.000501));
  const pin1=c.pads.filter(v=>v.number==='1');
  if(r.Layer!==side||!rotation||!sameAngle(Number(rotation),c.angle)||!near(refMm[0],c.x,.000501)||!near(refMm[1],c.y,.000501)||r.Footprint!==c.footprint||r.Device!==(p.device?.uuid?.name??c.manufacturerPart)||Number(r.Pins)!==c.pads.length)issues.push({code:'ASSEMBLY_CPL_POSE',ref,native:[c.x,c.y,c.angle,side],exported:[...refMm,r.Rotation,r.Layer,r.Device,r.Footprint,r.Pins]});
  if(!b||!midMm.every(Number.isFinite)||midMm[0]<mm(b.minX)-.001||midMm[0]>mm(b.maxX)+.001||midMm[1]<mm(b.minY)-.001||midMm[1]>mm(b.maxY)+.001)issues.push({code:'ASSEMBLY_CPL_CENTER',ref,midMm});
  if(!candidates.length||(pin1.length===1&&candidates[0].id!==pin1[0].id))issues.push({code:'ASSEMBLY_CPL_PAD_REFERENCE',ref,padMm,expected:pin1.map(v=>[v.x,v.y])});
  if(!['Yes','No'].includes(r.SMD))issues.push({code:'ASSEMBLY_CPL_PROCESS',ref,value:r.SMD});
  rows.push({ref,side,refMm,midMm,padMm,rotationDegrees:Number(rotation),sourceRotationDegrees:c.angle,referencePadIds:candidates.map(p=>p.id),referencePadNumbers:candidates.map(p=>p.number),numericPin1:pin1.map(p=>p.id),smd:r.SMD==='Yes',throughHolePads:c.pads.filter(p=>p.hole).length});
 }
 for(const p of doc.components)if(!seen.has(p.designator))issues.push({code:'ASSEMBLY_CPL_MISSING',ref:p.designator});
 return {matched:!issues.length,issues,rows,total:rows.length};
}
function placementDrawing(models,side){
 const cc=models.filter(c=>c.layer===side),all=models.flatMap(c=>c.pads),xs=all.map(p=>p.x),ys=all.map(p=>p.y),lo=Math.min(...xs)-3,hi=Math.max(...xs)+3,bot=Math.min(...ys)-3,top=Math.max(...ys)+3;
 const xx=x=>side===1?x:lo+hi-x;
 const marks=cc.map(c=>`<g><title>${xml(c.ref)} ${xml(c.footprint)}</title>${c.pads.map(p=>`<circle cx="${xx(p.x)}" cy="${-p.y}" r=".14" fill="${p.number==='1'?'#c13532':'#84939a'}"/>`).join('')}<text x="${xx(c.x)}" y="${-c.y}" text-anchor="middle" font-size=".7" fill="#122635">${xml(c.ref)}</text></g>`).join('');
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${lo} ${-top} ${hi-lo} ${top-bot}"><title>${side===1?'Top':'Bottom mirrored component view'}</title><rect x="${lo}" y="${-top}" width="${hi-lo}" height="${top-bot}" fill="white"/>${marks}</svg>`;
}
export async function analyzeAssemblyDelivery(root,j){
 const doc=await readJson(path.join(root,'pcb-document.json')),routing=await readJson(path.join(root,'routing.json')),connectivity=await readJson(path.join(root,'connectivity.json'));
 const bytes=await readFile(path.join(root,'native-before.zip')),catalog=assemblyModels(doc,bytes),bom=parseDelimited(await readFile(path.join(root,'bom-native.csv'))),cpl=parseDelimited(await readFile(path.join(root,'placements-native.csv')));
 const bomCheck=checkBom(bom,doc),placementCheck=assemblyPlacements(cpl,doc,catalog.models),issues=[...catalog.issues,...bomCheck.issues,...placementCheck.issues],layers=[];
 const zip=unzipSync(await readFile(path.join(root,'fabrication.zip'))),required=['.GTL','.GBL','.GTO','.GBO','.GTS','.GBS','.GTP','.GBP','.GKO',...Array.from({length:routing.layers-2},(_,i)=>'.G'+(i+1))];let total=0;
 for(const [name,data]of Object.entries(zip)){
  if(!data.length||name.endsWith('/'))continue;
  total+=data.length;if(total>64*1024*1024||name.includes('\\')||path.isAbsolute(name)||name.split('/').includes('..'))throw Error('MANUFACTURE_ZIP_UNSAFE');
  const ext=path.extname(name).toUpperCase();if(!required.includes(ext)&&ext!=='.DRL')continue;
  const g=parseCam(Buffer.from(data).toString('utf8'));if(!g.done||g.units!=='mm'||!g.operations)issues.push({code:'ASSEMBLY_CAM_INVALID',name});
  layers.push({name,ext,bytes:data.length,sha256:sha(data),operations:g.operations,units:g.units});
 }
 for(const ext of required)if(layers.filter(l=>l.ext===ext).length!==1)issues.push({code:'ASSEMBLY_CAM_LAYER',ext});
 if(!layers.some(l=>l.ext==='.DRL'))issues.push({code:'ASSEMBLY_NO_DRILL'});
 await writeFile(path.join(root,'bom.csv'),csv([bom.header,...bom.rows]));await writeFile(path.join(root,'placements.csv'),csv([cpl.header,...cpl.rows]));
 for(const side of [1,2])await writeFile(path.join(root,`assembly-${side===1?'top':'bottom'}.svg`),placementDrawing(catalog.models,side));
 await writeFile(path.join(root,'assembly-models.json'),JSON.stringify(catalog.models)+'\n');
 const pages=connectivity.scope?.schematicPages??[],filesValid=issues.length===0;
 const report={filesValid,manufacturingReady:false,manufacturingStatus:filesValid?'awaiting_assembly_and_mechanical_review':'assembly_export_needs_correction',sourceSha256:j.sourceSha256,designUnchanged:j.designUnchanged,schematicPages:pages,pinAssignments:connectivity.comparison?.matchedPinAssignments,layerCount:routing.layers,top:catalog.models.filter(c=>c.layer===1).length,bottom:catalog.models.filter(c=>c.layer===2).length,bomCheck,placementCheck,layers,issues,coverage:'Raw native export, source-bound component and pad transforms, full BOM/CPL inventory and CAM file structure. Stencil, process, clearance and mechanical fit require assembly review.'};
 await writeFile(path.join(root,'制造检查报告.md'),`# 制造文件核对\n\n工程 SHA-256 为 ${j.sourceSha256}。\n\n${pages.length} 张原理图、${doc.components.length} 个位号、顶面 ${report.top} 件、底面 ${report.bottom} 件。BOM 及贴装坐标核对${filesValid?'通过':'存在差异，详见 checks.json'}。\n\n层文件和孔文件已按字节登记，钢网、阻焊、插装方向和机械配合由装配评审签收。\n`);
 return report;
}
