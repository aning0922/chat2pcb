// Local candidate generator for unoccupied, axis-aligned two-layer snapshots.
// This is a search accelerator. A complete candidate still requires layout check.
const dirs=[[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]];
const eps=1e-7;
const len=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const onLayer=(p,l)=>p.accessLayer?p.accessLayer===l:p.layer===12||p.layer===l;
const turnOK=(a,b,c)=>(b[0]-a[0])*(c[0]-b[0])+(b[1]-a[1])*(c[1]-b[1])>=(Math.SQRT1_2-eps)*len(a,b)*len(b,c);
const within=(p,a,b,r)=>Math.hypot(Math.max(Math.min(a[0],b[0])-p[0],p[0]-Math.max(a[0],b[0]),0),
  Math.max(Math.min(a[1],b[1])-p[1],p[1]-Math.max(a[1],b[1]),0))<=r+eps;
function compress(points){
  const out=[];
  for(const c of points){
    if(out.length&&len(out.at(-1),c)<eps)continue;
    while(out.length>1){
      const a=out.at(-2),b=out.at(-1);
      if(Math.abs((b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]))>eps||!turnOK(a,b,c))break;
      out.pop();
    }
    out.push(c);
  }
  return out;
}

function tails(a,b){
  const x=b[0]-a[0],y=b[1]-a[1],m=Math.min(Math.abs(x),Math.abs(y));
  if(m<eps||Math.abs(Math.abs(x)-Math.abs(y))<eps)return [[a,b]];
  const u=x-Math.sign(x)*m,v=y-Math.sign(y)*m;
  return [[a,[a[0]+u,a[1]+v],b],[a,[b[0]-u,b[1]-v],b],
    [a,[a[0]+u/2,a[1]+v/2],[b[0]-u/2,b[1]-v/2],b]];
}

class Queue {
  items=[];
  push(node){
    const a=this.items;
    let i=a.length;
    while(i>0){
      const parent=(i-1)>>1;
      if(a[parent].priority<=node.priority)break;
      a[i]=a[parent];i=parent;
    }
    a[i]=node;
  }
  pop(){
    const a=this.items,top=a[0],v=a.pop();
    if(a.length){
      let i=0;
      while(i*2+1<a.length){
        let j=i*2+1;
        if(j+1<a.length&&a[j+1].priority<a[j].priority)j++;
        if(a[j].priority>=v.priority)break;
        a[i]=a[j];i=j;
      }
      a[i]=v;
    }
    return top;
  }
}

