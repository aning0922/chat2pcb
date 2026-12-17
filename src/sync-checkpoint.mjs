import {fingerprint} from './drawing.mjs';

const one=(list,test)=>{
  const hits=list?.filter(test);
  return hits?.length===1?hits[0]:undefined;
};
const pinFields=['id','number','x','y','rotation','net','noConnected','name','pinType','layer','padShape','hole','metallization'];
const identity=p=>pinFields.map(k=>p[k]);
const projection=doc=>doc.components.map(c=>[c.uniqueId,c.id,c.device?.uuid,c.footprint?.uuid,c.pins.map(identity)]);

// Older editors returned [ROUND, d/10, d/10]. Require a matching prior
// archive, embedded model identity and two independently read plated pads.
export function bindSynchronizedPads(before,after,history,current){
  const expected=structuredClone(before);
  const prior=history.finish?.disk?.comparison??history.derivation?.synchronizedVerification?.comparison;
  const changes=[],plating=[];
  for(const c of expected.components){
    const part=one(after.components,v=>v.uniqueId===c.uniqueId&&v.id===c.id);
    for(const p of c.pins){
      const actual=one(part?.pins,v=>v.id===p.id&&v.number===p.number);
      const old=p.hole,now=actual?.hole;
      const missing=!Object.hasOwn(p,'metallization')&&actual?.metallization===true;
      const rounded=Array.isArray(old)&&old.length===3&&old[0]==='ROUND'&&old[1]===old[2]&&
        Array.isArray(now)&&now.length===2&&now[0]==='ROUND'&&Number.isFinite(now[1])&&now[1]>0&&
        Number.isFinite(old[1])&&Math.abs(old[1]*10-now[1])<=1e-8&&p.layer===12;
      if((!missing&&!rounded)||!c.footprint?.uuid||prior?.status!=='matched'||current?.status!=='matched')continue;
      const match=v=>v.pcbPrimitiveId===c.id&&v.uniqueId===c.uniqueId&&v.projectFootprintUuid===c.footprint.uuid;
      const a=one(prior.correspondences,match),b=one(current.correspondences,match);
      if(!a||!b||!/^[0-9a-f]{64}$/.test(a.footprintModelSha256)||a.footprintModelSha256!==b.footprintModelSha256||
        fingerprint(a.modelPads)!==fingerprint(b.modelPads))continue;
      const model=one(a.modelPads,x=>x.number===p.number&&c.id+x.id===p.id);
      const historical=one(a.actualPads,x=>x.id===p.id);
      const live=one(b.actualPads,x=>x.id===p.id);
      if(!historical||!live||fingerprint(identity(historical))!==fingerprint(identity(p))||
        fingerprint(identity(live))!==fingerprint(identity(actual))||model?.layer!==p.layer||model.plated!==true)continue;
      // Some prior API builds had no metallization getter. Only fill that
      // absent field when both archived models and the live pin prove it.
      if(missing&&!Object.hasOwn(historical,'metallization')){
        plating.push({uniqueId:c.uniqueId,padId:p.id,modelSha256:a.footprintModelSha256});
        p.metallization=true;
      }
      if(!rounded||p.metallization!==true||model.hole?.holeType!=='ROUND'||
        model.hole.width!==now[1]||model.hole.height!==now[1])continue;
      changes.push({uniqueId:c.uniqueId,padId:p.id,modelSha256:a.footprintModelSha256,old,now,modelHole:model.hole});
      p.hole=now;
    }
  }
  if(fingerprint(projection(expected))!==fingerprint(projection(after)))return {status:'mismatch'};
  return {status:'matched',expected,changes,plating};
}
