// Read-only reconciliation. A package or a designator alone never proves a part.
import {need,same} from './confirmation-record.mjs';
const text=v=>v==null?'':String(v).trim();
const normal=v=>text(v).normalize('NFKC').replaceAll('μ','u');

// Canonical decimal mantissa and base-10 exponent, without floating tolerances.
// Prefix case matters: mΩ and MΩ differ by nine orders of magnitude.
export function passiveValue(ref,raw){
  const family=/^([RCL])\d+[A-Za-z]?$/.exec(ref)?.[1];
  if(!family)return null;
  const s=normal(raw).replace(/(\d)\s+(?=[a-zA-ZΩ])/g,'$1');
  const m=/^(\d{1,16})(?:\.(\d{1,16}))?([pnuUµmkKMG]?)(F|f|H|h|Ω|[oO][hH][mM]s?|R)?$/.exec(s);
  if(!m)return null;
  const [,whole,fraction='',prefix,suffix='']=m;
  if(family==='C'&&!/^[fF]$/.test(suffix)||family==='L'&&!/^[hH]$/.test(suffix)||
     family==='R'&&/^[fFhH]$/.test(suffix))return null;
  let digits=(whole+fraction).replace(/^0+/,'');
  if(!digits)return family+':0';
  let exp=({'':0,p:-12,n:-9,u:-6,U:-6,m:-3,k:3,K:3,M:6,G:9})[prefix]-fraction.length;
  if(!Number.isInteger(exp))return null;
  while(digits.endsWith('0')){digits=digits.slice(0,-1);exp++;}
  return family+':'+digits+'e'+exp;
}