function barriers(board,demand,selected){
  const rules=board.rules,obs=[];
  const pair=rules.differentialPairs?.find(p=>p.positive===demand.net||p.negative===demand.net);
  const add=(name,layer,a,b,r,net,rect=false,track=false,category,drill)=>{
    const kind=category??(track?'track':'via'),matrix=rules.pairs;
    const gap=(other,size)=>{
      if(!matrix)return size+(track&&other==='track'?Math.max(rules.trackTrack,rules.clearance):rules.clearance);
      const bore=drill?drill[0]/2+Math.hypot(drill[1],drill[2]):0;
      return Math.max(size+matrix[kind][other],bore?bore+matrix.hole[other]:0);
    };
    const coupled=track&&pair&&(net===pair.positive||net===pair.negative);
    const trace=net===demand.net?0:Math.max(gap('track',r),coupled?r+pair.minGapMil:0)+demand.width/2;
    const via=net===demand.net&&track?0:Math.max(gap('via',r)+rules.viaDiameter/2,
      rules.pairs&&kind!=='hole'?r+rules.pairs.hole[kind]+rules.viaDrill/2:0);
    if(trace||via)obs.push({name,layer,a,b,rect,trace,via});
  };
  const contour=board.outline.contour;
  if(contour){
    for(let i=1;i<contour.length;i++)obs.push({name:'outline',layer:12,a:contour[i-1],b:contour[i],rect:false,
      trace:rules.copperToEdge+demand.width/2,via:rules.copperToEdge+rules.viaDiameter/2});
  }
  for(const c of board.components)for(const p of c.pads){
    const [x,y]=p.center,swap=Math.abs(p.rotation%180)>eps;
    const w=(swap?p.height:p.width)/2,h=(swap?p.width:p.height)/2;
    // A conservative box also covers the rounded ends of oval pads.
    if(p.bareRadius&&p.net===demand.net){
      // A drill with no remaining land cannot carry a same-net junction.
      obs.push({name:c.ref+'.'+p.padNumber,layer:12,a:[x,y],b:[x,y],rect:false,
        trace:p.bareRadius+demand.width/2,via:p.bareRadius+rules.clearance+rules.viaDiameter/2});
    }else if(p.slot?.contourMM){
      // Enclose the full irregular cut in the search. CAM rechecks every
      // segment and via against the original concave boundary independently.
      const gap=k=>rules.pairs?.slot[k]??Math.max(rules.clearance,(p.slot.gapsMM[k]??0)/.0254);
      obs.push({name:c.ref+'.'+p.padNumber,layer:12,a:[x-w,y-h],b:[x+w,y+h],rect:true,
        trace:gap('track')+demand.width/2,via:gap('via')+rules.viaDiameter/2});
    }else if(p.slot){
      const [ax,ay,bx,by]=p.slot.axisMM.map(v=>v/.0254),r=p.slot.diameterMM/.0508;
      const gap=k=>rules.pairs?.slot[k]??Math.max(rules.clearance,(p.slot.gapsMM[k]??0)/.0254);
      obs.push({name:c.ref+'.'+p.padNumber,layer:12,a:[ax,ay],b:[bx,by],rect:false,
        trace:r+gap('track')+demand.width/2,via:r+gap('via')+rules.viaDiameter/2});
    }else{
      add(c.ref+'.'+p.padNumber,p.layer,[x-w,y-h],[x+w,y+h],0,p.net,true,false,p.category);
      if(rules.pairs&&p.drill&&p.category!=='hole')
        add(c.ref+'.'+p.padNumber,12,[x,y],[x,y],p.drill[0]/2+Math.hypot(...p.drill.slice(1)),p.net,false,false,'hole');
    }
  }
  for(const c of selected){
    for(const t of c.routes)for(let i=1;i<t.points.length;i++)
      add(c.demandId,t.layer,t.points[i-1],t.points[i],t.width/2,t.net,false,true);
    for(const v of c.vias??[])add(c.demandId,12,v.at,v.at,v.diameter/2,v.net,false,false,'via',[v.drill,0,0]);
  }
  return obs;
}

function gapSquared(x,y,o){
  const [ax,ay]=o.a,[bx,by]=o.b;
  if(o.rect)return Math.max(ax-x,x-bx,0)**2+Math.max(ay-y,y-by,0)**2;
  const dx=bx-ax,dy=by-ay;
  const f=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1)));
  return (x-ax-f*dx)**2+(y-ay-f*dy)**2;
}

