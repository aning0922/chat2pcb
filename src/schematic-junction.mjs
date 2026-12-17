// The native wire API joins segments only at explicit endpoints.
const snap = n => Math.round(n*1e6)/1e6;
const within = (x,a,b) => x>=Math.min(a,b) && x<=Math.max(a,b);
const onSegment = (x,y,[x1,y1,x2,y2]) =>
  (x1===x2 && x===x1 && within(y,y1,y2)) || (y1===y2 && y===y1 && within(x,x1,x2));
const fail = code => {throw Object.assign(Error(code),{code,status:'failed'});};

// Mixed trunk and port drawings keep their section notes. Move vertical
// labels off the port graphics, using only the recorded endpoint wire.
export function offsetPortLabels(circuit,actions,requestId){
 const moved=[];
 for(const n of circuit.nets){
  if(n.busY!=null||n.junction)continue;
  for(const e of n.endpoints){
   const key=e.ref+'/'+e.pin,a=actions[requestId+'/net/'+key];
   const wire=a?.result;
   if(a?.state!=='completed'||!wire?.wireId||!wire.pin||!wire.end)fail('TIDY_COMPLETED_DRAW_REQUIRED');
   if(![90,270].includes(wire.pin.rotation))continue;
   const {pin,end}=wire;
   if(pin.x!==end.x||Math.abs(Math.abs(end.y-pin.y)-e.stubLength)>.001)fail('TIDY_WIRE_SOURCE_MISMATCH');
   const shift=Math.max(18,n.name.length*3+11);
   moved.push({key,net:n.name,wireId:wire.wireId,labelAt:[pin.x+shift,(pin.y+end.y)/2-3]});
  }
 }
 return moved;
}

export function planJunctions(circuit,document){
 const plans=new Map();
 if(!circuit.nets.some(n=>n.junction||n.busY!=null))return plans;
 if(document.truncated!==false)fail('JUNCTION_DOCUMENT_TRUNCATED');
 const pins=new Map(),segments=[],portBoxes=[];
 for(const c of document.components)for(const p of c.pins){
  const id=c.uniqueId+'.'+p.number;
  if(pins.has(id)||![p.x,p.y].every(Number.isFinite))fail('JUNCTION_PIN_UNCONFIRMED');
  pins.set(id,{componentId:c.id,pin:p.number,x:snap(p.x),y:snap(p.y),rotation:p.rotation});
 }
 for(const net of circuit.nets){
  const ownedPins=new Set(net.endpoints.map(e=>e.ref+'.'+e.pin));
  const anchors=[],lines=[],taps=[],through=[];
  const trunk=net.busY==null?null:snap(net.busY);
  for(const e of net.endpoints){
   const p=pins.get(e.ref+'.'+e.pin);
   if(!p)fail('JUNCTION_PIN_UNCONFIRMED');
   const {x,y,rotation}=p,axis={0:[1,0],90:[0,1],180:[-1,0],270:[0,-1]}[rotation];
   if(!axis)fail('JUNCTION_PIN_ROTATION_UNSUPPORTED');
   if(trunk!==null){
     // Net trunks are split at every tap. Only a connector away from the
     // trunk needs an elbow. Pins on the trunk must point into the wire.
     const tap=axis[0]&&y!==trunk?snap(x+axis[0]*e.stubLength):x;
     if(axis[1]&&(trunk-y)*axis[1]<=0)fail('JUNCTION_BEHIND_PIN');
     if(axis[0]&&y===trunk)through.push({x,dir:axis[0]});
     if(tap!==x)lines.push([x,y,tap,y]);
     if(y!==trunk)lines.push([tap,y,tap,trunk]);
     anchors.push(p);taps.push(tap);continue;
   }
   const end=net.junction?.map(snap)??[x+axis[0]*e.stubLength,y+axis[1]*e.stubLength];
   if(!net.junction){
    // Include both the wire and the BI symbol beyond the wire endpoint.
    const u=end[0]+axis[0]*34,v=end[1]+axis[1]*34;
    portBoxes.push({l:Math.min(x,u)-6,r:Math.max(x,u)+6,b:Math.min(y,v)-6,t:Math.max(y,v)+6});
   }
   const elbow=axis[0]?[end[0],y]:[x,end[1]];
   if((elbow[0]-x)*axis[0]+(elbow[1]-y)*axis[1]<=0)fail('JUNCTION_BEHIND_PIN');
   lines.push([x,y,...elbow]);
   if(elbow[0]!==end[0]||elbow[1]!==end[1])lines.push([...elbow,...end]);
   anchors.push(p);
  }
  if(trunk!==null){
   const sorted=[...new Set(taps)].sort((a,b)=>a-b);
   if(sorted.length!==taps.length||sorted.length<2)fail('JUNCTION_TAP_CONFLICT');
   for(const {x,dir} of through){
     if(x!==(dir===1?sorted[0]:sorted.at(-1)))fail('JUNCTION_BEHIND_PIN');
   }
   for(let i=1;i<sorted.length;i++)lines.push([sorted[i-1],trunk,sorted[i],trunk]);
  }
  for(const line of lines){
   for(const [id,p] of pins){
    if(!onSegment(p.x,p.y,line))continue;
    const endpoint=p.x===line[0]&&p.y===line[1]||p.x===line[2]&&p.y===line[3];
    if(!ownedPins.has(id)||!endpoint)fail('JUNCTION_TOUCHES_OTHER_PIN');
   }
   for(const prev of segments)if(prev.name!==net.name){
    const [a,b,c,d]=line,[x,y,u,v]=prev.line;
    if(onSegment(a,b,prev.line)||onSegment(c,d,prev.line)||onSegment(x,y,line)||onSegment(u,v,line)||
      (a===c&&y===v&&within(a,x,u)&&within(y,b,d))||(b===d&&x===u&&within(x,a,c)&&within(b,y,v)))fail('JUNCTION_NET_CROSSING');
   }
   segments.push({name:net.name,line});
  }
  if(net.junction||trunk!==null){
   const horizontal=lines.filter(([x,y,u,v])=>y===v&&x!==u)
     .sort((a,b)=>Math.abs(b[2]-b[0])-Math.abs(a[2]-a[0]))[0];
   const labelAt=horizontal?[(horizontal[0]+horizontal[2])/2,horizontal[1]-12]:null;
   plans.set(net.name,{anchors,lines,labelAt});
  }
 }
 // All nets must have been scanned. A later port may sit directly below
 // an earlier trunk. Keep its label clear of the entire port graphic.
 if(portBoxes.length)for(const [name,plan] of plans){
  if(!plan.labelAt)continue;
  const [x,y]=plan.labelAt,half=4+name.length*3.5;
  const free=([a,b])=>portBoxes.every(q=>a+half<q.l||a-half>q.r||b+6<q.b||b-4>q.t);
  if(free([x,y]))continue;
  const sites=plan.lines.filter(([x1,y1,x2,y2])=>y1===y2&&Math.abs(x2-x1)>2*half)
   .flatMap(([x1,y1,x2])=>[.5,.33,.67].flatMap(f=>[10,-12].map(d=>[snap(x1+(x2-x1)*f),y1+d])));
  const site=sites.find(free);
  if(!site)fail('JUNCTION_LABEL_NO_CLEAR_POSITION');
  plan.labelAt=site;
 }
 return plans;
}