export function parseNativeBom(bytes){
  const utf16=bytes[0]===255&&bytes[1]===254;
  const src=new TextDecoder(utf16?'utf-16le':'utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,'');
  need(src.length>1&&src.length<8*1024**2&&!src.includes('\0'),'ACCEPT_BOM_FORMAT');
  const delimiter=src.split(/\r?\n/,1)[0].includes('\t')?'\t':',';
  const lines=[];let row=[],field='',quoted=false,ended=false;
  for(let i=0;i<=src.length;i++){
    const ch=i===src.length?'\n':src[i];
    if(quoted){
      if(ch==='"'){
        if(src[i+1]==='"'){field+='"';i++;}
        else{quoted=false;ended=true;}
      }else field+=ch;
    }else if(ch===delimiter||ch==='\r'||ch==='\n'){
      row.push(field.trim());field='';ended=false;
      if(ch!==delimiter){
        if(row.some(Boolean))lines.push(row);
        row=[];
        if(ch==='\r'&&src[i+1]==='\n')i++;
      }
    }else if(ch==='"'&&!field&&!ended)quoted=true;
    else{need(!ended||/\s/.test(ch),'ACCEPT_BOM_QUOTING');field+=ch;}
  }
  const header=lines.shift()??[];
  need(!quoted&&lines.length>0&&new Set(header).size===header.length&&
    ['Quantity','Comment','Designator','Footprint','Value','Supplier Part','Manufacturer Part'].every(k=>header.includes(k)),
    'ACCEPT_BOM_COLUMNS');
  const out=new Map();
  for(const cells of lines){
    need(cells.length===header.length,'ACCEPT_BOM_ROW');
    const r=Object.fromEntries(header.map((key,i)=>[key,cells[i]]));
    const refs=r.Designator.split(',').map(text);
    need(/^[1-9]\d*$/.test(r.Quantity)&&refs.length===Number(r.Quantity),'ACCEPT_BOM_QUANTITY');
    for(const ref of refs){
      need(ref&&!out.has(ref),'ACCEPT_BOM_DUPLICATE');
      out.set(ref,{ref,comment:r.Comment,value:r.Value,footprint:r.Footprint,
        part:r['Manufacturer Part'],supplier:r['Supplier Part']});
    }
  }
  return out;
}

function packageMatches(footprint,supplierPackage){
  const local=normal(footprint).toUpperCase(),catalog=normal(supplierPackage).toUpperCase();
  if(!local||!catalog)return 'unknown';
  if(local===catalog)return 'same';
  const p=/^(?:[RCL]|LED_?)?(\d{4})(?:[_-]|$)/.exec(local)?.[1];
  const q=/^(?:[RCL]|LED_?)?(\d{4})(?:[_-]|$)/.exec(catalog)?.[1];
  if(p&&q)return p===q?'same':'conflict';
  if(p&&/(?:^|[-_])(TH|DIP)(?:$|[-_])/.test(catalog))return 'conflict';
  return 'unknown';
}

export function comparePart(change,before,actual,bom){
  const {ref}=change;
  const rebound=change.kind==='rebound-passive';
  const from=text(rebound?before.Name:before.Value);
  const to=text(rebound?actual.Name:actual.Value);
  const value=passiveValue(ref,from);
  // A schematic label may append a functional note. Only strip an annotation
  // for an explicit identity repair. Never parse an MPN as a nominal value.
  const label=rebound?to.replace(/\s+[A-Z][A-Z0-9_]{1,24}$/,''):to;
  const next=passiveValue(ref,label);
  const delivered=rebound?bom.comment:bom.value;
  const fitted=packageMatches(bom.footprint,before['Supplier Footprint']);
  const retained=Boolean(change.footprint)&&before.Footprint===actual.Footprint&&actual.Footprint===change.footprint;
  const verified=retained&&text(actual['Supplier Part'])===bom.supplier&&
    text(actual['Manufacturer Part'])===bom.part&&to===delivered;
  const status=!verified?'output_mismatch':fitted==='conflict'?'package_conflict':
    !value||!next?'unproven':value!==next?'value_conflict':'equivalent';
  const candidate=status==='equivalent'&&fitted==='same'&&before['Supplier Part']&&
    before['Manufacturer Part']?before['Supplier Part']:null;
  return {ref,from,to,beforeName:text(before.Name),beforeValue:text(before.Value),sourceSupplier:text(before['Supplier Part']),
    actualSupplier:bom.supplier,actualPart:bom.part,comment:bom.comment,sourcePackage:text(before['Supplier Footprint']),
    footprint:bom.footprint,oldSI:value,newSI:next,packageCheck:fitted,status,candidate};
}

export function bomSummary(doc,electrical,rows){
  const result={listed:rows.size,excluded:[],unassigned:[],differences:[]};
  const refs=new Set();
  for(const c of doc.components){
    const ref=c.designator,b=rows.get(ref),p=electrical.components[c.uniqueId]?.props;
    need(p&&p.Designator===ref&&ref&&!refs.has(ref),'ACCEPT_BOM_INSTANCE');
    refs.add(ref);
    if(!b){
      if(String(p['Add into BOM']).toLowerCase()==='no')result.excluded.push(ref);
      else result.differences.push({ref,field:'missing'});
      continue;
    }
    if(!b.supplier)result.unassigned.push(ref);
    for(const [field,x,y] of [['footprint',b.footprint,p.FootprintName],['supplier',b.supplier,p['Supplier Part']],
      ['part',b.part,p['Manufacturer Part']],['value',b.value,p.Value]]){
      if(text(x)===text(y)||field==='value'&&passiveValue(ref,x)&&passiveValue(ref,x)===passiveValue(ref,y))continue;
      result.differences.push({ref,field,bom:x,pcb:y});
    }
  }
  for(const ref of rows.keys())if(!refs.has(ref))result.differences.push({ref,field:'extra'});
  return result;
}


function socketProof(x,parts,context,doc,bom,electrical){
  const item=context.assembly.find(p=>p.ref===x.ref);
  const entry=parts.find(a=>a.uniqueId===x.uniqueId);
  const socket=electrical.components[x.socketUid];
  need(item&&entry&&entry.designator===x.ref&&entry.allNoConnect&&entry.addIntoPcb===false&&
    entry.device===x.device&&entry.footprint===x.footprint&&item.device===x.device&&
    entry.manufacturer===item.part&&item.part&&entry.supplier===item.supplier&&item.supplier===x.supplier&&
    item.quantity===1&&item.socket===x.socket&&socket?.props.Designator===x.socket&&
    !doc.components.some(c=>c.uniqueId===x.uniqueId||c.designator===x.ref)&&
    !bom.has(x.ref)&&bom.has(x.socket)&&same(x.pins,item.pins)&&
    same(entry.pinNumbers.slice().sort(),x.pins.map(p=>p[0]).sort())&&
    same(Object.keys(socket.pinInfoMap).sort(),entry.pinNumbers.slice().sort())&&
    x.pins.every(([pin,name,net])=>name&&net&&socket.pinInfoMap[pin]?.net===net),'ACCEPT_SOCKET_BINDING');
  return item;
}

const round=n=>Number(n.toFixed(6));
function flexProof(current,edits,physical,automatic){
  const regions=current.identity.viaRegionsMil??[],names=current.identity.surfaceContacts??[];
  if(names.length||edits.length){
    need(!edits.length||names.length===edits.length,'ACCEPT_CONTACT_COUNT');
    const contacts=names.map(ref=>current.components.find(c=>c.ref===ref));
    need(contacts.every(c=>c?.pads.length===1),'ACCEPT_CONTACT_LANDS');
    const lengths=edits.map(x=>{
      const before=Math.max(...x.before[3].slice(1,3))*.0254,after=Math.max(...x.after[3].slice(1,3))*.0254;
      need(after>0&&x.insetMM>0&&Math.abs(before-after-x.insetMM)<.00001,'ACCEPT_CONTACT_LENGTH');
      return {id:x.id,fromMM:round(before),toMM:round(after),insetMM:x.insetMM};
    });
    automatic.push({code:'surface_contacts',refs:names,lengths});
    physical.push({code:'contact_fit',refs:names,lengths,
      check:'按配对连接器图纸和实样核对露铜长度、插入深度、触点覆盖及插拔后导通。'});
  }
  if(regions.length){
    const margins=current.vias.map(([,x,y,,dia])=>Math.max(...regions.map(([a,b,c,d])=>
      Math.min(x-a,y-b,c-x,d-y)-dia/2))*.0254);
    need(margins.every(m=>m>=0),'ACCEPT_VIA_OUTSIDE_STIFFENER');
    const evidence={regions:regions.length,vias:margins.length,
      minMarginMM:margins.length?round(Math.min(...margins)):null};
    automatic.push({code:'stiffener_coverage',...evidence});
    physical.push({code:'stiffener_process',refs:names,...evidence,
      check:'用厂商贴合公差和样片核对补强层厚度、过孔覆盖余量、弯折区及弯折后导通。'});
  }
}

export function parameterReview({doc,conn,bom,pair,logical,electrical,context,review,decision,edge,motion,current}){
  const physical=[],design=[],automatic=[],materials=[],supplements=[],back=[],fingers=[];
  const inventory=new Map(doc.components.map(c=>[c.uniqueId,c]));
  const parts=conn.comparison.assemblyOnly??[];
  for(const x of context.changes){
    const {kind,uniqueId:uid}=x,ref=kind==='align-designator'?x.to:x.ref;
    const part=inventory.get(uid),actual=electrical.components[uid],sch=logical.components[uid];
    if(uid&&kind!=='socketed-part')need(part?.designator===ref&&actual?.props.Designator===ref&&
      sch?.props.Designator===ref,'ACCEPT_INSTANCE');
    switch(kind){
      case 'schematic-device':
      case 'rebound-passive':{
        const old=context.prior.components[x.oldUid??uid]?.props;
        need(old&&old.Device===x.old&&actual.props.Device===x.device&&sch.props.Device===x.device&&
          text(old['Supplier Part'])===text(x.oldSupplier)&&bom.has(ref),'ACCEPT_MATERIAL_SOURCE');
        const result=comparePart(x,old,actual.props,bom.get(ref));
        need(result.status!=='output_mismatch','ACCEPT_MATERIAL_MISMATCH');
        const nets=[...new Set(Object.values(actual.pinInfoMap).map(p=>p.net).filter(Boolean))];
        for(const f of x.flags??[]){
          need(f.net&&actual.pinInfoMap[f.pin]?.net===f.net&&sch.pinInfoMap[f.pin]?.net===f.net,
            'ACCEPT_FLAG_BINDING');
          automatic.push({code:'global_net',ref,pin:f.pin,net:f.net,flag:f.flag});
        }
        materials.push({...result,nets});
        if(result.status==='equivalent')automatic.push({code:'nominal_equal',ref,value:result.newSI});
        else design.push({code:result.status,refs:[ref],comparison:result,nets,
          check:result.status==='package_conflict'?'按所需容量或功能及实际焊盘选定匹配的封装和料号，原料号不可直接沿用。':
            result.status==='value_conflict'?'依据目标工况、原理图及器件规格核定标称值，若需改变现值则重新设计并复验。':
            '核对功能规格和明确的料号。封装相同不足以证实器件性能。'});
        break;
      }
      case 'socketed-part':{
        const item=socketProof(x,parts,context,doc,bom,electrical);
        supplements.push(item);
        automatic.push({code:'assembly_supplement',ref,socket:x.socket,pins:item.pins});
        physical.push({code:'socket_fit',refs:[ref,x.socket],part:item.part,
          check:'按实物核对器件与插座的 1 脚方向、插入配合及安装净高。'});
        break;
      }
      case 'back-passive':
        need(x.after===2&&part.layer===x.after&&actual.props.Footprint===x.footprint,'ACCEPT_SIDE');
        back.push(ref);
        break;
      case 'schematic-counterpart':{
        // A previously PCB-only device acquires a new UID on schematic binding.
        const prior=Object.values(context.prior.components).filter(c=>c.props.Designator===ref&&
          c.props.Device===x.device&&c.props.Footprint===x.footprint);
        need(prior.length===1&&same(Object.keys(prior[0].pinInfoMap).sort(),Object.keys(x.pins).sort())&&
          actual.props.Device===x.device&&same(Object.keys(actual.pinInfoMap).sort(),Object.keys(x.pins).sort())&&
          Object.entries(x.pins).every(([p,net])=>net&&actual.pinInfoMap[p].net===net&&
            sch.pinInfoMap[p]?.net===net&&prior[0].pinInfoMap[p]?.net===net),
          'ACCEPT_SCHEMATIC_MAP');
        automatic.push({code:kind,ref,pins:x.pins});
        break;
      }
      case 'mounting-hole-hypothesis':{
        const holes=review.mechanical.assembly.holes.filter(h=>h.ref===ref);
        const h=holes[0];
        need(holes.length===1&&h.gapMM>=h.requiredMM&&h.requiredMM>=x.requiredMM&&
          Math.hypot(h.xMil-x.afterMil[0],h.yMil-x.afterMil[1])<=.001&&
          Math.abs(h.diameterMM-x.diameterMM)<.00001,'ACCEPT_MOUNT');
        automatic.push({code:kind,ref,moveMM:x.moveMM,gapMM:h.gapMM,requiredMM:h.requiredMM});
        physical.push({code:'mount_fit',refs:[ref],moveMM:x.moveMM,gapMM:h.gapMM,
          check:'用机壳图或装配实样核对孔心、紧固件公差和边缘余量。'});
        break;
      }
      case 'align-designator':
        need(actual.props.Footprint===x.footprint,'ACCEPT_ALIGNED_PACKAGE');
        automatic.push({code:kind,ref,from:x.from});
        break;
      case 'pcb-only-disabled-property':
        need(!Object.hasOwn(actual.props,x.field),'ACCEPT_PROPERTY');
        automatic.push({code:kind,ref,field:x.field});
        break;
      case 'unassigned-land':
        need(x.net===''&&actual.pinInfoMap[x.pin]?.net===''&&sch.pinInfoMap[x.pin]?.net===''&&
          part.pins.some(p=>p.number===x.pin&&p.net===''),'ACCEPT_NC_NET');
        automatic.push({code:kind,ref,pin:x.pin,explicitNC:Boolean(x.explicitNC)});
        break;
      case 'local-footprint':
        need(actual.props.Footprint===x.local&&sch.props.Footprint===x.source,'ACCEPT_LOCAL_FOOTPRINT');
        automatic.push({code:kind,ref,kept:x.kept,offsetMil:x.maxOffsetMil});
        break;
      case 'wire-segment-format':
        need(x.segments.length&&x.segments.every(s=>s.length===4&&s.every(Number.isFinite)),
          'ACCEPT_WIRE_SHAPE');
        automatic.push({code:kind,id:x.id,segments:x.segments.length});
        break;
      case 'outline-end':
        need(x.distanceMM>=0&&x.distanceMM<=.002,'ACCEPT_GAP_TOO_LARGE');
        automatic.push({code:kind,id:x.id,distanceMM:x.distanceMM});
        break;
      case 'contact-inset':fingers.push(x);break;
      default:need(false,'ACCEPT_UNSUPPORTED_CHANGE');
    }
  }
  need(supplements.length===parts.length&&supplements.length===(context.assembly??[]).length&&
    new Set(supplements.map(x=>x.ref)).size===parts.length,'ACCEPT_ASSEMBLY_MISSING');
  if(back.length){
    automatic.push({code:'backside',refs:back});
    physical.push({code:'backside_fit',refs:back,check:'按实装高度和装配工艺核对背面净空、干涉及双面焊接条件。'});
  }
  for(const m of pair.models){
    const part=inventory.get(m.uid);
    need(part?.designator===m.ref&&part.footprint?.uuid===m.pcb&&
      m.pcb.startsWith(doc.documentUuid+'_')&&part.pins.length>0,'ACCEPT_LOCAL_IDENTITY');
    automatic.push({code:'retained_local',ref:m.ref,pins:part.pins.length,pcb:m.pcb,schematic:m.schematic});
  }
  if(motion){
    const part=inventory.get(motion.uniqueId);
    need(part?.id===motion.id&&part.designator===motion.ref&&same([part.x,part.y],motion.after),'ACCEPT_MOTION');
    automatic.push({code:'mechanical_move',ref:motion.ref,moveMM:decision.movedMM,gapMM:decision.minGapMM});
    physical.push({code:'connector_fit',refs:[motion.ref],moveMM:decision.movedMM,minGapMM:decision.minGapMM,
      check:'用配对件确认插拔空间、引脚与邻件焊点、净高及负载下的连接可靠性。'});
  }
  if(edge){
    const contacts=review.mechanical.castellations.contacts;
    automatic.push({code:'scoped_edge',count:contacts.length,exceptions:decision.localExceptions,
      controlErrors:decision.controlErrors,scope:contacts.map(c=>c.land)});
    physical.push({code:'plated_edge',refs:contacts.map(c=>c.land),
      exceptions:contacts.filter(c=>c.flags.length),check:'请板厂按加工图核实圆角位置的铣切能力、成品板厚及孔壁镀层，样板检查孔壁与毛刺。'});
  }
  flexProof(current,fingers,physical,automatic);
  return {automatic,materials,supplements,design,physical};
}
