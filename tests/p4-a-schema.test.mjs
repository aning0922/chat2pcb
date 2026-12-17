import test from 'node:test';
import assert from 'node:assert/strict';
import {zodToJsonSchema} from 'zod-to-json-schema';
import {p3Schemas} from '../src/p3.mjs';
import {rulesSchema} from '../src/rules.mjs';
import {criticalPrimitives,criticalRuns,verifyAddedCopper} from '../src/pcb-validation.mjs';
import {checkPlannedCopper,footprintSlots} from '../src/repair-geometry.mjs';
import {auditCopper,compareRefilledGroups} from '../src/copper.mjs';
import {surfaceParts,surfaceDistance} from '../src/copper-surface.mjs';
import {connectionPrimitives,fanoutContacts} from '../src/pcb-connections.mjs';
import {matchesFillRecord,sameFilledGeometry,sameStoredFills} from '../src/copper-plane.mjs';
import {proveFootprintVias} from '../src/footprint-vias.mjs';
import {zipSync,strToU8} from 'fflate';

test('ordinary via precision comes from the same board record and a compatible getter',()=>{
 const row={netName:'S',centerX:18.25,centerY:60,viaDiameter:21.8504,holeDiameter:11.811,viaType:'NORMAL',locked:true};
 const live={kind:'Via',primitiveId:'v',x:18.25,y:60,net:'S',diameter:21.8,holeDiameter:11.8,viaType:0,primitiveLock:true};
 const read=(source,object=live,uuid='board')=>{
  const entries=[[{type:'DOCHEAD',id:'doc'},{docType:'PCB',uuid:'board'}],[{type:'VIA',id:'v'},source]];
  const text=entries.map(([h,b])=>JSON.stringify(h)+'||'+JSON.stringify(b)+'|').join('\n');
  const modelsBase64=Buffer.from(zipSync({'board.epru':strToU8(text)})).toString('base64');
  return proveFootprintVias({status:'ok',objects:[object],footprintViaData:{modelsBase64,components:[]}},uuid);
 };
 assert.deepEqual(read(row).objects[0],{...live,diameter:row.viaDiameter,holeDiameter:row.holeDiameter});
 for(const different of [{...row,netName:'OTHER'},{...row,centerX:18.4},{...row,viaDiameter:22.15},{...row,holeDiameter:22}])assert.equal(read(different).status,'unknown');
 assert.equal(read(row,{...live,diameter:21.82}).status,'unknown');
 assert.equal(read(row,live,'other-board').status,'unknown');
});

test('a submitted trace may split exactly at a captured same-net land or footprint via',()=>{
 const points=[[0,0],[100,0]],critical={net:'GND',layer:1,width:8},[line]=criticalPrimitives(critical,points,'mil');
 const ownership={componentId:'part',sourceViaId:'v',uniqueId:'U1',source:'model',footprintUuid:'fp',modelViaFingerprint:'proof'};
 const via={kind:'Via',primitiveId:'partv',net:'GND',x:50,y:.035,componentOwnership:ownership};
 const pieces=[{...line,primitiveId:'first',endX:50},{...line,primitiveId:'last',startX:100,endX:50}];
 const check=(parts,previous=[via],pins=[])=>verifyAddedCopper({critical,points,pathPlan:{objects:[line]},before:{components:[{pins}]},beforeNative:{objects:previous},nativeResult:{status:'ok',log:[{...line,primitiveId:'submitted'}]}},parts,'mil');
 assert.deepEqual(check(pieces).criticalReadback.groups,[{provisional:['submitted'],actual:['first','last']}]);
 assert.equal(check(pieces,[{...via,y:.07163}]).status,'matched');
 for(const change of [{endX:49.9},{endX:50.1},{endY:.01},{lineWidth:7.9},{net:'OTHER'}])assert.equal(check([{...pieces[0],...change},pieces[1]]).status,'mismatch');
 for(const previous of [[],[{...via,net:'OTHER'}],[{...via,y:.1001}],[{...via,x:50.08,y:0}],[{...via,componentOwnership:null}]])assert.equal(check(pieces,previous).status,'mismatch');
 const pad={id:'original-pad',net:'GND',layer:1,x:50.013,y:0};
 assert.equal(check(pieces,[],[pad]).status,'matched');
 assert.equal(check(pieces,[],[{...pad,layer:12,metallization:true}]).status,'matched');
 for(const change of [{layer:2},{net:'S'},{x:50.15},{layer:12,metallization:false}])assert.equal(check(pieces,[],[{...pad,...change}]).status,'mismatch');
 assert.equal(check([...pieces,{...pieces[1],primitiveId:'extra'}]).status,'mismatch');
});

const target={sessionId:'session',expectedProjectUuid:'project',schematicPageUuid:'page',schematicUuid:'sch',pcbDocumentUuid:'pcb',workDirectory:'/task',requestId:'request'};
const rules={unit:'mm',copperClearance:0.2,boardClearance:0.3,track:{minimum:0.2,default:0.25,maximum:1},via:{diameter:0.6,hole:0.3},manufacturingReference:'documented process',clearanceOverrides:[{objects:['SMD Pad','Track'],minimum:0.2}]};

test('public rule and routing schemas avoid tuple items arrays rejected by the actual Codex host',()=>{
  function inspect(node){
    if(!node||typeof node!=='object')return;
    assert.equal(Array.isArray(node.items),false,'host cannot deserialize tuple items');
    for(const value of Object.values(node))inspect(value);
  }
  for(const name of ['jlc_eda_configure_pcb_rules','jlc_eda_route_pcb'])inspect(zodToJsonSchema(p3Schemas[name],{$refStrategy:'none'}));
  const r=zodToJsonSchema(p3Schemas.jlc_eda_route_pcb,{$refStrategy:'none'}).properties.critical.properties.waypoints.items;
  assert.deepEqual({min:r.minItems,max:r.maxItems,type:r.items.type},{min:2,max:2,type:'number'});
  const c=zodToJsonSchema(rulesSchema,{$refStrategy:'none'}).properties.clearanceOverrides.items.properties.objects;
  assert.deepEqual({min:c.minItems,max:c.maxItems,type:c.items.type},{min:2,max:2,type:'string'});
});

