import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,readFile} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {JlcEdaAdapter,schemas} from '../src/adapter.mjs';import {parseDelimited,parseCam,csv} from '../src/manufacturing-files.mjs';
test('CSV quoted Unicode / CRLF / tab / UTF16 preserves values',()=>{const r=[['位号','值'],['U1','a,b"中\n文']];assert.deepEqual(parseDelimited(Buffer.from(csv(r))).rows,[r[1]]);assert.deepEqual(parseDelimited(Buffer.from('\uFEFF位号\t值\r\nU1\t中文\r\n','utf16le')).rows,[['U1','中文']]);assert.throws(()=>parseDelimited(Buffer.from('a,b\n"x')));});
test('actual CAM format and EOF are explicit; truncated file is not complete',()=>{const s='%FSLAX45Y45*%\n%MOMM*%\n%ADD10C,0.3*%\nD10*\nX100000Y-200000D03*\nM02*';const p=parseCam(s);assert.equal(p.done,true);assert.equal(p.units,'mm');assert.deepEqual(p.commands.find(c=>c.type==='op').coord,{x:1,y:-2});assert.equal(parseCam(s.replace('M02*','')).done,false);});
test('public input needs no internal IDs and rejects extra bindings',()=>{assert.equal(schemas.jlc_eda_export_manufacturing.parse({sourcePath:'/tmp/a.eprj2',outputDirectory:'/tmp/中文 空格',requestId:'test'}).assembly,'reflow');assert.throws(()=>schemas.jlc_eda_export_manufacturing.parse({sourcePath:'/tmp/a',outputDirectory:'/tmp/b',requestId:'test',sessionId:'old'}));});
test('nonempty output and output/source overlap rejected before editor activity',async()=>{const dir=await mkdtemp(path.join(os.tmpdir(),'manufacture-')),source=path.join(dir,'a.eprj2'),out=path.join(dir,'中文 空格');await writeFile(source,'source');const a=new JlcEdaAdapter();let calls=0;a.openInspectionProject=async()=>{calls++;throw Error('must not open');};assert.equal((await a.dispatch('jlc_eda_export_manufacturing',{sourcePath:source,outputDirectory:dir,requestId:'a'})).code,'MANUFACTURE_OUTPUT_SOURCE_OVERLAP');await import('node:fs/promises').then(f=>f.mkdir(out));await writeFile(path.join(out,'existing'),'keep');assert.equal((await a.dispatch('jlc_eda_export_manufacturing',{sourcePath:source,outputDirectory:out,requestId:'a'})).code,'MANUFACTURE_OUTPUT_NOT_EMPTY');assert.equal(calls,0);assert.equal(await readFile(path.join(out,'existing'),'utf8'),'keep');});
import {camGeometry,signedDistance,evaluateVias,sourceCatalog} from '../src/manufacturing-geometry.mjs';import {checkBom,checkPlacements,checkDrills,analyzeDelivery} from '../src/manufacturing-files.mjs';import {unzipSync} from 'fflate';
test('CAM capsule and actual macro variables/regions preserve geometry; clear/repeat refused',()=>{const s='%FSLAX45Y45*%\n%MOMM*%\n%AMTest*1,1,$1,0,0*%\n%ADD10Test,1*%\nD10*\nX100000Y-200000D03*\nM02*';const g=camGeometry(parseCam(s));assert.equal(g.complete,true);assert.equal(signedDistance(g.shapes[0],{x:1,y:-2}),-.5);assert.equal(camGeometry(parseCam(s.replace('D10*','%LPC*%\nD10*'))).complete,false);assert.equal(signedDistance({kind:'capsule',a:{x:0,y:0},b:{x:1,y:0},r:.2},{x:1.3,y:0}),.10000000000000003);});
test('nearby annulus differs from hole intersecting paste: outside pad is not blanket failure',()=>{const pad={kind:'rect',x:0,y:0,w:1,h:1,anchor:{x:0,y:0}},geo={shapes:[pad],complete:true};const c={pads:[{id:'p',ref:'X',number:'1',net:'V',x:0,y:0}],vias:[{id:'inside',x:.3,y:0,hole:.3,diameter:.6},{id:'near',x:.7,y:0,hole:.3,diameter:.6}]};const r=evaluateVias(c,{copper:geo,paste:geo,mask:geo});assert.equal(r[0].pasteOverlapsHole,true);assert.equal(r[1].pasteOverlapsHole,false);assert.equal(r[1].holeIntersectsCopper,false);assert.ok(r[1].annulusToMask<0);});
import {overlaySvg} from '../src/manufacturing-files.mjs';
import {refreshManufacturingPreviews} from '../src/manufacturing-previews.mjs';import {sha} from '../src/manufacturing-files.mjs';
test('derived preview reuse rejects changed capture, unowned revision and modified view without an editor',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'preview-binding-')),target=root+'-previews',names=['fabrication.zip','native-before.zip','pcb-document.json','checks.json'],sourceHashes={};
 for(const name of names){await writeFile(path.join(root,name),name);sourceHashes[name]=sha(Buffer.from(name));}
 const capture={state:'completed',captureComplete:true,result:{deliveryGenerated:true},sourceSha256:'bound-source',manifest:names.map(name=>({path:name,sha256:sourceHashes[name]}))};
 await writeFile(path.join(root,'delivery.json'),JSON.stringify(capture));await import('node:fs/promises').then(f=>f.mkdir(target));
 await assert.rejects(refreshManufacturingPreviews(root),{code:'PREVIEW_REVISION_INCOMPLETE_OR_UNOWNED'});
 const view='verified view',binding={rendererVersion:'origin-aware-v2',sourceDirectory:root,sourceSha256:'bound-source',sourceHashes};
 await writeFile(path.join(target,'cam-overlay.svg'),view);await writeFile(path.join(target,'manifest.json'),JSON.stringify({binding,files:[{path:'cam-overlay.svg',sha256:sha(Buffer.from(view))}]}));
 assert.equal((await refreshManufacturingPreviews(root)).nativeExportReplayed,false);
 await writeFile(path.join(target,'cam-overlay.svg'),'changed');await assert.rejects(refreshManufacturingPreviews(root),{code:'PREVIEW_REVISION_CHANGED'});
 await writeFile(path.join(root,'fabrication.zip'),'changed capture');await assert.rejects(refreshManufacturingPreviews(root),{code:'PREVIEW_CAPTURE_CHANGED'});
});
test('CAM overlay follows translated positive and negative Y board origins and includes component drills',()=>{
 const empty={shapes:[]},catalog={vias:[],components:[],pads:[{hole:1.2,holeX:3,holeY:11.27}]};
 const positive=overlaySvg(empty,empty,empty,catalog,{widthMm:30,heightMm:20,originMm:[0,20]});
 assert.match(positive,/viewBox="-2 -22 34 25"/);assert.match(positive,/<rect x="0" y="-20" width="30" height="20"/);assert.match(positive,/<circle cx="3" cy="-11.27" r="0.6" fill="white"/);
 const translated=overlaySvg(empty,empty,empty,{...catalog,pads:[]},{widthMm:30,heightMm:20,originMm:[5,-8]});assert.match(translated,/viewBox="3 6 34 25"/);assert.match(translated,/<rect x="5" y="8"/);
});

