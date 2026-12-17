import path from 'node:path';
import {cam} from './bench-board.mjs';
import {contactWitness} from './advice-reference.mjs';
import {need,shaFile,same,read} from './confirmation-record.mjs';

// A gate resistor is not the end of the physical control loop. Resolve a
// single driver gate and source from the compiled symbols. Never substitute
// a nearby ground via for an endpoint.
export function controlLoop(plan,pins){
  const parts=new Map(plan.parts.map(t=>[t.ref,t]));
  const ref=pin=>pin.split('.')[0];
  const part=pin=>parts.get(ref(pin));
  const role=pin=>part(pin)?.functions?.[Number(pin.split('.')[1])-1];
  const only=xs=>xs.length===1?xs[0]:null;
  const own=(p,k)=>k.filter(x=>ref(x)===ref(p));
  const ground=plan.nodes.GND??[];
  const mcu=only(pins.filter(p=>part(p)?.kind==='controller'));
  const series=only(pins.filter(p=>part(p)?.kind==='resistor'&&part(p).pins===2));
  if(!mcu||!series)return null;
  const end=only(own(mcu,ground).filter(p=>['GND','VSS'].includes(role(p))));
  const out=only(own(series,Object.values(plan.nodes).flat()).filter(p=>p!==series));
  const gateNet=only(Object.keys(plan.nodes).filter(n=>plan.nodes[n].includes(out)));
  if(!end||!gateNet||['VIN','VDD','GND'].includes(gateNet))return null;
  const gate=only(plan.nodes[gateNet].filter(p=>part(p)?.kind==='nmos'&&role(p)==='G'));
  if(!gate)return null;
  const source=only(own(gate,ground).filter(p=>role(p)==='S'));
  if(!source)return null;
  const off=plan.nodes[gateNet].filter(p=>part(p)?.kind==='resistor'&&ref(p)!==ref(series));
  const returns=[source,...off.flatMap(p=>own(p,ground))];
  return {drive:[mcu,series],local:[out,gate],gateNet,returns:returns.map(pin=>[pin,end])};
}

export async function measuredReturn(root,v,loop){
  need(loop?.returns?.length,'ADVICE_RETURN');
  const legs=[loop.drive,loop.local].map(pins=>{
    const paths=v.paths.filter(t=>pins.includes(t.from)&&pins.includes(t.to)&&t.from!==t.to);
    need(paths.length===1&&paths[0].lengthMm>0,'ADVICE_RETURN');
    return paths[0];
  });
  const captureDirectory=path.join(root,'reopened');
  const c=await cam({captureDirectory,referenceNet:'GND',returnPairs:loop.returns,signalNets:loop.targets});
  const paths=c.connectivity.reference?.returnPaths;
  need(c.hashes.fabrication===v.films.hashes.reopened&&await shaFile(v.board)===v.sha256&&
    !c.connectivity.opens.length&&!c.connectivity.shorts.length&&!c.connectivity.unresolved.length&&
    paths?.length===loop.returns.length&&paths.every((t,i)=>same(loop.returns[i],[t.start,t.end])&&
      t.path?.net==='GND'&&t.path.projectedMm>0&&t.path.legs?.length===t.path.transitions+1),'ADVICE_RETURN');
  const contacts=loop.targets?contactWitness(await read(path.join(root,'plan.json')),
    (await read(path.join(captureDirectory,'pcb-document.json'))).components,loop.targets,c.connectivity.reference.contacts):null;
  return {board:v.sha256,cam:c.hashes.fabrication,loop,legs,paths,...(contacts?{contacts}:{}),
    projectedMm:+(legs[0].lengthMm+legs[1].lengthMm+paths[0].path.projectedMm).toFixed(5),
    transitions:legs[0].vias+legs[1].vias+paths[0].path.transitions};
}