test('homogeneous pairs preserve existing wire format and reject wrong cardinality, values and rule ranges',()=>{
  assert.deepEqual(rulesSchema.parse(rules).clearanceOverrides,rules.clearanceOverrides);
  for(const objects of [[],['Track'],['Track','SMD Pad','Via'],['Track',3],['','Track']])assert.equal(rulesSchema.safeParse({...rules,clearanceOverrides:[{objects,minimum:0.2}]}).success,false);
  assert.equal(rulesSchema.safeParse({...rules,track:{minimum:1,default:0.2,maximum:0.3}}).success,false);
  const p={...target,phase:'critical',critical:{net:'N',from:{uniqueId:'a',pin:'1'},to:{uniqueId:'b',pin:'1'},waypoints:[[1,2]],layer:1,width:0.25}};
  assert.deepEqual(p3Schemas.jlc_eda_route_pcb.parse(p).critical.waypoints,[[1,2]]);
  for(const point of [[],[1],[1,2,3],[1,'2'],[1,Infinity]])assert.equal(p3Schemas.jlc_eda_route_pcb.safeParse({...p,critical:{...p.critical,waypoints:[point]}}).success,false);
});

test('stepped traces bind every copper width, outer layer, transition and returned ID',()=>{
 const critical={net:'GND',from:{uniqueId:'j',pin:'1'},to:{uniqueId:'u',pin:'9'},waypoints:[[1,0],[2,0]],segments:[{width:1,layer:2},{width:1.5,layer:2},{width:.5,layer:1}],via:{diameter:.9,holeDiameter:.4}};
 const parse=c=>p3Schemas.jlc_eda_route_pcb.safeParse({...target,phase:'critical',critical:c});
 assert(parse(critical).success);
 for(const c of [{...critical,via:undefined},{...critical,segments:critical.segments.slice(1)},{...critical,width:.4},{...critical,via:{diameter:.4,holeDiameter:.4}},{...critical,segments:critical.segments.map(x=>({...x,layer:1}))}])assert.equal(parse(c).success,false);
 const points=[[0,0],[40,0],[80,0],[120,0]],objects=criticalPrimitives(critical,points,'mm').map((x,i)=>({...x,primitiveId:'id'+i}));
 assert.deepEqual(objects.map(x=>x.kind),['Line','Line','Via','Line']);assert.deepEqual([objects[2].x,objects[2].y,objects[3].layer],[80,0,1]);
 const action={critical,points,nativeResult:{log:objects}};
 assert.equal(verifyAddedCopper(action,objects,'mm').status,'matched');
 for(const corrupt of [o=>o[1].lineWidth+=1,o=>o[2].holeDiameter+=1,o=>o[2].x+=1,o=>o[3].layer=2,o=>o.pop()]){
  const changed=structuredClone(objects);corrupt(changed);assert.equal(verifyAddedCopper(action,changed,'mm').status,'mismatch');
 }
});

test('native coalescing proves a full same-width run and keeps every other returned ID',()=>{
 const points=[[0,0],[15,0],[15,12],[15,16],[15,20],[8,27]],critical={net:'GND',segments:points.slice(1).map(()=>({layer:1,width:2}))};
 const raw=criticalPrimitives(critical,points,'mil'),runs=criticalRuns(raw),merged=runs.map(r=>r.object);
 assert.deepEqual(runs.map(r=>r.indices),[[0],[1,2,3],[4]]);
 for(const other of [{...raw[2],net:'X'},{...raw[2],layer:2},{...raw[2],lineWidth:1},{...raw[2],startY:13},{...raw[2],endX:15.01},{...raw[2],endY:11}])assert.equal(criticalRuns([raw[1],other]).length,2);
 const check=(sent,mutate=()=>{})=>{
  const log=sent.map((x,i)=>({...x,primitiveId:'native'+i})),action={critical,points,pathPlan:{objects:sent},beforeNative:{objects:[{primitiveId:'source'}]},nativeResult:{status:'ok',log}};
  const added=[log[0],{...merged[1],startY:20,endY:0,primitiveId:'merged'},log.at(-1)].map(x=>({...x}));
  if(sent===merged)added[1]={...log[1]};
  mutate(action,added);return verifyAddedCopper(action,added,'mil');
 };
 assert.deepEqual(check(raw).criticalReadback.groups[1],{provisional:['native1','native2','native3'],actual:['merged']});assert.equal(check(merged).criticalReadback.validatedCreates,3);
 const close=[{...raw[1],startX:15,endX:15,startY:0,endY:20},{...raw[2],startX:15,endX:15.006,startY:20,endY:38}];
 assert.equal(criticalRuns(close).length,2);assert.equal(criticalRuns(close,.005).length,1);
 assert.equal(criticalRuns([close[0],{...close[1],endX:15.03}],.005).length,2);
 for(const change of [(a,b)=>b[1].endY=1,(a,b)=>b[1].lineWidth=3,(a,b)=>b[1].net='OTHER',(a,b)=>b[1].primitiveId='native4',(a,b)=>b[1].primitiveId='source',(a,b)=>b[0].primitiveId='replacement',(a,b)=>b.push({...b[1],primitiveId:'extra'}),a=>a.nativeResult.log[2].primitiveId='source',a=>a.nativeResult.log[2].endX=12,a=>a.nativeResult.status='unknown'])assert.equal(check(raw,change).status,'mismatch');
});