// Index the local search window, keeping the source pad at an exact grid node.
// Inflate squared radii by half a diagonal squared to cover the gaps between
// samples. Vias are checked as points on both layers, including same-net pads.
function raster(board,d,selected,a,b,step,detour,guides){
  const box=board.outline.bbox,rules=board.rules,edge=rules.copperToEdge+d.width/2;
  const left=Math.ceil((Math.max(box.minX+edge,Math.min(a[0],b[0])-detour)-a[0])/step-eps);
  const right=Math.floor((Math.min(box.maxX-edge,Math.max(a[0],b[0])+detour)-a[0])/step+eps);
  const low=Math.ceil((Math.max(box.minY+edge,Math.min(a[1],b[1])-detour)-a[1])/step-eps);
  const high=Math.floor((Math.min(box.maxY-edge,Math.max(a[1],b[1])+detour)-a[1])/step+eps);
  const width=right-left+1,height=high-low+1,n=width*height;
  if(left>0||low>0||right<0||high<0||n>180000||n<1)return null;
  const x0=a[0]+left*step,y0=a[1]+low*step;
  const blocked=[null,new Int32Array(n),new Int32Array(n)],hole=new Uint8Array(n);
  if(rules.viaRegionsMil){
    const radius=rules.viaDiameter/2;
    for(let i=0;i<n;i++){
      const x=x0+(i%width)*step,y=y0+Math.floor(i/width)*step;
      if(!rules.viaRegionsMil.some(([a,b,c,d])=>Math.min(x-a,y-b,c-x,d-y)>=radius))hole[i]=1;
    }
  }
  const obs=barriers(board,d,selected);
  for(const [k,o] of obs.entries()){
    const extra=step*step/2,r=Math.sqrt(Math.max(o.trace**2+extra,o.via**2));
    const l=Math.max(0,Math.ceil((Math.min(o.a[0],o.b[0])-r-x0)/step));
    const h=Math.min(width-1,Math.floor((Math.max(o.a[0],o.b[0])+r-x0)/step));
    const t=Math.max(0,Math.ceil((Math.min(o.a[1],o.b[1])-r-y0)/step));
    const u=Math.min(height-1,Math.floor((Math.max(o.a[1],o.b[1])+r-y0)/step));
    for(let row=t;row<=u;row++)for(let col=l;col<=h;col++){
      const i=row*width+col,dist=gapSquared(x0+col*step,y0+row*step,o);
      if(o.trace&&dist<o.trace**2+extra){
        if(o.layer!==2)blocked[1][i]=k+1;
        if(o.layer!==1)blocked[2][i]=k+1;
      }
      if(dist<o.via**2)hole[i]=1;
    }
  }
  const cost=guides?.length?[null,new Float32Array(n),new Float32Array(n)]:null;
  for(const {net,layer,x,y,u,v,r,penalty} of guides??[]){
    if(d.net===net)continue;
    const o={a:[x,y],b:[u,v]};
    const minX=Math.max(0,Math.ceil((Math.min(x,u)-r-x0)/step));
    const minY=Math.max(0,Math.ceil((Math.min(y,v)-r-y0)/step));
    const maxX=Math.min(width-1,Math.floor((Math.max(x,u)+r-x0)/step));
    const maxY=Math.min(height-1,Math.floor((Math.max(y,v)+r-y0)/step));
    for(let j=minY;j<=maxY;j++)for(let i=minX;i<=maxX;i++){
      const sq=gapSquared(x0+i*step,y0+j*step,o);
      if(sq<r*r)cost[layer][j*width+i]+=penalty;
    }
  }
  function clear(points,layer){
    for(let i=1;i<points.length;i++){
      const p=points[i-1],q=points[i],m=Math.ceil(len(p,q)/2);
      for(const o of obs){
        if(!o.trace||!onLayer(o,layer))continue;
        const r=o.trace+1;
        if(Math.max(p[0],q[0])+r<Math.min(o.a[0],o.b[0])||Math.min(p[0],q[0])-r>Math.max(o.a[0],o.b[0])||
          Math.max(p[1],q[1])+r<Math.min(o.a[1],o.b[1])||Math.min(p[1],q[1])-r>Math.max(o.a[1],o.b[1]))continue;
        for(let j=0;j<=m;j++)if(gapSquared(p[0]+(q[0]-p[0])*j/m,p[1]+(q[1]-p[1])*j/m,o)<o.trace**2+1)return false;
      }
    }
    return true;
  }
  const holeEdge=rules.viaDiameter/2+rules.copperToEdge;
  return {cost,width,height,n,x0,y0,start:-left-low*width,blocked,hole,obs,clear,
    viaOK:([x,y])=>Math.min(x-box.minX,box.maxX-x,y-box.minY,box.maxY-y)>=holeEdge};
}

function assemble(board,d,node,tail,detour){
  const rules=board.rules,routes=[],vias=[];
  let part=tail.slice(1).reverse();
  function finish(layer){
    const points=compress(part.reverse());
    if(points.length<2||points.some((p,i)=>!within(p,points[0],points.at(-1),detour)||
      i>0&&len(points[i-1],p)<.1))return false;
    routes.unshift({id:d.id+'/layer-'+routes.length,net:d.net,layer,width:d.width,points});
    return true;
  }
  for(let t=node;t;t=t.prev){
    part.push(t.p);
    if(t.prev&&t.layer!==t.prev.layer){
      if(!finish(t.layer)||vias.some(v=>len(v.at,t.p)<rules.viaDiameter+(rules.pairs?.via.via??rules.clearance)))return null;
      vias.unshift({id:d.id+'/via-'+vias.length,net:d.net,at:t.p,diameter:rules.viaDiameter,drill:rules.viaDrill,fromLayer:t.prev.layer,toLayer:t.layer});
      part=[];
    }
    if(!t.prev&&!finish(t.layer))return null;
  }
  return {demandId:d.id,routes,...(vias.length?{vias}:{})};
}

