import {nativeModelRecords} from './file-model-evidence.mjs';
import {fingerprint} from './drawing.mjs';
import {allocatorChanges} from './incremental-allocators.mjs';
import {matchesFillRecord} from './copper-plane.mjs';
const key=r=>r.type+'/'+r.id,near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=.0001;
function sameMovedRow(old,now,moves){
 const item=moves.find(x=>x.before.primitiveId===old.id&&x.before.kind.toUpperCase()===old.type);
 if(!item||now.type!==old.type||old.id!==now.id)return false;
 const fields=old.type==='VIA'?[['centerX','x'],['centerY','y']]:old.type==='LINE'?['startX','startY','endX','endY'].map(k=>[k,k]):[];
 if(old.type==='LINE'&&item.before.layer!==item.after.layer)fields.push(['layerId','layer']);
 if(!fields.length||!fields.every(([stored,live])=>near(old.body[stored],item.before[live])&&near(now.body[stored],item.after[live])))return false;
 const normalized={...now,body:{...now.body}};
 for(const [k]of fields)normalized.body[k]=old.body[k];
 return fingerprint(old)===fingerprint(normalized);
}
export function compareRouteArchives(before,after,{documentUuid,added,createdCount=added.length,refilled=[],moved=[],removed=[]}={}){
 const a=nativeModelRecords(before.pcbData),b=nativeModelRecords(after.pcbData),issues=[],old=a.get(documentUuid),now=b.get(documentUuid);
 if(fingerprint(before.schematic)!==fingerprint(after.schematic)||fingerprint(before.schematicPages??null)!==fingerprint(after.schematicPages??null))issues.push({code:'ROUTE_SCHEMATIC_CHANGED'});
 if(!old||!now)return {status:'mismatch',issues:[...issues,{code:'ROUTE_ARCHIVE_TARGET_MISSING'}]};
 const asRows=doc=>doc.rows.map(r=>({header:{type:r.type,id:r.id},body:r.body}));
 const beforeRows=asRows(old),afterRows=asRows(now);
 let allocator=allocatorChanges(beforeRows,afterRows,createdCount);
 if(!allocator.matched&&removed.length&&createdCount>=removed.length){
  const growth=allocatorChanges(beforeRows,afterRows,createdCount-removed.length);
  if(growth.matched)allocator={...growth,nativeCreates:createdCount,verifiedRetirements:removed.length,accounting:'net_native_additions'};
 }
 const allocatorIds=new Set(allocator.matched?allocator.accepted.map(r=>r.id):[]);
 // The installed official EPcbDataType schema defines these as conversion-only
 // placeholders, explicitly skipped by the 3.0 reader, not geometry counters.
 // Keep prior records exact; bound only new sequential scalar LINE placeholders
 // by the independently verified native creates, including collinear coalescing.
 const conversionPlaceholders=now.rows.filter(r=>r.type==='ELE_PLACEHOLDER'&&!old.rows.some(o=>key(o)===key(r))).sort((a,b)=>Number(a.id.slice(11))-Number(b.id.slice(11)));
 let maxPlaceholder=Math.max(0,...old.rows.filter(r=>r.type==='ELE_PLACEHOLDER').map(r=>Number(String(r.id).replace(/^placeholder/,''))));
 const validConversion=conversionPlaceholders.every(r=>r.id==='placeholder'+(++maxPlaceholder)&&Object.keys(r.body).length===2&&r.body.dataType==='LINE'&&Number.isInteger(r.body.max)&&r.body.max>0)&&conversionPlaceholders.reduce((sum,r)=>sum+r.body.max,0)<=createdCount;
 const conversionIds=new Set(validConversion?conversionPlaceholders.map(r=>r.id):[]);
 for(const [uuid,d] of a){const n=b.get(uuid);if(!n){issues.push({code:'ROUTE_SOURCE_DOCUMENT_MISSING',uuid});continue;}
  if(uuid!==documentUuid){if(fingerprint(d)!==fingerprint(n))issues.push({code:'ROUTE_MODEL_CHANGED',uuid});continue;}
  const retiredIds=new Set(removed.map(o=>o.primitiveId));
  const keptTombstones=n.tombstones.filter(row=>!(row.type==='LINE'&&retiredIds.has(row.id)&&!d.tombstones.some(old=>key(old)===key(row))));
  const newTombstones=n.tombstones.filter(row=>!keptTombstones.includes(row));
  if(new Set(newTombstones.map(key)).size!==newTombstones.length||fingerprint(d.tombstones)!==fingerprint(keptTombstones))issues.push({code:'ROUTE_DELETION_CHANGED'});
  for(const row of d.rows){const current=n.rows.filter(x=>key(x)===key(row));const retired=removed.find(o=>o.primitiveId===row.id&&row.type==='LINE');
   if(retired&&!current.length&&row.body.netName===retired.net&&row.body.layerId===retired.layer&&near(row.body.width,retired.lineWidth)&&
      ['startX','startY','endX','endY'].every(k=>near(row.body[k],retired[k])))continue;
   if(current.length===1&&sameMovedRow(row,current[0],moved))continue;if(current.length===1&&refilled.some(pair=>matchesFillRecord(row,pair.before)&&matchesFillRecord(current[0],pair.after)))continue;if(current.length!==1||!allocatorIds.has(row.id)&&fingerprint(row)!==fingerprint(current[0]))issues.push({code:'ROUTE_ORIGINAL_RECORD_CHANGED',key:key(row)});}
 }
 const captured=[];
 for(const row of now.rows)if(!old.rows.some(x=>key(x)===key(row))){
  if(row.type==='ELE_PLACEHOLDER'&&(allocatorIds.has(row.id)||conversionIds.has(row.id)))continue;
  const object=added.find(x=>x.primitiveId===row.id),s=row.body;let valid=false;
  if(row.type==='LINE'&&object?.kind==='Line')valid=s.netName===object.net&&s.layerId===object.layer&&s.locked===object.primitiveLock&&[['startX','startX'],['startY','startY'],['endX','endX'],['endY','endY'],['width','lineWidth']].every(([k,v])=>near(s[k],object[v]));
  if(row.type==='VIA'&&object?.kind==='Via')valid=s.netName===object.net&&s.viaType==='NORMAL'&&object.viaType===0&&s.locked===object.primitiveLock&&[['centerX','x'],['centerY','y'],['viaDiameter','diameter'],['holeDiameter','holeDiameter']].every(([k,v])=>near(s[k],object[v]));
  if(!valid)issues.push({code:'ROUTE_UNEXPECTED_NATIVE_RECORD',record:row});else captured.push(row);
 }
 for(const x of added)if(!captured.some(r=>r.id===x.primitiveId))issues.push({code:'ROUTE_API_OBJECT_NOT_IN_ARCHIVE',id:x.primitiveId});
 for(const uuid of b.keys())if(!a.has(uuid))issues.push({code:'ROUTE_UNEXPECTED_DOCUMENT',uuid});
 return {status:issues.length?'mismatch':'matched',issues,addedSourceRecords:captured,allocator:allocator.matched?allocator:null,conversionPlaceholders:validConversion?conversionPlaceholders:[],coverage:'All native records, model documents, original copper IDs and deletion identities; new LINE/VIA geometry bound to native API readback and declared routing scope; bounded scalar conversion placeholders reported separately'};
}