test('a second power path can leave a shared pad, but cannot split a recorded same-net centre line',()=>{
 const kinds=['Track','SMD Pad','Via','Board Outline'];
 const spacing={unit:'mm',row:kinds,column:kinds,tables:{1:{status:1,content:kinds.map(()=>kinds.map(()=>.1))}}};
 const record={pcbLayoutBaseline:{plan:{board:{x:0,y:500,width:500,height:500,cornerRadius:10,mountingHoles:[{x:75,y:75,keepoutDiameter:30}]}}},
  pcbRuleBaseline:{config:{Spacing:{'Safe Spacing':{copperThickness1oz:spacing}},Physics:{Track:{copperThickness1oz:{form:{data:{1:{minValue:.1,maxValue:2.54}}}}}}}}};
 const line=(a,b,i)=>({kind:'Line',net:'GND',layer:1,lineWidth:8,startX:a[0],startY:a[1],endX:b[0],endY:b[1],primitiveId:i});
 const native={objects:[line([100,100],[200,200],'old')]},doc={components:[]};
 const check=(a,b)=>checkPlannedCopper([line(a,b,'new')],doc,native,record,{preserveExistingRoutes:true});
 assert.equal(check([100,100],[100,50]).status,'matched');
 for(const [a,b]of [[[100,100],[102,102]],[[180,180],[210,120]],[[100,200],[200,100]],[[200,200],[100,100]]])
  assert(check(a,b).issues.some(i=>i.code==='CRITICAL_EXISTING_TRACE_JUNCTION'));
 assert(check([60,75],[95,75]).issues.some(i=>i.code==='CRITICAL_MOUNTING_HOLE_KEEPOUT'));
 const wide={...line([190,190],[190,290],'wide'),lineWidth:32};
 const beside=offset=>({...line([190+offset,180],[190+offset,300],'adjacent'),lineWidth:32});
 const inspect=offset=>checkPlannedCopper([beside(offset)],doc,{...native,objects:[wide]},record,{preserveExistingRoutes:true,avoidParallelSnap:true});
 assert(inspect(8).issues.some(i=>i.code==='CRITICAL_EXISTING_TRACE_JUNCTION'));
 assert.equal(inspect(20).status,'matched');
 const config=record.pcbRuleBaseline.config;
 config.Spacing['Other Spacing']={otherClearance:{unit:'mm',form:{hole2Hole:.3}}};
 config.Physics['Via Size']={viaSize:{form:{viaInnerdiameterMin:.3,viaInnerdiameterMax:2,viaOuterdiameterMin:.5,viaOuterdiameterMax:3}}};
 const via={kind:'Via',net:'POWER',primitiveId:'old',x:200,y:200,diameter:20,holeDiameter:12,viaType:0,primitiveLock:true};
 const holes=dx=>checkPlannedCopper([{...via,primitiveId:'new',x:200+dx}],doc,{...native,objects:[via]},record,{preserveExistingRoutes:true});
 assert(holes(12.5).issues.some(i=>i.code==='REPAIR_VIA_HOLE_CLEARANCE'));assert.equal(holes(26).status,'matched');
 const parallel=line([102,100],[201,199],'parallel');
 assert(checkPlannedCopper([parallel],doc,native,record,{preserveExistingRoutes:true,avoidParallelSnap:true}).issues.some(i=>i.code==='CRITICAL_EXISTING_TRACE_JUNCTION'));
});

test('a batch binds source pads and requires actual copper on the named plane at each via',()=>{
 const terminal={uniqueId:'C',pin:'2'},fanout={net:'GND',from:terminal,layer:1,width:5,waypoints:[],at:[60,50],plane:'ground',via:{diameter:16,holeDiameter:8}};
 const parse=batch=>p3Schemas.jlc_eda_route_pcb.safeParse({...target,phase:'batch',unit:'mil',batch});
 assert(parse({fanouts:[fanout]}).success);
 assert(!parse({}).success);
 assert(!parse({fanouts:Array(33).fill(fanout)}).success);
 const outline=[0,0,'L',100,0,100,100,0,100,0,0];
 const border={kind:'Pour',primitiveId:'b',net:'GND',layer:15,pourName:'GROUND',complexPolygon:outline,pourFillMethod:'solid',preserveSilos:false};
 const filled={kind:'Poured',primitiveId:'b',pourPrimitiveId:'b',layer:15,pourFills:[{id:'f',fill:true,lineWidth:0,path:[[0,0,'L',10,0,10,10,0,10,0,0]]}]};
 const doc={components:[{uniqueId:'C',pins:[{number:'2',net:'GND',x:20,y:50,layer:1}]}]},batch={paths:[],fanouts:[fanout]},native={objects:[border,filled]};
 const objects=connectionPrimitives(batch,doc,'mil',native);
 assert.deepEqual(objects.map(o=>o.kind),['Line','Via']);
 assert.equal(fanoutContacts(batch,native,'mil')[0].matched,false);
 native.objects.push(objects[1]);
 assert.equal(fanoutContacts(batch,native,'mil')[0].ringSamplesInCopper,32);
 filled.pourFills[0].path.push(['CIRCLE',6,5,1]);
 assert.equal(fanoutContacts(batch,native,'mil')[0].matched,false);
 assert.throws(()=>connectionPrimitives(batch,doc,'mil',native),/FANOUT_IN_PLANE_VOID/);
 for(const change of [{from:{uniqueId:'C',pin:'1'}},{net:'POWER'},{plane:'unknown'},{at:[250,50]},{via:{diameter:8,holeDiameter:8}}]){
  assert.throws(()=>connectionPrimitives({paths:[],fanouts:[{...fanout,...change}]},doc,'mil',native));
 }
});

