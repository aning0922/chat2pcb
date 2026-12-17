import {parallelSnap} from './repair-geometry.mjs';

const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const reversed=a=>[...a].reverse();
const length=p=>p.slice(1).reduce((s,x,i)=>s+distance(x,p[i]),0);
function* bends([x,y],[u,v]){
  const dx=u-x,dy=v-y,d=Math.min(Math.abs(dx),Math.abs(dy));
  if(d<1e-6||Math.abs(Math.abs(dx)-Math.abs(dy))<1e-6){yield [];return;}
  const a=Math.sign(dx)*d,b=Math.sign(dy)*d;
  yield [[u-a,v-b]];
  yield [[x+a,y+b]];
}
function overlaps(a,b,radius){
  const first=x=>x.slice(1,6).map((p,i)=>({a:x[i],b:p,radius}));
  return first(a).some(x=>first(b).some(y=>parallelSnap(x,y)));
}

// Proposals only. Retain a named trunk exactly. An unrestricted single-layer
// spur from the same pad may share its first few segments before branching.
// The solver, split geometry and native preflight all have to accept it.
export function* sharedFanouts(demands,routes,locked=[]){
  const legs=new Map(routes.filter(r=>!r.vias?.length&&r.routes.length===1).map(r=>[r.demandId,r.routes[0]]));
  for(const trunk of demands.filter(d=>/^(supply|return)-/.test(d.id))){
    const main=legs.get(trunk.id);
    if(!main)continue;
    for(const spur of demands){
      if(!/^(net|link)-\d+$/.test(spur.id)||spur.net!==trunk.net||locked.includes(spur.id))continue;
      const leg=legs.get(spur.id);
      if(!leg||leg.layer!==main.layer||leg.width!==main.width)continue;
      const ends=[spur.from,spur.to].filter(p=>p===trunk.from||p===trunk.to);
      if(ends.length!==1)continue;
      const pad=ends[0],a=pad===trunk.from?main.points:reversed(main.points);
      const b=pad===spur.from?leg.points:reversed(leg.points);
      if(distance(a[0],b[0])>.0001||!overlaps(a,b,leg.width/2))continue;
      for(let i=1;i<Math.min(a.length-1,6);i++){
        const prefix=a.slice(0,i+1),shareMil=length(prefix);
        if(shareMil>120)break;
        if(shareMil<3||distance(prefix.at(-1),b.at(-1))<.1)continue;
        for(const mid of bends(a[i],b.at(-1))){
          const points=[...prefix,...mid,b.at(-1)];
          if(points.some((p,k)=>k&&distance(p,points[k-1])<.0999999)||
            length(points)>1.12*length(b)+.1/.0254)continue;
          yield {trunk:trunk.id,branch:spur.id,pad,shareMil,points:pad===spur.from?points:reversed(points)};
        }
      }
    }
  }
}

// A one-tick jog can disappear on native creation while adjacent strokes
// survive. Fit it away before sharing a run, with both terminal/via centres
// fixed. Deviation is bounded both ways. Recheck the entire design later.
const tick=.100001;
const tiny=p=>p.some((v,i)=>i&&distance(v,p[i-1])<=tick);
function deviation(a,b){
 const toSegment=(p,u,v)=>{
  const dx=v[0]-u[0],dy=v[1]-u[1];
  const s=Math.max(0,Math.min(1,((p[0]-u[0])*dx+(p[1]-u[1])*dy)/(dx*dx+dy*dy)));
  return distance(p,[u[0]+s*dx,u[1]+s*dy]);
 };
 return Math.max(...a.map(p=>Math.min(...b.slice(1).map((v,i)=>toSegment(p,b[i],v)))));
}
export function fitShortJogs(points){
 let path=points;
 for(let n=0;n<points.length;n++){
  const i=path.findIndex((v,k)=>k&&distance(v,path[k-1])<=tick);
  if(i<0)return path;
  let best;
  for(let a=Math.max(0,i-4);a<i;a++)for(let b=i;b<=Math.min(i+3,path.length-1);b++){
    const segment=path.slice(a,b+1);
    if(segment.length<3||distance(path[a],path[b])<.2)continue;
    for(const mid of bends(path[a],path[b])){
      const fit=[path[a],...mid,path[b]];
      if(tiny(fit)||fit.length>=segment.length||length(fit)>length(segment)+1e-6||
        deviation(segment,fit)>tick||deviation(fit,segment)>tick)continue;
      const changed=[...path.slice(0,a),...fit,...path.slice(b+1)];
      if(!best||changed.length<best.length)best=changed;
    }
  }
  if(!best)break;
  path=best;
 }
 return null;
}
