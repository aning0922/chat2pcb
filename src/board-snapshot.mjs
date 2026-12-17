import {digest} from './facts.mjs';
import {nativeModelRecords} from './file-model-evidence.mjs';
import {extractNativeRules} from './native-rule-evidence.mjs';
import {describeCircuit} from './board-roles.mjs';
import {parseBoardPath} from './board-geometry.mjs';

const sorted=(list,key)=>list.slice().sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
export function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  if(typeof value==='number'&&!Number.isFinite(value))throw Error('NON_FINITE_BOARD_NUMBER');
  return value;
}
export const boardDigest=value=>digest(JSON.stringify(canonical(value)));
function requireFact(condition,code,object='') {
  if(!condition)throw Object.assign(Error(code+(object?' · '+object:'')),{code,status:'unknown'});
}
function index(list,key,label){
  const values=new Map();
  for(const item of list){
    const k=key(item);
    requireFact(k&&!values.has(k),'BOARD_ID_MISSING_OR_DUPLICATED',label+'/'+k);
    values.set(k,item);
  }
  return values;
}
const near=(x,y,tolerance=0.00011)=>[x,y].every(Number.isFinite)&&Math.abs(x-y)<tolerance;
const angle=x=>((x%360)+360)%360;
const mil=value=>Number.isFinite(value)?Number((value/0.0254).toFixed(6)):null;

// Preserve both live matrix and archived selectors. Only the uniform default
// has a lossless conversion to this restricted two-layer trial.
export function projectRules(rule,{allowMil=false}={}) {
  const config=rule?.config;
  const find=group=>{
    const defaults=Object.values(group??{}).filter(v=>v?.isSetDefault);
    return defaults.length===1 && (defaults[0].unit==='mm'||allowMil&&defaults[0].unit==='mil')?defaults[0]:null;
  };
  const spacing=find(config?.Spacing?.['Safe Spacing']);
  const lineRule=find(config?.Physics?.Track),viaRule=find(config?.Physics?.['Via Size']);
  const track=lineRule?.form?.data;
  const via=viaRule?.form;
  const unit=(v,group)=>group.unit==='mm'?mil(v):Number.isFinite(v)?Number(v.toFixed(6)):null;
  if(!spacing||!track||!via||!Array.isArray(spacing.row)||!Array.isArray(spacing.column)||
    Object.keys(spacing.tables??{}).join()!=='1'||Object.keys(track).join()!=='1')return null;
  const table=spacing.tables['1'].content;
  const pair=(a,b)=>unit(table?.[spacing.row.indexOf(a)]?.[spacing.column.indexOf(b)]??
    table?.[spacing.row.indexOf(b)]?.[spacing.column.indexOf(a)],spacing);
  const copper=['SMD Pad','TH Pad','SMD Test Point','TH Test Point','Via','Fill Region/Teardrop'];
  const rules={source:'live',trackWidthMil:unit(track[1].defaultValue,lineRule),trackWidthMinMil:unit(track[1].minValue,lineRule),
    viaDiameterMil:unit(via.viaOuterdiameterDefault,viaRule),viaDrillMil:unit(via.viaInnerdiameterDefault,viaRule),
    clearanceTrackTrackMil:pair('Track','Track'),holeToTrackMil:pair('Track','Hole')};
  const others=copper.flatMap(x=>[pair('Track',x),pair('Via',x)]);
  const edges=['Track',...copper].map(x=>pair('Board Outline',x));
  if(![...Object.values(rules).slice(1),...others,...edges].every(n=>Number.isFinite(n)&&n>0)||
    rules.viaDrillMil>=rules.viaDiameterMil||rules.trackWidthMinMil>rules.trackWidthMil)return null;
  return {...rules,clearanceMil:Math.max(...others),copperToEdgeMil:Math.max(...edges)};
}

export function rectangle(path){
  if(path?.[0]!=='R'||parseBoardPath(path).state!=='accepted'||path[6]!==0)return null;
  const [,x,top,w,h]=path;
  return {source:'polygon',bbox:{minX:x,minY:top-h,maxX:x+w,maxY:top},
    points:[[x,top-h],[x+w,top-h],[x+w,top],[x,top]]};
}

// Transform from the stored footprint origin. For a component already on
// the bottom, use its measured pad positions directly (no guessed flip).
export function relocatedPad(pad,pose,next){
  requireFact(next.layer===pose.layer,'SIDE_CHANGE_REQUIRES_NEW_GEOMETRY');
  const degrees=next.rotation-pose.rotation;
  const a=degrees*Math.PI/180,dx=pad.x-pose.x,dy=pad.y-pose.y;
  return {x:next.x+dx*Math.cos(a)-dy*Math.sin(a),y:next.y+dx*Math.sin(a)+dy*Math.cos(a),
    layer:pad.layer,rotation:angle(pad.rotation+degrees)};
}