test('inner-plane islands and thermal spokes conduct only through their actual copper',()=>{
 const outline=[0,0,'L',20,0,20,10,0,10,0,0],hole=['CIRCLE',12,5,2],spoke=[10,5,'L',12,5];
 const border={kind:'Pour',primitiveId:'p',net:'GND',layer:15,pourFillMethod:'solid',preserveSilos:false};
 const area={id:'a',fill:true,lineWidth:0,path:[outline,hole]},thermal={id:'s',fill:false,lineWidth:.5,path:[spoke]};
 const filled={kind:'Poured',primitiveId:'p',pourPrimitiveId:'p',layer:15,pourFills:[area]};
 const doc={status:'ok',truncated:false,counts:{components:1},components:[{uniqueId:'J',pins:[30,120,170].map((x,i)=>({id:'v'+i,x,y:50,net:'GND',number:String(i),layer:12,metallization:true,padShape:['ELLIPSE',8,8]}))}]};
 const graph=()=>auditCopper(doc,{status:'ok',layers:4,objects:[border,filled]});
 assert.equal(graph().remainingConnections,1);filled.pourFills.push(thermal);assert.equal(graph().fullyConnected,true);
 const row={type:'POURED',id:'["POURED","p"]',body:{pourFill:filled.pourFills.map(f=>({strokeWidth:f.lineWidth,fill:f.fill,path:f.path,id:f.id}))}};
 assert(matchesFillRecord(row,filled));const renewed=structuredClone(filled);renewed.pourFills[0].id='new';assert(sameFilledGeometry(filled,renewed));
 renewed.pourFills[0].path[1][3]=3;assert(!sameFilledGeometry(filled,renewed));
 const disk=structuredClone(filled.pourFills);disk[0].path[0][0]+=5e-13;
 assert(sameStoredFills(filled.pourFills,disk));disk[0].path[0][0]+=.000001;assert(!sameStoredFills(filled.pourFills,disk));
 row.body.pourFill[0].strokeWidth=1;assert(!matchesFillRecord(row,filled));
});
test('polygon-pad copper uses board coordinates and the signed native arc sweep',()=>{
 const source=[0,5,'L',5,5,'ARC',-90,10,0,'L',10,-2,'ARC',-90,5,-7,'L',0,-7,0,5],parts=surfaceParts(source);
 assert.equal(parts.length,1);assert(surfaceDistance(parts[0],{x:5,y:0})<-4.9);assert(surfaceDistance(parts[0],{x:9.99,y:4.99})>1.9);
});
test('footprint cutouts rotate with their front-layer component and occupy both copper faces',()=>{
 const docs=new Map([['pcb',{rows:[{type:'COMPONENT',id:'c',body:{x:100,y:80,angle:180}}]}],['fp',{rows:[
  {type:'CANVAS',body:{originX:0,originY:0}},{type:'FILL',id:'hole',body:{layerId:12,fillStyle:'SOLID',netName:'',path:['CIRCLE',15,10,4]}}]}]]);
 const document={documentUuid:'pcb',components:[{id:'c',layer:1,footprint:{uuid:'fp'}}]},slot=footprintSlots(docs,document)[0];
 assert.equal(slot.id,'chole');assert.deepEqual(slot.layers,[1,2]);
 assert(surfaceDistance(slot.surfaces[0],{x:85,y:70}) < -3.9);assert(surfaceDistance(slot.surfaces[0],{x:115,y:90}) > 30);
});

test('inner tracks connect through plated lands, respect stack size and clear occupied inner zones',()=>{
 const point=(id,x,layer=12)=>({id,number:id,net:'S',x,y:50,rotation:0,padShape:['ELLIPSE',10,10],metallization:layer===12,layer});
 const doc={status:'ok',truncated:false,counts:{components:1},components:[{uniqueId:'J',pins:[point('a',30),point('b',130)]}]};
 const line={kind:'Line',primitiveId:'s',net:'S',layer:16,lineWidth:6,startX:30,startY:50,endX:130,endY:50};
 const native={status:'ok',layers:4,objects:[line]};
 assert.equal(auditCopper(doc,native).fullyConnected,true);
 assert.equal(auditCopper(doc,{...native,layers:2}).status,'unknown');
 doc.components[0].pins[0]=point('a',30,1);
 assert.equal(auditCopper(doc,native).fullyConnected,false);
 const via={kind:'Via',primitiveId:'v',net:'S',x:30,y:50,diameter:20,holeDiameter:12,viaType:0};
 assert.equal(auditCopper(doc,{...native,objects:[line,via]}).fullyConnected,true);
 const kinds=['Track','SMD Pad','TH Pad','Via','Copper/Plane Zone','Board Outline'];
 const spacing={unit:'mm',row:kinds,column:kinds,tables:{1:{status:1,content:kinds.map(()=>kinds.map(()=>.152))}}};
 const record={pcbLayoutBaseline:{plan:{board:{x:0,y:300,width:300,height:300}}},pcbRuleBaseline:{config:{Physics:{Track:{copperThickness1oz:{form:{data:{1:{minValue:.127,maxValue:2.54}}}}}},Spacing:{'Safe Spacing':{copperThickness1oz:spacing}}}}};
 const check=(n,proposed=line)=>checkPlannedCopper([proposed],doc,n,record,{preserveExistingRoutes:true});
 assert(check({objects:[],layers:2}).issues.some(i=>i.code==='REPAIR_COPPER_LAYER_UNAVAILABLE'));
 assert.equal(check({objects:[],layers:4}).status,'matched');
 assert.equal(check({objects:[{...via,x:80,net:'X'}],layers:4}).status,'mismatch');
 const boundary=[70,30,'L',90,30,90,70,70,70,70,30];
 const border={kind:'Pour',primitiveId:'p',layer:16,net:'VDD',lineWidth:6,complexPolygon:boundary,pourFillMethod:'solid',preserveSilos:false};
 const filled={kind:'Poured',primitiveId:'f',pourPrimitiveId:'p',layer:16,pourFills:[{id:'a',fill:true,lineWidth:0,path:[7,3,'L',9,3,9,7,7,7,7,3]}]};
 assert(check({objects:[border,filled],layers:4}).issues.some(i=>i.code==='REPAIR_INNER_PLANE_CLEARANCE'));
 assert.equal(check({objects:[border,filled],layers:4},{...line,layer:2}).status,'matched');
 border.pourName='VDD';
 const allow=name=>checkPlannedCopper([line],doc,{objects:[border,filled],layers:4},record,{preserveExistingRoutes:true,refillInnerPlanes:[name]});
 assert.equal(allow('VDD').status,'matched');assert.throws(()=>allow('absent'),/REFILL_TARGET/);
 const graph=groups=>({nets:[{net:'VDD',connectedGroups:groups.map(ids=>ids.map(id=>({id})))}],issues:[]});
 assert.equal(compareRefilledGroups(graph([['a','b']]),graph([['a'],['b']])).status,'mismatch');
 assert.equal(compareRefilledGroups(graph([['a'],['b']]),graph([['a','b']])).status,'matched');
});

