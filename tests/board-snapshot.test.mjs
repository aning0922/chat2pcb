import test from 'node:test';
import assert from 'node:assert/strict';
import {boardDigest,rectangle,relocatedPad,projectRules} from '../src/board-snapshot.mjs';
import {describeCircuit} from '../src/board-roles.mjs';
import {toSolverBoard,semanticHash} from '../src/board-solve.mjs';

const contact=(number,name,net)=>({number:String(number),name,net,padId:'p'+number});
function family(n){
  const pins=n===20?[[5,'VDD','V'],[6,'A0','G'],[7,'A1','G'],[9,'A2','G'],[15,'VSS','G'],[2,'SCL','CLK']]:
    [[16,'VDD','V'],[1,'A0','G'],[2,'A1','G'],[3,'A2','G'],[8,'VSS','G'],[14,'SCL','CLK']];
  return [
    {key:'controller',ref:'S7',footprint:{name:n===20?'SSOP-20':'SO-16'},terminals:pins.map(x=>contact(...x))},
    {key:'filter',ref:'Z19',footprint:{name:'C0603'},value:'0.1µF',terminals:[contact(21,'1','G'),contact(22,'2','V')]},
    {key:'pull',ref:'Y9',footprint:{name:'R0402'},terminals:[contact(23,'1','V'),contact(24,'2','CLK')]},
    {key:'port',ref:'X1',locked:true,footprint:{name:'HDR-TH_2P'},terminals:[]}
  ];
}

test('PCF8574 supply and return follow actual pin names, package, changed references and reversed pin order',()=>{
  for(const [n,vdd,vss] of [[20,'5','15'],[16,'16','8']]){
    const parts=family(n);
    parts[0].terminals.reverse();
    const {supplies,links,interfaces}=describeCircuit(parts.reverse());
    assert.equal(supplies[0].supply.number,vdd);
    assert.equal(supplies[0].ground.number,vss);
    const cap=links.find(x=>x.intent==='decouplingCandidate');
    assert.equal(cap.chipReturn,'p'+vss);
    assert.equal(cap.supplyPad,'p22');
    assert.equal(cap.returnPad,'p21');
    assert.equal(links.find(x=>x.type==='pullUp').signal,'CLK');
    assert.deepEqual(interfaces.map(x=>[x.key,x.locked,x.insertionEnvelope]),[['port',true,null]]);
  }
});

test('shared rails do not assign movement ownership to an arbitrary chip',()=>{
  const parts=family(20);
  parts.push({...family(16)[0],key:'alternative'});
  const r=describeCircuit(parts);
  assert.equal(r.links.length,0);
  assert.ok(r.pending.some(x=>x.key==='filter'&&x.candidates.length===2));
  parts[0].terminals=parts[0].terminals.filter(p=>p.name!=='VSS');
  assert.equal(describeCircuit(parts).pending[0].reason,'SUPPLY_PAIR_AMBIGUOUS');
});

test('noncentral origin and measured bottom layer survive all four rotations without a second mirror',()=>{
  for(const layer of [1,2]){
    const from={x:93,y:-37,rotation:0,layer};
    const pad={x:100,y:-35,rotation:90,layer};
    for(const [rotation,x,y] of [[0,7,2],[90,-2,7],[180,-7,-2],[270,2,-7]]){
      const got=relocatedPad(pad,from,{x:5,y:-6,rotation,layer});
      assert.ok(Math.abs(got.x-5-x)<1e-8&&Math.abs(got.y+6-y)<1e-8);
      assert.equal(got.layer,layer);assert.equal(got.rotation,(90+rotation)%360);
    }
    assert.throws(()=>relocatedPad(pad,from,{...from,layer:3-layer}),{code:'SIDE_CHANGE_REQUIRES_NEW_GEOMETRY'});
  }
});

test('missing dimensions, rule gaps and rounded corners never become a guessed rectangle',()=>{
  assert.equal(projectRules({config:{}}),null);
  assert.equal(rectangle(null),null);
  assert.equal(rectangle(['R',0,0,100,200,0,5]),null);
  assert.deepEqual(rectangle(['R',17,23,10,40,0,0]).bbox,{minX:17,minY:-17,maxX:27,maxY:23});
});

function fixture(extra={}){
  const fields={layerCount:2,outline:rectangle(['R',0,0,100,200,0,0]),components:[],issues:[],
    projectedRules:{source:'live'},copper:{lines:[],arcs:[],vias:[],pours:[],poured:[],regions:[],fills:[]},...extra};
  return {...fields,fingerprint:boardDigest(fields)};
}

test('both hashes are required and retain different precision',()=>{
  const one={x:1.0001,y:-0.0005},two={y:-0.001,x:1.0002};
  assert.equal(semanticHash(one),semanticHash(two));
  assert.notEqual(boardDigest(one),boardDigest(two));
  assert.equal(boardDigest(one),boardDigest({y:one.y,x:one.x}));
  const stale=fixture();stale.copper.lines.push({id:'route'});
  assert.throws(()=>toSolverBoard(stale),{code:'STALE_LOCAL_BOARD'});
});

test('layers, unobserved objects and present but unfilled pours stop the two-layer trial',()=>{
  assert.throws(()=>toSolverBoard(fixture({layerCount:4})),{code:'UNSUPPORTED_STACK'});
  for(const extra of [{issues:['PAD_SHAPE_UNVERIFIED']},{issues:['DRILL_UNSUPPORTED']},{outline:null},{projectedRules:null}])
    assert.throws(()=>toSolverBoard(fixture(extra)),{code:'BOARD_INPUT_INCOMPLETE'});
  for(const pours of [null,[{id:'plane'}]]){
    const f=fixture({copper:{...fixture().copper,pours}});
    assert.throws(()=>toSolverBoard(f),{code:'COPPER_NOT_PROVEN_EMPTY'});
  }
});

test('mil units in paired comparisons remain local to their individual rule tables',()=>{
  const labels=['Track','SMD Pad','TH Pad','SMD Test Point','TH Test Point','Via','Fill Region/Teardrop','Hole','Board Outline'];
  const spacing={isSetDefault:true,unit:'mil',row:labels,column:labels,
    tables:{1:{content:labels.map(()=>labels.map(()=>6))}}};
  const width={isSetDefault:true,unit:'mm',form:{data:{1:{minValue:.127,defaultValue:.254}}}};
  const via={isSetDefault:true,unit:'mil',form:{viaOuterdiameterDefault:24,viaInnerdiameterDefault:12}};
  const config={Spacing:{'Safe Spacing':{s:spacing}},Physics:{Track:{w:width},'Via Size':{v:via}}};
  assert.equal(projectRules({config}),null);
  const r=projectRules({config},{allowMil:true});
  assert.deepEqual([r.clearanceMil,r.viaDiameterMil,r.viaDrillMil,r.trackWidthMil],[6,24,12,10]);
  spacing.unit='inch';
  assert.equal(projectRules({config},{allowMil:true}),null);
});