// Headings at the same height in separate columns label different sections.
// Stacking these into a single block can overwrite components and net labels.
export function hasNoteColumns(notes=[]){
 return notes.some((a,i)=>notes.slice(i+1).some(b=>a.y===b.y&&a.x!==b.x));
}

// Place opposing port glyphs in the free lane between columns. Preserve
// alternating offsets on dense chip pins. Coordinates are the actual
// symbol library pin endpoints transformed into the schematic frame.
export function spaceOpposingPorts(circuit,symbols,{vertical=true,horizontal=true}={}){
 const pins=[],upright=[];
 for(const c of circuit.components){
  const model=symbols.get(c.supplierId),angle=(360-c.pose.rotation)%360;
  const axis={0:[1,0],90:[0,1],180:[-1,0],270:[0,-1]}[angle];
  if(!axis||c.pose.mirror||!model?.pins)fail('PORT_MODEL_UNSUPPORTED');
  for(const pin of model.pins){
   const rot=(angle+pin.rotation)%360;
   const standing=rot===90||rot===270;
   if(standing?!vertical:!horizontal)continue;
   if(![0,90,180,270].includes(rot))fail('PORT_MODEL_UNSUPPORTED');
   const ends=circuit.nets.flatMap(n=>n.endpoints).filter(e=>e.ref===c.ref&&e.pin===pin.pinNumber);
   if(ends.length!==1)fail('PORT_MODEL_PIN');
   const [a,b]=axis;
   const pinAt={end:ends[0],dir:rot===0||rot===90?1:-1,x:c.pose.x+a*pin.x-b*pin.y,y:c.pose.y+b*pin.x+a*pin.y};
   if(standing){
    // The native vertical bidirectional glyph reaches back 40 drawing
    // units from its anchor. Leave six units outside the pin endpoint.
    pinAt.end.stubLength=Math.max(46,pinAt.end.stubLength);
    upright.push(pinAt);
   }else pins.push(pinAt);
  }
 }
 for(const p of upright)for(const q of upright){
  if(p.end.ref===q.end.ref||p.dir!==1||q.dir!==-1||p.y>=q.y||Math.abs(p.x-q.x)>=13)continue;
  if(p.y+p.end.stubLength+4>q.y-q.end.stubLength)fail('PORT_LANE_TOO_NARROW');
 }
 const dense=p=>pins.some(q=>p!==q&&q.end.ref===p.end.ref&&p.dir===q.dir&&Math.abs(p.y-q.y)<13);
 for(const p of pins)for(const q of pins){
  if(p.end.ref===q.end.ref||p.dir!==1||q.dir!==-1||p.x>=q.x||Math.abs(p.y-q.y)>=13)continue;
  let excess=p.end.stubLength+q.end.stubLength+84-(q.x-p.x);
  if(excess<=0)continue;
  for(const t of [p,q].sort((a,b)=>Number(dense(a))-Number(dense(b)))){
   if(dense(t))continue;
   const delta=Math.min(excess,Math.max(0,t.end.stubLength-22));
   t.end.stubLength-=delta;excess-=delta;
  }
  if(excess>0)fail('PORT_LANE_TOO_NARROW');
 }
 return circuit;
}