test('rebuilding a disjoint plane after reopen tolerates coordinate rounding without changing arc geometry',()=>{
 const fill=path=>({layer:2,pourPrimitiveId:'saved',pourFills:[{id:'island',fill:true,lineWidth:0,path:[path]}]});
 const a=fill([10,10,'L',20,10,'ARC',45,25,15,'L',10,10]);
 const rounded=structuredClone(a);rounded.pourFills[0].id='reopened';const path=rounded.pourFills[0].path[0];
 path[4]+=.00000173;path[6]-=.00001654;
 assert(sameFilledGeometry(a,rounded));
 path[4]+=.001;assert(!sameFilledGeometry(a,rounded));path[4]=10;
 path[6]=44.99;assert(!sameFilledGeometry(a,rounded));
 path[6]=45;path[5]='L';assert(!sameFilledGeometry(a,rounded));
});

test('a branch ends on a unique through via that is physically connected to its stated anchor',()=>{
 const terminal=pin=>({uniqueId:'J',pin});
 const pins=[[0,0],[30,0],[10,20],[30,25]].map(([x,y],i)=>({id:'j'+i,number:String(i+1),x,y,layer:1,net:'S',padShape:['RECT',2,2]}));
 const doc={status:'ok',truncated:false,counts:{components:1},components:[{uniqueId:'J',pins}]};
 const native={status:'ok',layers:4,objects:[]};
 const trunk={net:'S',from:terminal('1'),to:terminal('2'),segments:[{layer:1,width:2},{layer:16,width:2},{layer:1,width:2}],waypoints:[[7,0],[23,0]],via:{diameter:8,holeDiameter:4}};
 const branch={net:'S',from:terminal('3'),to:{viaAt:[7,0],anchor:terminal('1')},width:2,layer:1,waypoints:[]};
 const run=(paths,objects=[])=>connectionPrimitives({paths,fanouts:[]},doc,'mil',{...native,objects});
 const all=run([trunk,branch]);assert.equal(all.filter(o=>o.kind==='Via').length,2);
 assert.equal(auditCopper(doc,{...native,objects:all}).nets[0].connectedGroups.find(g=>g.some(p=>p.id==='j0')).length,3);
 assert.equal(run([branch],all.slice(0,-1)).length,1);
 const reversed={...branch,from:branch.to,to:branch.from};
 const reversedObjects=run([reversed],all.slice(0,-1));assert.equal(reversedObjects.length,1);
 assert.equal(reversedObjects[0].startX,branch.to.viaAt[0]);
 assert.throws(()=>run([{...reversed,from:{...reversed.from,anchor:terminal('4')}}],all.slice(0,-1)),/VIA_ANCHOR_UNVERIFIED/);
 assert.throws(()=>run([branch,trunk]),/THROUGH_VIA_UNVERIFIED/);
 assert.throws(()=>run([trunk,{...branch,to:{...branch.to,anchor:terminal('4')}}]),/VIA_ANCHOR_UNVERIFIED/);
 assert.throws(()=>run([branch],all.filter(o=>o.kind==='Via')),/VIA_ANCHOR_UNVERIFIED/);
 assert.throws(()=>run([branch],[...all,all.find(o=>o.kind==='Via')]),/THROUGH_VIA_UNVERIFIED/);
});

test('fanout retargeting requires an owned recorded source, a fresh id, and a complete specification',async()=>{
 const {planFanoutMove}=await import('../src/fanout-move.mjs');
 const move={sourceRequestId:'source-a',from:{uniqueId:'C1',pin:'1'},net:'V',at:[3,2],oldAt:[2,2]};
 assert.throws(()=>planFanoutMove(move,{pcbActions:{}},{},{},'mm'),/SOURCE_UNVERIFIED/);
 const bare={...move,viaId:'via'};delete bare.from;
 const request={...target,requestId:'owned-via',phase:'move_fanout',move:bare};
 assert(p3Schemas.jlc_eda_route_pcb.safeParse(request).success);
 assert(!p3Schemas.jlc_eda_route_pcb.safeParse({...request,move:{...bare,from:move.from}}).success);
 const disconnected={continuation:{selectedStage:{native:{objects:[]}}},pcbActions:{'route/source-a':{state:'completed',result:{fullPreservation:{status:'matched'},added:[]}}}};
 assert.throws(()=>planFanoutMove(bare,disconnected,{},{objects:[]},'mm'),/TRACK_VIA_MOVE_ORIGIN_UNVERIFIED/);
 const original={state:'completed',result:{fullPreservation:{status:'matched'}},batch:{fanouts:[]}},record={continuation:{selectedStage:{native:{objects:[]}}},pcbActions:{'route/source-a':original}};
 assert.throws(()=>planFanoutMove(move,record,{},{},'mm'),/SINGLE_SEGMENT_REQUIRED/);
 original.batch.fanouts.push({net:'V',from:move.from,waypoints:[]});
 assert.throws(()=>planFanoutMove(move,record,{},{},'mm'),/ORIGINAL_UNIT_UNVERIFIED/);
 original.moveHistory=[{pad:move.from}];assert.throws(()=>planFanoutMove(move,record,{},{},'mm'),/ALREADY_MOVED/);
});