test('assembly export compares both faces in board coordinates and binds the actual reference pad',async()=>{
 const {assemblyPlacements}=await import('../src/manufacturing-assembly.mjs');
 const model={ref:'R1',layer:2,x:4.5,y:5,angle:90,manufacturerPart:'part',footprint:'0402',pads:[{id:'p1',number:'1',x:4.5,y:4.5},{id:'p2',number:'2',x:4.5,y:5.5}]};
 const doc={components:[{designator:'R1',device:{uuid:{name:'part_C741'}},primitiveBounds:{minX:150,maxX:220,minY:150,maxY:230}}]};
 const row={Designator:'R1',Layer:'B',Rotation:'90','Ref X':'4.5mm','Ref Y':'5mm','Mid X':'4.5mm','Mid Y':'5mm','Pad X':'4.5mm','Pad Y':'4.5mm',Device:'part_C741',Footprint:'0402',Pins:'2',SMD:'Yes'};
 assert.equal(assemblyPlacements({records:[row]},doc,[model]).matched,true);
 for(const delta of [{Device:'part'},{Device:'part_C742'},{Layer:'T'},{'Pad Y':'5.5mm'},{Rotation:'-90'}])assert.equal(assemblyPlacements({records:[{...row,...delta}]},doc,[model]).matched,false);
});