// Reverse breadth-first distances guide a second search around occupied
// corridors. The forward pass still checks bends, actual copper and via limits.
function reverseGuide(grid,d,target,b,step,limit){
  const {width:w,height:h,n,x0,y0,hole,blocked}=grid;
  const size=2*n*(limit+1),field=new Uint32Array(size),queue=new Uint32Array(size);
  let head=0,end=0;
  const push=(key,cost)=>{if(!field[key]){field[key]=cost;queue[end++]=key;}};
  const cx=Math.round((b[0]-x0)/step),cy=Math.round((b[1]-y0)/step);
  for(const side of d.layers)if(onLayer(target,side)){
    for(let y=Math.max(0,cy-3);y<=Math.min(h-1,cy+3);y++)for(let x=Math.max(0,cx-3);x<=Math.min(w-1,cx+3);x++){
      const i=y*w+x;
      if(blocked[side][i])continue;
      const p=[x0+x*step,y0+y*step];
      if(len(p,b)>=step*4||!tails(p,b).some(t=>grid.clear(t,side)))continue;
      for(let vias=0;vias<=limit;vias++)push((vias*2+side-1)*n+i,1);
    }
  }
  while(head<end){
    const key=queue[head++],id=key%n,x=id%w,y=(id-x)/w,layer=1+(Math.floor(key/n)%2);
    const dist=field[key]+1;
    for(const [dx,dy] of dirs){
      if(x+dx<0||x+dx>=w||y+dy<0||y+dy>=h)continue;
      const di=dx+dy*w;
      if(!blocked[layer][id+di])push(key+di,dist);
    }
    if(key>=2*n&&!hole[id]&&!blocked[3-layer][id]&&d.layers.includes(3-layer))
      push(key-2*n+(layer===1?n:-n),dist);
  }
  return field;
}