test('explicit native straightening proves both created strokes and the exact as-built chord',()=>{
 const critical={net:'CT',layer:1,width:9},points=[[0,0],[1400,0],[2300,-15]],raw=criticalPrimitives(critical,points,'mil');
 const log=raw.map((x,i)=>({...x,primitiveId:'created'+i}));
 const action={critical,points,pathPlan:{objects:raw},beforeNative:{objects:[]},nativeResult:{status:'ok',log}};
 const chord={...log[0],endX:2300,endY:-15,primitiveId:'persisted'};
 const joins=[{created:['created0','created1'],actual:'persisted'}];
 const run=(objects,selected)=>verifyAddedCopper(action,objects,'mil',undefined,selected);
 assert.equal(run([chord],[]).status,'mismatch');
 const result=run([chord],joins);assert.equal(result.status,'matched');assert(result.criticalReadback.observedJoins[0].offsetMil>9);
 for(const altered of [{...chord,net:'X'},{...chord,endY:-16},{...chord,layer:2},{...chord,lineWidth:8}])assert.equal(run([altered],joins).status,'mismatch');
 assert.equal(run([chord],[{created:['created1','created0'],actual:'persisted'}]).status,'mismatch');
 assert.equal(run([chord],[...joins,...joins]).status,'mismatch');
});

test('a separately recorded copper bridge must join every measured split group and retain the first outcome',async()=>{
 const {connectsSplitGroups,closedByVerifiedBridge}=await import('../src/route-state.mjs');
 const ids=['a','b','c'],pins=ids.map((id,i)=>({id,number:String(i),net:'V'})),doc={components:[{uniqueId:'P',pins}]};
 const graph={issues:[],nets:[{net:'V',connectedGroups:pins.map(p=>[p])}]},lost=[{net:'V',pads:ids}];
 const end=i=>({uniqueId:'P',pin:String(i)}),path=(a,b)=>({from:end(a),to:end(b),net:'V',layer:1});
 assert(connectsSplitGroups([path(0,1),path(1,2)],lost,graph,doc));
 assert(connectsSplitGroups([{...path(0,1),via:{diameter:.6,holeDiameter:.3},segments:[{layer:1},{layer:2}]},path(1,2)],lost,graph,doc));
 assert.equal(connectsSplitGroups([{...path(0,1),segments:[{layer:16}]},path(1,2)],lost,graph,doc),false);
 for(const paths of [[path(0,1)],[path(0,1),path(1,0)],[path(0,1),{...path(1,2),net:'W'}]])assert.equal(connectsSplitGroups(paths,lost,graph,doc),false);
 const source={state:'restored_separately',hash:'first',repairedBy:'bridge',lastReadback:{code:'PCB_ROUTE_PRIOR_COPPER_GROUP_SPLIT'}};
 const matched={status:'matched'},repair={state:'completed',repairOf:'original',result:{restoration:{status:'matched',priorRequestHash:'first',originalGroups:matched,repairStartGroups:matched,strictDrc:{status:'ok'}},fullPreservation:matched,addedComparison:matched}},record={pcbActions:{'route/bridge':repair}};
 assert(closedByVerifiedBridge(record,'route/original',source));repair.invalidation={};assert.equal(closedByVerifiedBridge(record,'route/original',source),false);
});

test('trace detours reject a near-straight native merge with an untouched neighbor',async()=>{
 const {findAdjacentMerge,planDetour}=await import('../src/trace-detour.mjs');
 const line=(id,a,b)=>({kind:'Line',primitiveId:id,net:'SCL',layer:1,lineWidth:8,startX:a[0],startY:a[1],endX:b[0],endY:b[1]});
 const neighbor=line('old',[0,0],[-10,-100]),small=line('selected',[0,0],[5.2,61.6]),bent=line('selected',[0,0],[12,61.6]);
 assert.equal(findAdjacentMerge([small],[neighbor]).code,'DETOUR_ADJACENT_NATIVE_MERGE');
 assert.equal(findAdjacentMerge([bent],[neighbor]),null);
 assert.equal(findAdjacentMerge([small],[{...neighbor,layer:2}]),null);
 assert.throws(()=>planDetour({sourceSha256:'x'},{continuation:{sourceSha256:'y'}},{},{}),/DETOUR_SOURCE_MISMATCH/);
 const args={...target,requestId:'recoverable-detour',phase:'detour',detour:{sourceSha256:'a'.repeat(64),via:{diameter:.508,holeDiameter:.3048},
  chains:[{net:'SCL',originals:['old'],points:[[0,0],[1,1],[1,2]],layers:[1,1]}]}};
 assert(p3Schemas.jlc_eda_route_pcb.safeParse(args).success);
 assert(!p3Schemas.jlc_eda_route_pcb.safeParse({...args,phase:'batch'}).success);
});


test('compacting a detour protects all traces from the accepted source',async()=>{
 const {planDetour}=await import('../src/trace-detour.mjs');
 const sourceSha256='a'.repeat(64);
 const makeLine=(id,x1,x2)=>({kind:'Line',primitiveId:id,net:'N',layer:1,lineWidth:8,startX:x1,startY:0,endX:x2,endY:0,primitiveLock:true});
 const a=makeLine('a',0,10),b=makeLine('b',10,20),native={layers:4,objects:[a,b]};
 const record={continuation:{sourceSha256,selectedStage:{native}},pcbActions:{}};
 const request={sourceSha256,via:{diameter:20,holeDiameter:12},chains:[{net:'N',originals:['a','b'],points:[[0,0],[20,0]],layers:[1]}]};
 assert.throws(()=>planDetour(request,record,{components:[]},native,'mil'),/ORIGINAL_IDENTITY_REQUIRED/);
 record.continuation.selectedStage.native={layers:4,objects:[a]};
 assert.throws(()=>planDetour(request,record,{components:[]},native,'mil'),/ORIGINAL_IDENTITY_REQUIRED/);
});

test('surface distance keeps the exact signed result for deep copper and separated holes',async()=>{
 const {surfaceParts,surfaceDistance}=await import('../src/copper-surface.mjs');
 const {signedDistance}=await import('../src/manufacturing-geometry.mjs');
 const square=(x,y,w)=>[x,y,'L',x+w,y,x+w,y+w,x,y+w,x,y];
 const parts=surfaceParts([square(0,0,100),square(5,5,10),square(75,75,12),square(77,77,4)]);
 assert.equal(parts.length,2);
 for(const part of parts)for(const x of [-3,0,7,15,42,76,80,110])for(const y of [0,10,30,75,80,90,102]){
  const p={x,y},exact=Math.max(signedDistance(part.outer,p),...part.holes.map(h=>-signedDistance(h,p)));
  assert.equal(surfaceDistance(part,p),exact);
 }
});