test('offline DFM requires a sealed export and leaves partial captures untouched', async()=>{
 const {mkdir, readdir, rm}=await import('node:fs/promises');
 const dir=await mkdtemp(path.join(os.tmpdir(),'manufacture-dfm-'));
 try {
  const source=path.join(dir,'a.eprj2'),root=path.join(dir,'capture');
  await writeFile(source,'source');await mkdir(root);
  const raw=JSON.stringify({state:'captured',captureComplete:true});
  await writeFile(path.join(root,'delivery.json'),raw);
  const service=new JlcEdaAdapter();
  service.openInspectionProject=()=>assert.fail('DFM cannot invoke the editor');
  const result=await service.dispatch('jlc_eda_export_manufacturing',{sourcePath:source,outputDirectory:root,requestId:'x',phase:'review_dfm'});
  assert.equal(result.code,'MANUFACTURE_DFM_VERIFIED_CAPTURE_REQUIRED');
  assert.equal(await readFile(path.join(root,'delivery.json'),'utf8'),raw);
  assert.deepEqual(await readdir(root),['delivery.json']);
  assert.equal(service.callMetrics.cliProcessStarts,0);
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('DFM preserves an unrelated sibling output directory',async()=>{
 const {mkdir, rm}=await import('node:fs/promises');
 const {reviewDfm}=await import('../src/manufacturing-dfm.mjs');
 const tmp=await mkdtemp(path.join(os.tmpdir(),'dfm-sibling-')), root=path.join(tmp,'capture');
 try {
  await mkdir(root+'-dfm');await writeFile(path.join(root+'-dfm','keep'),'unchanged');
  const manifest=['fabrication.zip','routing.json','pcb-document.json'].map(file=>({path:file,sha256:'x'}));
  await assert.rejects(reviewDfm(root,{manifest,sourceSha256:'source',exports:{gerber:{sha256:'x'}}},'unused'),
      {code:'MANUFACTURE_DFM_OUTPUT_CONFLICT'});
  assert.equal(await readFile(path.join(root+'-dfm','keep'),'utf8'),'unchanged');
 } finally {await rm(tmp,{recursive:true,force:true});}
});

import {checkOutline} from '../src/manufacturing-files.mjs';
test('the exported centreline of a rounded rectangle must preserve every tangent, arc direction and centre',()=>{
 const cam=['%FSLAX45Y45*%','%MOMM*%','%ADD10C,0.15*%','G75*','G54D10*',
  'G01X0Y100000D02*','G01X0Y900000D01*','G02X100000Y1000000I100000J0D01*','G01X1100000Y1000000D01*',
  'G02X1200000Y900000I0J-100000D01*','G01X1200000Y100000D01*','G02X1100000Y0I-100000J0D01*',
  'G01X100000Y0D01*','G02X0Y100000I0J100000D01*','M02*'].join('\n');
 const check=(src,r=1,angle=0)=>checkOutline(new Map([['sample.GKO',parseCam(src)]]),[{name:'sample.GKO'}],
   {objects:[{layer:11,kind:'Polyline',polygon:['R',0,10/.0254,12/.0254,10/.0254,angle,r/.0254]}]});
 assert.equal(check(cam).matched,true);
 for(const text of [cam.replace('G02','G03'),cam.replace('I100000','I110000'),cam.replace('G75','G74'),
   cam.replace('G02X0Y100000','G02X0Y100100'),cam.replace('D01','D02'),cam.replace('Y900000','Y901000')])
   assert.equal(check(text).matched,false);
 for(const r of [0,1.1,5,-1,NaN])assert.equal(check(cam,r).matched,false);
 assert.equal(check(cam,1,90).matched,false);
});

test('multi-quadrant circular copper strokes use the swept angle and round end caps',()=>{
 const draw=(code='03',y='100000',quad='75')=>camGeometry(parseCam(
  '%FSLAX45Y45*%\n%MOMM*%\n%ADD10C,0.2*%\nG'+quad+'*\nD10*\nG01X100000Y0D02*\nG'+code+'X0Y'+y+'I-100000J0D01*\nM02*'));
 const quarter=draw(),other=draw('02');
 assert(quarter.complete&&other.complete);
 const q=quarter.shapes[0],r=other.shapes[0];
 assert.equal(q.kind,'arc');
 assert(signedDistance(q,{x:Math.SQRT1_2,y:Math.SQRT1_2})<0);
 assert(signedDistance(q,{x:-1,y:0})>1);
 assert(signedDistance(r,{x:-1,y:0})<0);
 assert(signedDistance(q,{x:1,y:-.08})<0);
 assert(!draw('03','123456').complete);
 assert(!draw('03','100000','74').complete);
});

import {placementDeviceMatches} from '../src/manufacturing-files.mjs';
test('project device titles with supplier codes require exact native name, MPN and order code',()=>{
 const c={manufacturerPart:'Example-1',supplierId:'C9001',device:{uuid:{uuid:'local',name:'Example-1_C9001'}}};
 assert(placementDeviceMatches('Example-1',c));
 assert(placementDeviceMatches('Example-1_C9001',c));
 for(const name of ['Example-1_C9002','Example-1_C9001X','Example-2_C9001','C9001','Example-1_C9001 '])
   assert(!placementDeviceMatches(name,c));
 for(const patch of [{device:{}},{manufacturerPart:'Example'},{supplierId:'C9002'},{device:{uuid:{uuid:'id',name:'Example-1'}}}])
   assert(!placementDeviceMatches('Example-1_C9001',{...c,...patch}));
});

test('near-semicircular fill honours the file grid without accepting an arbitrary radius mismatch',()=>{
 const parse=(i=43954,j=112534)=>camGeometry(parseCam([
  '%FSLAX45Y45*%','%MOMM*%','%ADD10C,0.254*%','G75*','D10*',
  'G01X5313345Y-2389234D02*','G03X5442744Y-2191287I'+i+'J'+j+'D01*',
  'G03X5244749Y-2320612I-85444J-85412D01*','M02*'].join('\n')));
 const g=parse();
 assert(g.complete&&g.shapes.length===2);
 const [a,b]=g.shapes;
 assert(a.rounding.delta>1.5e-5&&a.rounding.centerAdjustment<1e-5);
 assert.deepEqual(a.b,b.a);
 assert(Math.abs(Math.hypot(a.b.x-a.x,a.b.y-a.y)-a.radius)<1e-12);
 assert(!parse(43946).complete&&!parse(43970).complete);
});