export function searchGrid(board,d,source,target,selected,req,viaLimit,budget,step,strategy={}){
  const a=source.port??source.center,b=target.port??target.center;
  const grid=raster(board,d,selected,a,b,step,req.maxDetour,strategy.guides);
  if(!grid)return {states:0,reason:'window-limit'};
  const {width:w,height:h,n,x0,y0,blocked,obs}=grid;
  const queue=new Queue(),best=new Map(),hits=new Map();
  const limit=Math.min(viaLimit,d.maxVias);
  const {viaCost=70,weight=1.5}=strategy;
  const field=strategy.guided&&reverseGuide(grid,d,target,b,step,limit);
  let states=0;
  const visit=(prev,i,p,dir,layer,vias,cost)=>{
    const distance=field?.[(vias*2+layer-1)*n+i];
    if(field&&!distance)return;
    const key=(((vias*2+layer-1)*9+dir)*n+i);
    if((best.get(key)??Infinity)<=cost+eps)return;
    best.set(key,cost);
    const dx=Math.abs(b[0]-p[0]),dy=Math.abs(b[1]-p[1]);
    const estimate=Math.max(dx,dy)+.41421356237*Math.min(dx,dy);
    // Weighted A* favours reaching the target within the trial budget.
    // The cost and clearance of the actual answer are recomputed separately.
    // Preserve left-to-right floating point evaluation for historical
    // controls. The dense search adds its heuristic as one combined cost.
    const priority=field?cost+((distance-1)*step*weight+estimate*.1):
      board.rules.denseFeedback?cost+(estimate*weight+(onLayer(target,layer)?0:viaCost)):
      cost+estimate*weight+(onLayer(target,layer)?0:viaCost);
    queue.push({prev,i,p,dir,layer,vias,cost,key,priority});
  };
  for(const layer of d.layers)if(onLayer(source,layer)&&(limit||onLayer(target,layer))){
    const block=blocked[layer][grid.start];
    if(block)hits.set(obs[block-1].name,1);
    else visit(null,grid.start,a,8,layer,0,0);
  }
  while(queue.items.length&&states<budget){
    const t=queue.pop();
    if(t.cost>best.get(t.key)+eps)continue;
    states++;
    const {dir,layer,p,i}=t;
    if(onLayer(target,layer)&&(dir===8||len(p,b)<step*4)){
      for(const tail of tails(p,b)){
        if(dir!==8&&len(p,b)>eps&&!turnOK(t.prev.p,p,tail[1]))continue;
        if(!grid.clear(tail,layer))continue;
        const route=assemble(board,d,t,tail,req.maxDetour);
        if(route)return {states,route};
      }
    }
    const x=i%w,y=(i-x)/w;
    for(let j=dir===8?0:dir-1;j<=(dir===8?7:dir+1);j++){
      const nd=(j+8)%8,[dx,dy]=dirs[nd],nx=x+dx,ny=y+dy;
      if(nx<0||nx>=w||ny<0||ny>=h)continue;
      const id=i+dx+dy*w,block=blocked[layer][id];
      if(block){const name=obs[block-1].name;hits.set(name,(hits.get(name)??0)+1);continue;}
      const point=[x0+nx*step,y0+ny*step];
      if(!within(point,a,b,req.maxDetour))continue;
      visit(t,id,point,nd,layer,t.vias,t.cost+step*(dx&&dy?Math.SQRT2:1)+(dir!==8&&nd!==dir?step*.6:0)+(grid.cost?step*grid.cost[layer][id]:0));
    }
    // A via can fit while the outgoing trace (including the first grid
    // segment) cannot. Both ends must satisfy the trace raster as well.
    if(t.vias<limit&&dir!==8&&!grid.hole[i]&&!blocked[3-layer][i]&&grid.viaOK(p)&&d.layers.includes(3-layer)&&
      (t.vias+1<limit||onLayer(target,3-layer)))
      visit(t,i,p,8,3-layer,t.vias+1,t.cost+viaCost+(grid.cost?step*(grid.cost[1][i]+grid.cost[2][i]):0));
  }
  return {states,reason:queue.items.length?'budget':'no-path-on-grid',blockers:[...hits.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8)};
}

export function routeSequential(board,request,order=request.routing.demands,
    {step=request.routing.step,remaining=request.routing.maxStates,viaStates=20000,signal,reverseOnBlock=false}={}){
  const pins=new Map(board.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.padNumber,p])));
  const routes=[],trace=[];
  let states=0;
  const budget=Math.min(request.maxStates-1,request.routing.maxStates,remaining);
  for(const d of order){
    signal?.throwIfAborted();
    const a=pins.get(d.from),b=pins.get(d.to);
    let routed=false;
    const same=d.layers.some(l=>onLayer(a,l)&&onLayer(b,l));
    for(const [cap,reverse] of (reverseOnBlock?[[0,false],[0,true],[2,false],[2,true]]:[[0,false],[2,false]])){
      if(!cap&&!same||cap&&!d.maxVias)continue;
      const allowance=Math.min(budget-states,cap?viaStates:Math.max(900,Math.ceil(request.routing.maxStates/order.length*.45)));
      const result=searchGrid(board,d,reverse?b:a,reverse?a:b,routes,request.routing,cap,allowance,step);
      if(reverse&&result.route){
        for(const leg of result.route.routes.reverse())leg.points.reverse();
        for(const via of result.route.vias?.reverse()??[])[via.fromLayer,via.toLayer]=[via.toLayer,via.fromLayer];
      }
      states+=result.states;
      trace.push({id:d.id,net:d.net,cap,...(reverse?{reverse}:{}),states:result.states,reason:result.reason??'found',blockers:result.blockers});
      if(result.route){routes.push(result.route);routed=true;break;}
      if(states>=budget)break;
    }
    if(!routed)return {status:'incomplete',failed:d.id,trace,states,routes};
  }
  return {status:'found',trace,states,routes};
}