test('a detour plane split needs exact observation and a separately verified bridge',async()=>{
 const {unresolvedActions}=await import('../src/pcb-validation.mjs');
 const {verifiedSplitSource,closedByVerifiedBridge}=await import('../src/route-state.mjs');
 const match={status:'matched'},ok={status:'ok'},source={state:'unknown',hash:'source-hash',move:ok,add:ok,refill:ok,lastReadback:{code:'PCB_DETOUR_PRIOR_COPPER_GROUP_SPLIT',documentMatched:true,strictDrc:{verified:true},unaffected:match,fullPreservation:match,planeClearance:match,copperIssues:{before:[],after:[]},priorCopperGroups:{split:[{net:'VDD'}]}}};
 assert.equal(verifiedSplitSource(source),true);
 assert.equal(verifiedSplitSource({...source,lastReadback:{...source.lastReadback,documentMatched:false}}),false);
 source.state='restored_separately';source.repairedBy='bridge';
 const bridge={state:'completed',repairOf:'original',repairSourceKey:'detour/original',result:{restoration:{status:'matched',priorRequestHash:source.hash,originalGroups:match,repairStartGroups:match,strictDrc:ok},fullPreservation:match,addedComparison:match}};
 const record={pcbActions:{'detour/original':source,'route/bridge':bridge}};
 assert.equal(closedByVerifiedBridge(record,'detour/original',source),true);
 assert.deepEqual(unresolvedActions(record),[]);
 delete bridge.repairSourceKey;assert.equal(closedByVerifiedBridge(record,'detour/original',source),false);
});

test('inner split bridges require the named fill and two existing plated via endpoints',async()=>{
 const {permittedBridgeLayer}=await import('../src/route-state.mjs');
 const from={viaAt:[1,1],anchor:{uniqueId:'U1',pin:'1'}},to={viaAt:[2,3],anchor:{uniqueId:'U1',pin:'2'}};
 const p={from,to,segments:[{layer:15},{layer:15}]};
 assert(permittedBridgeLayer(p,[15]));assert(!permittedBridgeLayer(p,[16]));
 assert(!permittedBridgeLayer({...p,from:from.anchor},[15]));assert(!permittedBridgeLayer({...p,via:{diameter:.5,holeDiameter:.3}},[15]));
 assert(!permittedBridgeLayer({...p,segments:[{layer:15},{layer:16}]},[15,16]));
 assert(permittedBridgeLayer({...p,segments:[{layer:1},{layer:2}]}));
});

test('sub-mil observed spacing binds a bottom rectangle to its precise source land',async()=>{
 const {boundRectPad}=await import('../src/repair-geometry.mjs');
 const land={layerId:1,num:'2',centerX:17.04,centerY:0,padAngle:0,relativeAngle:0,padOffsetX:0,padOffsetY:0,specialPad:[],defaultPad:{padType:'RECT',width:22.27,height:21.26,radius:0}};
 const docs=new Map([['board',{docType:'PCB',rows:[{type:'COMPONENT',id:'u',body:{attrs:{'Unique ID':'R1'},layerId:2,x:216.5354,y:885.8268,angle:90}},{type:'ATTR',body:{parentId:'u',key:'Footprint',value:'fp'}},{type:'PAD_NET',id:'["PAD_NET","u","2","p"]',body:{padNet:'V'}}]}],['fp',{docType:'FOOTPRINT',uuid:'fp',rows:[{type:'META',body:{source:'vendor'}},{type:'CANVAS',body:{originX:0,originY:0}},{type:'PAD',id:'p',body:land}]}]]);
 const doc={documentUuid:'board',components:[{id:'u',uniqueId:'R1',layer:2,x:216.5354,y:885.8268,rotation:90,footprint:{uuid:'fp'},pins:[{id:'up',number:'2',net:'V',layer:2,x:216.5,y:902.9,rotation:90,padShape:['RECT',22.3,21.3,0]}]}]};
 const proof=boundRectPad(docs,doc,'up');assert.equal(proof.centres.length,1);assert(Math.abs(proof.centres[0][1]-902.8668)<.00001);
 doc.components[0].pins[0].net='different';assert.equal(boundRectPad(docs,doc,'up'),null);
});

function drillProbe(overrides={},options={},hole2Hole=.3){
 const kinds=['Track','SMD Pad','TH Pad','Via','Board Outline'];
 const table=kinds.map(()=>kinds.map(()=>.1));
 const spacing={unit:'mm',row:kinds,column:kinds,tables:{1:{status:1,content:table}}};
 const config={Spacing:{'Safe Spacing':{copperThickness1oz:spacing},'Other Spacing':{otherClearance:{unit:'mm',form:{hole2Hole}}}},
  Physics:{Track:{copperThickness1oz:{form:{data:{1:{minValue:.1,maxValue:2.54}}}}},
   'Via Size':{viaSize:{form:{viaInnerdiameterMin:.2,viaInnerdiameterMax:1,viaOuterdiameterMin:.4,viaOuterdiameterMax:2}}}}};
 const record={pcbLayoutBaseline:{plan:{board:{x:0,y:400,width:400,height:400}}},pcbRuleBaseline:{config}};
 const pad={x:180,y:180,layer:12,id:'pin',net:'A',rotation:0,padShape:['RECT',72,72,0],hole:['ROUND',44],...overrides};
 const via={kind:'Via',net:'A',primitiveId:'via',x:180,y:180,diameter:22,holeDiameter:12,viaType:0};
 return (dx,dy=0)=>checkPlannedCopper([{...via,x:via.x+dx,y:via.y+dy}],{components:[{pins:[pad]}]},{layers:2,objects:[]},record,options);
}