// Some single-sided SMD models store an explicit zero-diameter circle.
// Preserve the raw record and require the placed pad to report no hole.
export function emptySmdDrill(b,p){
  return [1,2].includes(p.layer)&&b.layerId===1&&p.hole===null&&
    b.hole?.holeType==='ROUND'&&b.hole.width===0&&b.hole.height===0&&
    Math.abs(b.padOffsetX)<.01&&Math.abs(b.padOffsetY)<.01;
}

function componentsFrom({schematic,pcb,connectivity},docs,board,issues){
  const logical=connectivity.netlist;
  const sch=index(schematic.components,c=>c.uniqueId,'schematic');
  const symbols=index(logical.components,c=>c.uniqueId,'netlist');
  const footprints=index(pcb.components,c=>c.uniqueId,'pcb');
  index(pcb.components,c=>c.designator,'designator');
  const instances=index(board.rows.filter(x=>x.type==='COMPONENT'),r=>r.id,'instance');
  const nets=index(board.rows.filter(x=>x.type==='PAD_NET'),r=>r.id,'padNet');
  requireFact(footprints.size===symbols.size&&sch.size===symbols.size&&instances.size===symbols.size,'BOARD_COMPONENT_COUNT_MISMATCH');
  let pinCount=0;
  const components=sorted([...footprints.values()],c=>c.uniqueId).map(c=>{
    const key=c.uniqueId, symbol=sch.get(key), logicalPart=symbols.get(key), instance=instances.get(c.id)?.body;
    const model=docs.get(c.footprint?.uuid);
    requireFact(model?.docType==='FOOTPRINT'&&symbol&&instance&&logicalPart&&
      logicalPart.footprintUuid===c.footprint.uuid&&logicalPart.symbolUuid===symbol.symbol?.uuid&&
      logicalPart.designator===c.designator&&symbol.designator===c.designator&&
      instance.attrs?.['Unique ID']===key,'BOARD_INSTANCE_BINDING_MISMATCH',key);
    requireFact(near(instance.x,c.x)&&near(instance.y,c.y)&&near(angle(instance.angle),angle(c.rotation))&&
      instance.layerId===c.layer&&typeof c.primitiveLock==='boolean'&&instance.locked===c.primitiveLock,'BOARD_POSE_MISMATCH',key);
    const box=c.primitiveBounds;
    if(![1,2].includes(c.layer)||![box?.minX,box?.minY,box?.maxX,box?.maxY].every(Number.isFinite)||
      box.minX>=box.maxX||box.minY>=box.maxY)issues.push('COMPONENT_BOUNDS_OR_SIDE:'+key);
    const canvas=model.rows.find(r=>r.type==='CANVAS')?.body;
    if(![canvas?.originX,canvas?.originY].every(Number.isFinite))issues.push('FOOTPRINT_ORIGIN_UNKNOWN:'+key);
    const obstacles=model.rows.filter(r=>['VIA','REGION','POUR','POURED','HOLE','SLOT'].includes(r.type)||
      ['FILL','LINE','POLY','ARC'].includes(r.type)&&[1,2,12].includes(r.body.layerId));
    if(obstacles.length)issues.push('FOOTPRINT_OBSTACLES:'+key);
    const pads=index(model.rows.filter(r=>r.type==='PAD'),r=>c.id+r.id,'pad');
    const pins=index(symbol.pins,p=>p.number,'symbolPin');
    const assignments=index(logicalPart.pins,p=>p.number,'logicalPin');
    const drawn=index(c.pins,p=>p.number,'padNumber');
    requireFact(drawn.size===pads.size&&pins.size===drawn.size&&assignments.size===pins.size,'BOARD_PIN_COUNT_MISMATCH',key);
    const terminals=sorted(c.pins,p=>p.number).map(p=>{
      const ref=c.designator+'.'+p.number, pin=pins.get(p.number), net=assignments.get(p.number), raw=pads.get(p.id);
      const stored=nets.get(JSON.stringify(['PAD_NET',c.id,p.number,raw?.id]))?.body;
      requireFact(pin&&net&&raw&&raw.body.num===p.number&&stored&&pin.name===net.name,'BOARD_ENDPOINT_UNBOUND',ref);
      requireFact((stored.padNet??'')===(net.net??'')&&(p.net??'')===(net.net??'')&&!(pin.noConnected&&net.net),
        'BOARD_ENDPOINT_NET_MISMATCH',ref);
      const status=net.net?'connected':pin.noConnected===true?'nc':'unassigned';
      if(status==='unassigned')issues.push('UNASSIGNED_PIN:'+ref);
      const b=raw.body, shape=b.defaultPad;
      if(![p.x,p.y,p.rotation,b.centerX,b.centerY,b.padOffsetX,b.padOffsetY,b.padAngle].every(Number.isFinite)||
        !['OVAL','ELLIPSE','RECT'].includes(shape?.padType)||shape.padType!==p.padShape?.[0]||
        !near(shape.width,p.padShape[1],.051)||!near(shape.height,p.padShape[2],.051)||b.specialPad?.length||
        ![1,2,12].includes(p.layer))issues.push('PAD_SHAPE_UNVERIFIED:'+ref);
      if(c.layer===1&&canvas){
        const projected=relocatedPad({x:b.centerX,y:b.centerY,rotation:b.padAngle,layer:b.layerId},
          {x:canvas.originX,y:canvas.originY,rotation:0,layer:c.layer},c);
        if(!near(projected.x,p.x,.051)||!near(projected.y,p.y,.051)||projected.layer!==p.layer)
          issues.push('PAD_POSITION_UNVERIFIED:'+ref);
      }
      if((b.hole||p.hole)&&!emptySmdDrill(b,p)){
        if(b.hole?.holeType!=='ROUND'||!(b.hole.width>0)||b.hole.width!==b.hole.height||
          p.hole?.[0]!=='ROUND'||!(p.hole[1]>0)||!near(b.hole.width,p.hole[1],.051)||
          b.padOffsetX||b.padOffsetY||!b.plated||p.layer!==12)issues.push('DRILL_UNSUPPORTED:'+ref);
      } else if(p.layer===12)issues.push('DRILL_UNKNOWN:'+ref);
      pinCount++;
      return {number:p.number,name:pin.name,net:net.net??'',status,symbolPinId:pin.id,padId:p.id,
        layer:p.layer,x:p.x,y:p.y,rotation:p.rotation,shape:p.padShape,hole:p.hole,plated:p.metallization,
        model:{id:raw.id,pad:shape,hole:b.hole,center:[b.centerX,b.centerY],offset:[b.padOffsetX,b.padOffsetY],
          angle:b.padAngle,special:b.specialPad}};
    });
    // Opening a private copy assigns a temporary project UUID and the same
    // temporary library UUID to embedded models. Keep external UUIDs intact.
    const footprint=c.footprint.libraryUuid===pcb.projectUuid?
      {...c.footprint,libraryUuid:'embedded'}:c.footprint;
    return {key,ref:c.designator,instanceId:c.id,symbolId:symbol.id,symbolUuid:logicalPart.symbolUuid,
      footprint,part:logicalPart.manufacturerPart,value:c.properties?.Value??null,
      x:c.x,y:c.y,rotation:c.rotation,layer:c.layer,locked:c.primitiveLock,bbox:c.primitiveBounds,
      origin:[canvas?.originX,canvas?.originY],obstacles,terminals};
  });
  requireFact(pinCount===nets.size&&pinCount===logical.counts.pins,'BOARD_PAD_COUNT_MISMATCH');
  return components;
}