test('through pad drills require physical spacing even on a shared net, independent of via order and track mode',()=>{
 for(const preserveExistingRoutes of [false,true]){
  const probe=drillProbe({},{preserveExistingRoutes});
  const [err]=probe(10,10).issues;
  assert.equal(err.code,'REPAIR_VIA_PAD_HOLE_CLEARANCE');
  assert.equal(err.obstacle,'pin');
  assert(err.gapMil<0&&err.requiredMil>11.8);
  assert.equal(probe(39.85).status,'mismatch'); // native pin readout uncertainty
  assert.equal(probe(40).status,'matched');
  assert.equal(drillProbe({hole:['ROUND',44,44]},{preserveExistingRoutes},.5)(40).status,'mismatch');
  assert(drillProbe({net:'B'})(10).issues.some(i=>i.code==='REPAIR_VIA_PAD_HOLE_CLEARANCE'));
 }
 for(const hole of [null,['ROUND',0],['ROUND',12,44],['SLOT',12,44]])assert.throws(()=>drillProbe({hole})(50),/PAD_DRILL_UNVERIFIED/);
 assert.throws(()=>drillProbe({}, {},-1)(50),/HOLE_RULE_FORMAT_UNSUPPORTED/);
});

test('automatic transfers keep via drills outside rotated SMD pads even when copper is on the same net',()=>{
 const smd={hole:null,layer:1,padShape:['RECT',66,24,0],rotation:90};
 const auto=drillProbe(smd,{preserveExistingRoutes:true,avoidPadDrills:true});
 assert.equal(auto(0,20).issues[0].code,'AUTO_VIA_DRILL_ON_PAD');
 assert.equal(auto(20,0).status,'matched');
 assert.equal(drillProbe({...smd,layer:2},{avoidPadDrills:true})(0,25).status,'mismatch');
});

import {provenCleanupRefusal} from '../src/rule-recovery.mjs';
import {pcbSnapshot} from '../src/pcb.mjs';
import {routingScript} from '../src/p3.mjs';
test('cleanup refusal requires an exact negative response, ownership and two unchanged snapshots',()=>{
 const active={name:'temporary',config:{lines:[1,2]}},other={name:'user',config:{lines:[4,5]}};
 const n={status:'ok',layers:2,objects:[],defaultRuleProfile:'user',ruleConfiguration:active,ruleProfiles:[other,active]};
 const d={status:'ok',documentUuid:'d',truncated:false,counts:{components:0},components:[]};
 const u={ownedProfiles:[active],appliedProfileName:'temporary',beforeNative:{ruleProfiles:[other],defaultRuleProfile:'user'}};
 const c={state:'unknown',beforeNative:n,beforeDocument:pcbSnapshot(d),ownedProfiles:[active],
  nativeResult:{status:'failed',code:'PCB_RULE_SCOPE_CHANGED_BEFORE_WRITE',before:active,profiles:[other,active],defaultProfile:'user'},
  result:{status:'unknown',issues:[{code:'PCB_RULE_CLEANUP_SCOPE_MISMATCH'}],native:n,document:d}};
 const live={native:n,document:d};
 assert(provenCleanupRefusal(c,u,live,active));
 for(const alter of [
  a=>a.error={code:'TIMEOUT'},a=>a.rejectedAttempt={},a=>a.state='pending',a=>delete a.nativeResult,
  a=>a.nativeResult.code='PCB_OWNED_PROFILE_CHANGED',a=>a.nativeResult.deleted=[],a=>a.nativeResult.defaultProfile='temporary',
  a=>a.nativeResult.profiles.pop(),a=>a.result.native.layers=4,a=>a.result.document.truncated=true,
  (a,b)=>b.cleanupVerified=true,(a,b)=>b.ownedProfiles=[],(a,b)=>b.beforeNative.ruleProfiles=[],
  (a,b,l)=>l.native.objects.push({net:'new'}),(a,b,l)=>l.native.ruleConfiguration.config.lines.reverse(),
  (a,b,l)=>l.native.ruleProfiles.reverse(),(a,b,l)=>l.document.documentUuid='other'
 ]){
  const [x,y,z]=[c,u,live].map(s=>JSON.parse(JSON.stringify(s)));alter(x,y,z);
  assert.equal(provenCleanupRefusal(x,y,z,active),false);
 }
});

test('native rule guard tolerates object ordering while protecting values, array order and default profile',async()=>{
 const profile={config:{a:[1,2],b:'x'},name:'temporary'},calls=[];
 const eda={dmt_Project:{getCurrentProjectInfo:async()=>({uuid:'p',data:[{itemType:'Board',pcb:{uuid:'d'},schematic:{uuid:'s',page:[{uuid:'a'}]}}]})},dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:'d',parentProjectUuid:'p',documentType:3})},
  pcb_Drc:{getCurrentRuleConfiguration:async()=>profile,getAllRuleConfigurations:async()=>[profile],getDefaultRuleConfigurationName:async()=>null,
   deleteRuleConfiguration:async name=>{calls.push(name);return true;}}};
 const actual={name:'temporary',config:{b:'x',a:[1,2]}};
 const params={operation:'rules_cleanup',expectedProjectUuid:'p',pcbDocumentUuid:'d',schematicUuid:'s',schematicPageUuid:'a',beforeDefault:null,beforeRules:actual,beforeProfiles:[actual],ownedProfiles:[actual]};
 const run=extra=>new Function('eda','return '+routingScript({...params,...extra}))(eda);
 for(const extra of [{beforeRules:{...actual,config:{b:'x',a:[2,1]}}},{beforeDefault:'temporary'},{beforeProfiles:[]},{beforeRules:{...actual,config:{b:'x',a:[1,2.0000001]}}}]){
  const r=await run(extra);assert.equal(r.code,'PCB_RULE_SCOPE_CHANGED_BEFORE_WRITE');
 }
 assert.equal(calls.length,0);
 assert.equal((await run({})).status,'ok');assert.deepEqual(calls,['temporary']);
});