export function buildSnapshot(input){
  const {sourceSha256,board,schematic,pcb,connectivity,physical,inventory}=input;
  requireFact(/^[a-f0-9]{64}$/.test(sourceSha256)&&[schematic,pcb,connectivity,physical,inventory].every(x=>x?.status==='ok')&&
    !schematic.truncated&&!pcb.truncated&&pcb.projectUuid===schematic.projectUuid&&connectivity.projectUuid===pcb.projectUuid&&
    board.pcbDocumentUuid===pcb.documentUuid&&board.schematicPageUuids.length===1&&board.schematicPageUuids[0]===schematic.documentUuid,
    'BOARD_READ_INCOMPLETE');
  requireFact(connectivity.comparison?.status==='matched'&&!connectivity.netlist.issues?.length,'BOARD_NETLIST_MISMATCH');
  const data=physical.footprintViaData?.modelsBase64;
  requireFact(data,'BOARD_MODELS_MISSING');
  const docs=nativeModelRecords(data), native=docs.get(pcb.documentUuid);
  requireFact(native?.docType==='PCB','BOARD_ARCHIVE_UNBOUND');
  const issues=[];
  const components=componentsFrom(input,docs,native,issues);
  const copperKinds={Line:'lines',Arc:'arcs',Via:'vias',Pour:'pours',Poured:'poured',Region:'regions',Fill:'fills',Polyline:'polylines'};
  const copper={};
  const archivedKinds={Line:'LINE',Arc:'ARC',Via:'VIA',Polyline:'POLY',Pour:'POUR',Poured:'POURED',Region:'REGION',Fill:'FILL'};
  const ignored=new Set(['META','LAYER','LAYER_PHYS','PRIMITIVE','ATTR','PAD_NET','RULE','RULE_TEMPLATE','RULE_SELECTOR',
    'NET','COMPONENT','CANVAS','ACTIVE_LAYER','SILK_OPTS','D3_ATTRIBUTE','PREFERENCE','PANELIZE','ELE_PLACEHOLDER']);
  const storedGeometry=native.rows.filter(r=>!ignored.has(r.type));
  copper.archive=sorted(storedGeometry,r=>r.type+'/'+r.id);
  for(const r of storedGeometry)if(!Object.values(archivedKinds).includes(r.type))issues.push('EXTRA_ARCHIVED_GEOMETRY:'+r.type);
  for(const [kind,field] of Object.entries(copperKinds)){
    const rows=physical.objects.filter(x=>x.kind===kind);
    const expected=inventory.objects.filter(o=>o.kind===kind).map(o=>o.id).sort();
    const saved=storedGeometry.filter(r=>r.type===archivedKinds[kind]).map(r=>r.id).sort();
    if(boardDigest(expected)!==boardDigest(saved))issues.push('ARCHIVED_GEOMETRY_MISMATCH:'+kind);
    const measured=Number.isInteger(inventory.counts?.[kind])&&inventory.counts[kind]===rows.length&&
      boardDigest(expected)===boardDigest(rows.map(o=>o.primitiveId).sort());
    copper[field]=measured?sorted(rows,o=>o.primitiveId):null;
    if(!measured)issues.push('INVENTORY_UNVERIFIED:'+kind);
    else if(rows.length && kind!=='Polyline')issues.push('EXISTING_'+kind.toUpperCase());
  }
  for(const kind of ['Pad','Object','Image','Dimension','String'])
    if(inventory.standaloneCounts?.[kind]!==0)issues.push('EXTRA_OR_UNKNOWN_'+kind.toUpperCase());
  const physicalLayers=sorted(native.rows.filter(r=>r.type==='LAYER_PHYS'),r=>r.body.zIndex)
    .map(r=>({id:JSON.parse(r.id)[1],...r.body}));
  const stack=physicalLayers.filter(l=>l.id===1||l.id===2||l.id>=15&&l.id<=46).map(l=>l.id);
  if(physical.layers!==2||stack.join()!=='1,2')issues.push('UNSUPPORTED_STACK');
  const outlineRow=copper.polylines?.length===1&&copper.polylines[0].layer===11?copper.polylines[0]:null;
  const stored=native.rows.filter(r=>r.type==='POLY'&&r.body.layerId===11);
  const outline=outlineRow&&stored.length===1&&stored[0].id===outlineRow.primitiveId&&
    boardDigest(stored[0].body.path)===boardDigest(outlineRow.polygon)?rectangle(outlineRow.polygon):null;
  if(!outline)issues.push('OUTLINE_UNAVAILABLE_OR_UNSUPPORTED');
  const projectedRules=projectRules(physical.ruleConfiguration);
  if(!projectedRules)issues.push('RULES_UNAVAILABLE_OR_UNSUPPORTED');
  const nativeRules=extractNativeRules(data,pcb.documentUuid);
  if(nativeRules.rows.some(r=>r.type==='RULE_SELECTOR'&&Object.keys(r.body).length))issues.push('RULE_SELECTOR_REVIEW');
  const roles=describeCircuit(components);
  if(roles.pending.length)issues.push('ROLE_REVIEW_REQUIRED');
  const snapshot={schemaVersion:1,sourceSha256,board,units:'mil',positiveY:'up',
    components,physicalLayers,layerCount:physical.layers,outline,copper,rules:physical.ruleConfiguration,nativeRules,
    projectedRules,roles,nets:connectivity.netlist.netNames.slice().sort(),issues:[...new Set(issues)].sort(),
    locked:components.filter(c=>c.locked).map(c=>c.key),mechanicalClearance:'needs_enclosure_data',
    writable:false};
  return {...snapshot,fingerprint:boardDigest(snapshot)};
}
