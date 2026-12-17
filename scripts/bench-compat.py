"""Scoped V2 proposals. Never rewrite a native database or an input archive."""
import json
import math
import re
from collections import Counter
from hashlib import sha256
from io import BytesIO
from pathlib import PurePosixPath
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

MIL=.0254


def need(ok,code):
    if not ok:
        raise ValueError(code)


def rows(payload):
    return [json.loads(line) for line in payload.decode("utf-8-sig").splitlines() if line.strip()]


def encode(value):
    return json.dumps(value,ensure_ascii=False,separators=(",",":"),allow_nan=False).encode()


def only(values,code):
    items=list(values)
    need(len(items)==1,code)
    return items[0]


def attr(pcb,obj,name):
    return only((r[8] for r in pcb if r[0]=="ATTR" and r[3]==obj and r[7]==name),"AMBIGUOUS_ATTRIBUTE")


def splice(payload,replace,insert):
    # A blank line separates model and PCB documents. Preserve all original
    # delimiters and all unmodified records byte for byte, including CRLF.
    lines=payload.splitlines(keepends=True)
    index=[n for n,v in enumerate(lines) if v.strip()]
    need(not set(replace).intersection(insert),"EDIT_OVERLAP")
    for i,v in replace.items():
        old=lines[index[i]]
        lines[index[i]]=encode(v)+old[len(old.rstrip(b"\r\n")):]
    for i,v in insert.items():
        j=index[i]
        sep=b"\r\n" if lines[j].endswith(b"\r\n") else b"\n"
        lines[j]=b"".join(encode(a)+sep for a in v)+lines[j]
    result=b"".join(lines)
    parts=lambda raw:[v[1] for v in rows(raw) if v[0]=="DOCTYPE"]
    need(parts(result)==parts(payload),"DOCUMENT_BOUNDARY_CHANGED")
    return result


def new_id(existing,prefix):
    n=max([int(k[len(prefix):]) for k in existing if re.fullmatch(prefix+r"[0-9]+",k)]+[0])+1
    key=prefix+str(n)
    existing.add(key)
    return key


def pad_signature(p):
    return encode(p[:1]+p[2:])


def restore_lands(z,pcb,begin,parts,doc,symbol,changes):
    """Copy only truly absent unassigned SMDs from a proven ancestor."""
    obj=doc["id"]
    current=attr(parts,obj,"Footprint")
    ancestor=symbol["props"]["Footprint"]
    need(doc["footprint"]["uuid"]==current and current!=ancestor and
         attr(parts,obj,"Device")==symbol["props"]["Device"],"UNPROVEN_LAND_SOURCE")
    need(sum(1 for v in parts if v[0]=="ATTR" and v[7]=="Footprint" and v[8]==current)==1,
         "SHARED_LOCAL_FOOTPRINT")
    first=only((i for i,t in enumerate(pcb[:begin]) if t[0]=="HEAD" and t[1].get("uuid")==current),
               "EMBEDDED_MODEL_REQUIRED")
    end=next(i for i in range(first+1,len(pcb)) if pcb[i][0]=="DOCTYPE")
    model=pcb[first:end]
    need(pcb[first-1][:2]==["DOCTYPE","FOOTPRINT"] and model[0][1].get("source","").split("|")[0]==ancestor
         and re.fullmatch(r"[0-9a-fA-F]{8,64}",ancestor),"UNPROVEN_MODEL_PARENT")
    library=rows(z.read("FOOTPRINT/"+ancestor+".efoo"))
    need([p[1] for p in library if p[0]=="DOCTYPE"]==["FOOTPRINT"] and
         only((p[1] for p in library if p[0]=="HEAD"),"MODEL_HEAD")["uuid"]==ancestor,
         "WRONG_MODEL")
    origin=lambda x:only((p[1:3] for p in x if p[0]=="CANVAS"),"MODEL_ORIGIN")
    need(origin(model)==origin(library),"MODEL_ORIGIN_CHANGED")
    local=[p for p in model if p[0]=="PAD"]
    catalog=[p for p in library if p[0]=="PAD"]
    local_nums={str(t[5]) for t in local}
    missing=set(symbol["pinInfoMap"])-local_nums
    need(missing and len(missing)<=32 and local_nums.issubset(symbol["pinInfoMap"]),"NO_SAFE_MISSING_LANDS")
    # Repeated active pads are expected in custom land patterns. Each of the
    # original, retained pads must have an exact geometry match in the override.
    keep=Counter(pad_signature(p) for p in local)
    same=Counter(pad_signature(p) for p in catalog if str(p[5]) not in missing)
    need(not (same-keep) and len(same)>=2,"PAD_TEMPLATE_CHANGED")
    existing=[p for p in parts if p[0]=="PAD_NET" and p[1]==obj]
    need(Counter((r[4],str(r[2])) for r in existing)==Counter((r[1],str(r[5])) for r in local)
         and all((r[3] or "")==symbol["pinInfoMap"][str(r[2])]["net"] for r in existing),
         "EXISTING_MAPPING_CHANGED")
    ids={str(v[1]) for v in pcb if len(v)>1}
    pads=[];nets=[]
    for number in sorted(missing):
        pin=symbol["pinInfoMap"][number]
        row=only((r for r in catalog if str(r[5])==number),"MISSING_OR_REPEATED_LIBRARY_LAND")
        need(pin["number"]==number and pin["net"]=="" and row[3]=="" and row[4] in (1,2) and
             row[2] in (0,"0") and row[10][0] in ("RECT","ELLIPSE","OVAL") and
             row[10][1]>0 and row[10][2]>0,"NOT_UNASSIGNED_SMD")
        need(any(r[4]==row[4] and r[8:]==row[8:] for r in local),"UNSUPPORTED_NEW_LAND_GEOMETRY")
        fresh=row[:]
        fresh[1]=new_id(ids,"e")
        pads.append(fresh)
        nets.append(["PAD_NET",obj,number,"",fresh[1],0])
        changes.append(dict(kind="unassigned-land",ref=doc["designator"],pin=number,name=pin.get("name"),
                            uniqueId=doc["uniqueId"],source=ancestor,sourcePad=row[1],added=fresh[1],
                            centerMil=row[6:8],shape=row[10],net=""))
    insertAt=max(i for i in range(first,end) if pcb[i][0]=="PAD")
    netAt=max(i for i in range(begin,len(pcb)) if pcb[i][0]=="PAD_NET" and pcb[i][1]==obj)
    return {insertAt:pads,netAt:nets}


def add_connector(z,conf,pcb,sheet,doc,changes,logical):
    """Propose a schematic counterpart using the observed board's complete map."""
    ref=doc["designator"];obj=doc["id"]
    need(not doc.get("uniqueId") and doc["layer"] in (1,2) and re.fullmatch(r"[A-Za-z][\w.-]{0,49}",ref)
         and not any(c["props"].get("Designator","").casefold()==ref.casefold() for c in logical.values()),
         "AMBIGUOUS_SCHEMATIC_ID")
    device=attr(pcb,obj,"Device");footprint=attr(pcb,obj,"Footprint")
    info=conf["devices"][device]["attributes"]
    need(info["Footprint"]==footprint==doc["footprint"]["uuid"] and
         info.get("Supplier Part") and info["Supplier Part"]==doc["supplierId"] and
         info.get("Manufacturer Part")==doc.get("manufacturerPart") and
         info.get("Convert to PCB")=="yes","CONNECTOR_LIBRARY_BINDING")
    sym=info["Symbol"]
    need(re.fullmatch(r"[0-9a-fA-F]{8,64}",sym),"SYMBOL_ID")
    symbol=rows(z.read("SYMBOL/"+sym+".esym"))
    part=only((t[1] for t in symbol if t[0]=="PART"),"SINGLE_PART_REQUIRED")
    pins=[p for p in symbol if p[0]=="PIN"]
    numbers={p[2]:p[4] for p in symbol if p[0]=="ATTR" and p[3]=="NUMBER"}
    need(2<=len(pins)<=16 and len(numbers)==len(pins) and len(set(numbers.values()))==len(pins)
         and len({p[4] for p in pins})==1 and all(p[7]==0 for p in pins) and
         all(b-a>=10 for a,b in zip(sorted(p[5] for p in pins),sorted(p[5] for p in pins)[1:])),
         "SINGLE_COLUMN_HEADER_REQUIRED")
    pin_map={p["number"]:p["net"] for p in doc["pins"]}
    netnames={p["net"] for c in logical.values() for p in c["pinInfoMap"].values() if p["net"]}
    need(len(pin_map)==len(doc["pins"]) and set(pin_map)==set(numbers.values()) and
         sorted(pin_map.items())==sorted((r[2],r[3]) for r in pcb if r[0]=="PAD_NET" and r[1]==obj)
         and all(n in netnames and len(n)<=32 and not re.search(r"[\r\n]",n) for n in pin_map.values()),
         "HEADER_NOT_FULLY_WITNESSED")
    # Place a separate labelled cluster below the existing schematic. No old
    # wire or symbol is moved. An ambiguous sheet or a lack of space blocks it.
    font=next((r[1] for r in sheet if r[0]=="FONTSTYLE"),None)
    style=next((r[1] for r in sheet if r[0]=="LINESTYLE"),None)
    xy=[p[3:5] for p in sheet if p[0]=="COMPONENT" and (p[3] or p[4])]
    for w in sheet:
        if w[0]=="WIRE":
            for pts in w[2]:
                xy.extend(zip(pts[::2],pts[1::2]))
    need(xy and style and font,"SCHEMATIC_CONTEXT")
    x=max(220,math.floor(min(a for a,b in xy)/10)*10-80)
    y=math.floor((min(b for a,b in xy)-70-max(p[5] for p in pins))/10)*10
    need(y+min(p[5] for p in pins)>100 and x<=max(a for a,b in xy),
         "SCHEMATIC_NO_CLEAR_REGION")
    ids={v[1] for v in sheet if len(v)>1 and isinstance(v[1],str)}
    key=new_id(ids,"e")
    uid=new_id(set(logical)|{t[4] for t in sheet if t[0]=="ATTR" and t[3]=="Unique ID"},"gge")
    new=[["COMPONENT",key,part,x,y,0,0,{},0]]
    props=[("Device",device),("Symbol",sym),("Footprint",None),("Name","={Manufacturer Part}"),
           ("Designator",ref),("Reuse Block",""),("Group ID",""),("Channel ID",""),("Unique ID",uid)]
    for j,(field,value) in enumerate(props):
        shown=j in (3,4)
        new.append(["ATTR",new_id(ids,"e"),key,field,value,0,int(shown),x+15 if shown else None,
                    y+(10 if j==4 else 0) if shown else None,0,font,0])
    for pin in pins:
        number=numbers[pin[1]];wire=new_id(ids,"w")
        a=x+pin[4];b=y+pin[5];net=pin_map[number]
        new.extend([["WIRE",wire,[[a,b,a-32,b]],style,0],
                    ["ATTR",new_id(ids,"e"),wire,"NET",net,0,1,a-32,b,0,font,0]])
    i=only((i for i,t in enumerate(pcb) if t[0]=="COMPONENT" and t[1]==obj),"BOARD_COMPONENT")
    updated=pcb[i][:]
    need(updated[2] in (0,"0") and updated[7].get("Unique ID")=="" and not updated[7].get("Channel ID"),
         "HEADER_LOCKED_OR_BOUND")
    updated[7]={**updated[7],"Unique ID":uid,"Channel ID":"$1"+key}
    changes.append(dict(kind="schematic-counterpart",ref=ref,uniqueId=uid,device=device,
                        symbol=sym,footprint=footprint,pins=pin_map,channel=updated[7]["Channel ID"],at=[x,y]))
    return {i:updated},new


def remove_orphan_flag(pcb,sheet,comp,sch,net,doc,changes):
    i=only((i for i,v in enumerate(pcb) if v[0]=="COMPONENT" and v[1]==doc["id"]),"PCB_ID")
    old=pcb[i]
    uid=doc["uniqueId"]
    symbol=only((r[2] for r in sheet if r[0]=="ATTR" and r[3]=="Unique ID" and r[4]==uid),"SYMBOL_ID")
    key="Standardization Check"
    need(old[2] in (0,"0") and old[7].get("Unique ID")==uid and old[7].get(key)=="false" and
         key not in sch["props"] and net["props"].get(key)=="false" and
         not any(v[0]=="ATTR" and v[2]==symbol and v[3]==key for v in sheet) and
         sch["props"]["Footprint"]==net["props"]["Footprint"]==attr(pcb,old[1],"Footprint") and
         sch["props"]["Device"]==net["props"]["Device"]==attr(pcb,old[1],"Device") and
         key not in comp["devices"][sch["props"]["Device"]]["attributes"] and
         {n:p["net"] for n,p in sch["pinInfoMap"].items()}=={n:p["net"] for n,p in net["pinInfoMap"].items()},
         "FLAG_NOT_PROVEN_ORPHAN")
    new=old[:]
    new[7]={k:v for k,v in old[7].items() if k!=key}
    changes.append(dict(kind="pcb-only-disabled-property",ref=doc["designator"],uniqueId=uid,field=key,
                        previous="false",action="remove-override"))
    return {i:new}


def suggest_shift(pcb,begin,geo,options,changes):
    # Explicit hypothesis on one annulus-free non-netted, unlocked round
    # standalone primitive. No change to board outline or component anchors.
    holes=geo["mechanicalHoles"]
    rules=geo["edgeRulesMM"]
    h=only((h for h in holes if h["ref"]==options["ref"]),"UNKNOWN_HOLE")
    need(h["plated"] and not h["crossesOutline"] and rules and "through" in rules and "hole" in rules
         and not geo["radius"],"NOT_SIMPLE_BORE")
    i=only((i for i,p in enumerate(pcb) if i>begin and p[0]=="PAD" and p[2] in (0,"0") and
            not p[3] and p[4]==12 and math.dist(p[6:8],[h["xMil"],h["yMil"]])<.001),"BORE_NOT_UNIQUE")
    old=pcb[i]
    need(old[9][0]=="ROUND" and old[10][0]=="ELLIPSE" and
         max(abs(v* MIL-h["diameterMM"]) for v in old[9][1:3]+old[10][1:3])<.0001 and
         h["ref"]+"."+h["number"] in geo["holesWithoutAnnulus"],"NOT_BARE_HOLE")
    expected=max(rules["through"],rules["hole"])
    delta=expected-h["gapMM"]
    need(delta>1e-7,"NO_EDGE_VIOLATION")
    step=math.ceil(delta/MIL-1e-7)
    need(step*MIL<=options["maxMM"],"MECHANICAL_SHIFT_LIMIT")
    x,y=old[6:8];a,b,c,d=geo["bounds"]
    distances=sorted([(x-a,1,0),(c-x,-1,0),(y-b,0,1),(d-y,0,-1)])
    dist,dx,dy=distances[0]
    need(dist>0 and distances[1][0]>dist+step and abs(dist*MIL-h["diameterMM"]/2-h["gapMM"])<.0001,
         "BORE_EDGE_AMBIGUOUS")
    need(min(x+step*dx-a,c-x-step*dx,y+step*dy-b,d-y-step*dy)*MIL-h["diameterMM"]/2>=expected-1e-7,
         "BORE_SHIFT_WOULD_COLLIDE")
    new=old[:];new[6]+=step*dx;new[7]+=step*dy
    changes.append(dict(kind="mounting-hole-hypothesis",ref=h["ref"],id=old[1],beforeMil=[x,y],
                        afterMil=new[6:8],moveMM=step*MIL,diameterMM=h["diameterMM"],
                        priorGapMM=h["gapMM"],requiredMM=expected,requiresMechanicalApproval=True))
    return {i:new}


def unwrap_segments(payload,records,changes):
    """Recover the V2 flat segment list, without inferring any electrical data."""
    wires=[(i,r)for i,r in enumerate(records) if r and r[0]=="WIRE"]
    need(0<len(wires)<=2000 and len({r[1] for _,r in wires})==len(wires),"WIRE_SET")
    replace={}
    for i,r in wires:
        need(len(r)==5 and r[4]==0 and type(r[2])==list and 0<len(r[2])<=512,"WIRE_SCOPE")
        name=only((a[4] for a in records if a[:1]==["ATTR"]and a[2:4]==[r[1],"NET"]),"WIRE_LABEL")
        need(type(name)==str and name.strip(),"WIRE_LABEL")
        parts=[]
        for wrapped in r[2]:
            need(type(wrapped)==list and len(wrapped)==1 and type(wrapped[0])==list and
                 len(wrapped[0])==4 and all(type(v) in (int,float) and math.isfinite(v) for v in wrapped[0])
                 and wrapped[0][:2]!=wrapped[0][2:],"WIRE_SEGMENT_SHAPE")
            parts.append(wrapped[0])
        replace[i]=r[:2]+[parts]+r[3:]
        changes.append(dict(kind="wire-segment-format",id=r[1],net=name,segments=parts))
    return splice(payload,replace,{})


def socketed_part(z,sheet,logical,electrical,scope,changes):
    """Qualify one explicitly designated plug-in IC without losing the BOM part."""
    part,holder=scope["part"],scope["socket"]
    get=lambda ref:only(((k,t)for k,t in logical.items() if t["props"]["Designator"]==ref),"SOCKET_REFERENCE")
    uid,chip=get(part);sid,socket=get(holder)
    cp,sp=chip["props"],socket["props"]
    need(uid!=sid and set(logical)-set(electrical)=={uid} and sid in electrical and
         cp.get("Convert to PCB")=="yes" and cp.get("Add into BOM")=="yes" and
         cp.get("Supplier Part") and sp.get("Supplier Part") and cp.get("Supplier Footprint") and
         cp["Supplier Footprint"]==sp.get("Supplier Footprint") and cp["Device"]!=sp["Device"] and
         re.match(r"^(SK|XS|SOCKET|J)[0-9]+$",holder,re.I),"SOCKET_DEVICE_UNPROVEN")
    pins=chip["pinInfoMap"];wired=socket["pinInfoMap"];pads=electrical[sid]["pinInfoMap"]
    need(4<=len(pins)<=64 and len(pins)%2==0 and set(pins)==set(wired)==set(pads)
         and all(pin.get("net")=="" for pin in pins.values()),"SOCKET_ACTIVE_OR_MISSING_PIN")
    mapping=[]
    for n,pin in pins.items():
        name=pin["name"];net=wired[n]["net"]
        # A trailing plus on a conventional positive supply may be implicit.
        need(n==pin["number"]==wired[n]["number"]==pads[n]["number"] and net and net==pads[n]["net"] and
             (name==net or name in ("VCC+","VDD+") and net==name[:-1]),"SOCKET_PIN_MISMATCH")
        mapping.append([n,name,net])
    def coords(props):
        key=props["Footprint"]
        need(re.fullmatch("[a-fA-F0-9]{32,64}",key) is not None,"SOCKET_MODEL")
        lands=[o for o in rows(z.read("FOOTPRINT/"+key+".efoo")) if o and o[0]=="PAD"]
        need(len(lands)==len(pins) and all(x[4]==12 and x[9] for x in lands)
             and {str(x[5]) for x in lands}==set(pins),"SOCKET_FOOTPRINT")
        return {str(x[5]):(x[6],x[7]) for x in lands}
    a,b=coords(cp),coords(sp)
    offset=lambda q,k:tuple(x-y for x,y in zip(q[k],q["1"]))
    need("1" in a and max(math.dist(offset(a,i),offset(b,i))for i in a)<=.1,"SOCKET_PATTERN_MISMATCH")
    obj=only([x[2] for x in sheet if x[0]=="ATTR" and x[3:5]==["Unique ID",uid]],"SOCKET_PART")
    attrs=[x for x in sheet if x[0]=="ATTR" and x[2]==obj]
    need(all([o[4]for o in attrs if o[3]==k]==[cp[k]]for k in ("Designator","Device","Symbol"))
         and not any(t[3] in ("Convert to PCB","Add into BOM") for t in attrs),"SOCKET_PROPERTY")
    ids={t[1] for t in sheet if len(t)>1 and isinstance(t[1],str)}
    style=only((x[10] for x in attrs if x[3]=="Unique ID"),"SOCKET_STYLE")
    changes.append(dict(kind="socketed-part",ref=part,uniqueId=uid,device=cp["Device"],socket=holder,
                  socketUid=sid,footprint=cp["Footprint"],supplier=cp["Supplier Part"],pins=mapping,
                  retainBom=True,requiresAssemblyReview=True))
    return [["ATTR",new_id(ids,"e"),obj,"Convert to PCB","no",0,0,None,None,0,style,0]]


def schematic_devices(pcb,begin,sheet,doc,config,logical,electrical,changes):
    """Restore only the schematic's local device reference in a disposable V2 copy."""
    replace={}
    need(set(logical)==set(electrical)=={c["uniqueId"] for c in doc["components"]},"DEVICE_PART_SET")
    for c in doc["components"]:
        uid=c["uniqueId"]
        l,r=logical[uid],electrical[uid]
        a,b=l["props"],r["props"]
        old,new=b.get("Device"),a.get("Device")
        if old==new:
            continue
        ref=c["designator"];obj=c["id"]
        need(c["primitiveLock"] is False and a["Designator"]==b["Designator"]==ref and
             a["Footprint"]==b["Footprint"]==c["footprint"]["uuid"] and
             old and new and old in config["devices"] and new in config["devices"],"DEVICE_MODEL_CONFLICT")
        part=only([x for x in pcb[begin:] if x[0]=="COMPONENT" and x[7].get("Unique ID")==uid],"DEVICE_ID")
        sym=only([x[2] for x in sheet if x[0]=="ATTR" and x[3:5]==["Unique ID",uid]],"DEVICE_SYMBOL")
        values=lambda name:[x[4] for x in sheet if x[0]=="ATTR" and x[2:4]==[sym,name]]
        footprint=values("Footprint") or [config["devices"][new]["attributes"].get("Footprint")]
        need(part[1]==obj and part[2] in (0,"0") and values("Designator")==[ref] and values("Device")==[new]
             and footprint==[a["Footprint"]] and attr(pcb[begin:],obj,"Footprint")==a["Footprint"] and
             attr(pcb[begin:],obj,"Designator")==ref,"DEVICE_ARCHIVE_IDENTITY")
        nets=lambda d:sorted((n,v["net"]) for n,v in d["pinInfoMap"].items() if n==v["number"])
        actual=sorted((str(x[2]),x[3] or "") for x in pcb[begin:] if x[0]=="PAD_NET" and x[1]==obj)
        need(actual and actual==nets(l)==nets(r) and len(actual)==len(l["pinInfoMap"])==len(r["pinInfoMap"])
             and len(set(n for n,_ in actual))==len(actual),"DEVICE_PIN_SET")
        i=only((i for i,x in enumerate(pcb) if i>=begin and x[0]=="ATTR" and x[3]==obj and x[7]=="Device"),"DEVICE_PROPERTY")
        need(pcb[i][8]==old and pcb[i][2] in (0,"0"),"DEVICE_PROPERTY_LOCK")
        replace[i]=pcb[i][:8]+[new]+pcb[i][9:]
        default=config["devices"][new]["attributes"].get("Value")
        value=a.get("Value")
        if value!=default:
            need(isinstance(value,str) and 0<len(value)<=120 and "Value" not in part[7] and
                 not any(x[0]=="ATTR" and x[3]==obj and x[7]=="Value" for x in pcb[begin:]),"DEVICE_VALUE_OVERRIDE")
            j=pcb.index(part)
            replace[j]=part[:7]+[{**part[7],"Value":value}]+part[8:]
        changes.append(dict(kind="schematic-device",ref=ref,uniqueId=uid,old=old,device=new,footprint=a["Footprint"],
                     oldValue=b.get("Value"),value=value,oldSupplier=b.get("Supplier Part"),supplier=a.get("Supplier Part"),
                     manufacturer=a.get("Manufacturer Part"),pins=actual,requiresBomReview=True))
    return replace


def flagged_pin(z,sheet,part,pin,net,ids):
    """A co-located single-pin global symbol is evidence, not a PCB net guess."""
    def value(obj,key):
        return only((r[4] for r in sheet if r[0]=="ATTR" and r[2:4]==[obj,key]),"FLAG_ATTRIBUTE")
    def position(c,number,symbol_type):
        model=value(c[1],"Symbol")
        need(re.fullmatch("[a-fA-F0-9]{8,64}",model) and c[5] in (0,90,180,270) and c[6:]==[0,{},0],
             "FLAG_POSE")
        records=rows(z.read("SYMBOL/"+model+".esym"))
        head=only((r[1] for r in records if r and r[0]=="HEAD"),"FLAG_HEAD")
        need(head["symbolType"]==symbol_type and
             only((r[1] for r in records if r and r[0]=="PART"),"FLAG_PART")==c[2],"FLAG_MODEL")
        pins=[r for r in records if r and r[0]=="PIN"]
        if number is None:
            p=only(pins,"FLAG_SINGLE_PIN")
        else:
            need(len(pins)==2,"FLAG_PASSIVE")
            pid=only((r[2] for r in records if r[:1]==["ATTR"] and r[3:5]==["NUMBER",number]),"FLAG_PIN")
            p=only((r for r in pins if r[1]==pid),"FLAG_PIN")
        need(not any(r[:1]==["ATTR"] and r[2]==c[1]+p[1] and
                     re.search(r"no.?connect|^nc$",r[3],re.I) for r in sheet),"FLAG_EXPLICIT_NC")
        x,y=p[4]-head["originX"],p[5]-head["originY"]
        for _ in range(c[5]//90):
            x,y=-y,x
        return [c[3]+x,c[4]+y]
    start=position(part,pin,2)
    labels={r[2]:r[4] for r in sheet if r[0]=="ATTR" and r[3]=="Global Net Name"}
    flags=[(c,position(c,None,18)) for c in sheet if c[0]=="COMPONENT" and c[1] in labels]
    flag=only((c for c,p in flags if p==start),"FLAG_NOT_COINCIDENT")
    need(value(flag[1],"Global Net Name")==value(flag[1],"Name")==net and net and
         not any(r[0]=="ATTR" and r[2] in (part[1],flag[1]) and
                 re.search(r"no.?connect|^nc$",r[3],re.I) for r in sheet),"FLAG_NET_CONFLICT")
    dx,dy=start[0]-part[3],start[1]-part[4]
    need((dx==0)!=(dy==0) and abs(dx+dy)>=10,"FLAG_DIRECTION")
    end=[start[0]+5*((dx>0)-(dx<0)),start[1]+5*((dy>0)-(dy<0))]
    def intersects(a,b):
        return all(max(min(u,v),min(i,j))<=min(max(u,v),max(i,j)) for u,v,i,j in zip(start,end,a,b))
    need(not any(intersects(p,p) for c,p in flags if c!=flag),"FLAG_OVERLAP")
    wires=[r for r in sheet if r[0]=="WIRE"]
    for w in wires:
        need(all(len(t)==4 and all(type(v) in (int,float) for v in t) and
                 not intersects(t[:2],t[2:]) for t in w[2]),"FLAG_WIRE_OVERLAP")
    witness=only((r for r in sheet if r[0]=="ATTR" and r[3:5]==["NET",net] and
                  any(w[1]==r[2] for w in wires)),"FLAG_WIRE_WITNESS")
    wire=new_id(ids,"w")
    style=next(w[3] for w in wires if w[1]==witness[2])
    return dict(pin=pin,net=net,symbol=part[1],flag=flag[1],start=start,end=end,wire=wire),[
        ["WIRE",wire,[start+end],style,0],
        ["ATTR",new_id(ids,"e"),wire,"NET",net,0,0,*end,0,*witness[10:]]]


def reconcile_passives(z,pcb,begin,sheet,doc,config,logical,electrical,changes):
    """Resolve detached, two-pin R/C identities against the schematic, with BOM review."""
    missing=set(logical)-set(electrical)
    surplus=set(electrical)-set(logical)
    need(0<len(missing)==len(surplus)<=32 and all(re.fullmatch(r"\$[1-9]\d*",x) for x in surplus),
         "DETACHED_PASSIVES_REQUIRED")
    ids={r[1] for r in sheet if len(r)>1 and isinstance(r[1],str)}
    refs=lambda d:[v["props"]["Designator"] for v in d.values()]
    need(len(set(refs(logical)))==len(logical) and sorted(refs(logical))==sorted(refs(electrical)) and
         set(electrical)=={v["uniqueId"] for v in doc["components"]},"DETACHED_SET")
    replace={};extra=[]
    for uid in sorted(missing):
        l=logical[uid];a=l["props"];ref=a["Designator"]
        old=only((v for v in surplus if electrical[v]["props"]["Designator"]==ref),"DETACHED_MATCH")
        r=electrical[old];b=r["props"]
        native=only((p for p in doc["components"] if p["uniqueId"]==old),"DETACHED_NATIVE")
        obj=native["id"];fp=a["Footprint"];device=a["Device"]
        need(re.fullmatch(r"[RC][1-9]\d*",ref) and uid and native["primitiveLock"] is False and
             fp==b["Footprint"]==native["footprint"]["uuid"]==attr(pcb[begin:],obj,"Footprint") and
             device in config["devices"] and b["Device"] in config["devices"] and
             b["Device"]==attr(pcb[begin:],obj,"Device") and a.get("Supplier Part") and
             a.get("Manufacturer Part") and a["Unique ID"]==uid and b["Unique ID"]==old and
             attr(pcb[begin:],obj,"Designator")==native["designator"]==ref,"DETACHED_MODEL")
        sid=only((r[2] for r in sheet if r[0]=="ATTR" and r[3:5]==["Unique ID",uid]),"DETACHED_ID")
        sym=only((r for r in sheet if r[:2]==["COMPONENT",sid]),"DETACHED_SYMBOL")
        for field in ("Symbol","Footprint","Device","Name","Designator","Supplier Part","Manufacturer Part"):
            need(only((v[4] for v in sheet if v[0]=="ATTR" and v[2:4]==[sid,field]),"DETACHED_PROPERTY")
                 ==a[field],"DETACHED_ATTRIBUTE")
        pins=l["pinInfoMap"];pads=r["pinInfoMap"]
        need(set(pins)==set(pads)=={"1","2"} and all(pins[i]["number"]==pads[i]["number"]==i and
             pads[i]["net"] for i in pins) and len({v["net"] for v in pads.values()})==2,"DETACHED_PINS")
        actual=sorted((str(v[2]),v[3]) for v in pcb[begin:] if v[:2]==["PAD_NET",obj] and (v[2] or v[3]))
        need(actual==sorted((i,v["net"]) for i,v in pads.items()),"DETACHED_PAD_NET")
        flags=[]
        for i,v in pins.items():
            if not v["net"]:
                proof,append=flagged_pin(z,sheet,sym,i,pads[i]["net"],ids)
                flags.append(proof);extra.extend(append)
            else:
                need(v["net"]==pads[i]["net"],"DETACHED_ACTIVE_NET_CONFLICT")
        need(len(flags)<=1,"DETACHED_UNBOUND")
        idx=only((i for i,v in enumerate(pcb) if i>=begin and v[:2]==["COMPONENT",obj]),"DETACHED_INSTANCE")
        row=pcb[idx]
        need(row[2]==0 and row[7].get("Unique ID")==old and not row[7].get("Channel ID") and
             not row[7].get("Group ID") and not row[7].get("Reuse Block") and
             row[7].get("Name")==b["Name"] and a.get("Channel ID") and
             not any(v[0]=="ATTR" and v[3]==obj and v[7] in ("Name","Value","Unique ID","Channel ID")
                     for v in pcb[begin:]),"DETACHED_INSTANCE_OVERRIDE")
        # An absent PCB override inherits library text. Preserve explicitly
        # empty values too, otherwise the native importer reports a stale BOM.
        attributes=config["devices"][device]["attributes"]
        blocked={"Name","Unique ID","Channel ID","Designator","Device","Symbol","Footprint","PCB Layer",
                 "Reuse Block","Group ID","Add into BOM","Convert to PCB"}
        labels={v[3]:v[4] for v in sheet if v[0]=="ATTR" and v[2]==sid and v[3] in attributes and
                v[3] not in blocked and a.get(v[3])==v[4] and not v[3].startswith("3D ")}
        need(not any(k in row[7] and row[7][k]!=v for k,v in labels.items()),"DETACHED_FIELD_OVERRIDE")
        replace[idx]=row[:7]+[{**row[7],**labels,"Name":a["Name"],"Unique ID":uid,"Channel ID":a["Channel ID"],
                             "Value":a.get("Value","")}]+row[8:]
        j=only((i for i,v in enumerate(pcb) if i>=begin and v[0]=="ATTR" and v[3]==obj and v[7]=="Device"),
               "DETACHED_DEVICE")
        need(pcb[j][2]==0,"DETACHED_LOCKED")
        replace[j]=pcb[j][:8]+[device]+pcb[j][9:]
        changes.append(dict(kind="rebound-passive",ref=ref,oldUid=old,uniqueId=uid,old=b["Device"],device=device,
                    footprint=fp,oldName=b["Name"],name=a["Name"],oldSupplier=b.get("Supplier Part"),
                    supplier=a["Supplier Part"],manufacturer=a["Manufacturer Part"],pins=actual,flags=flags,
                    channel=a["Channel ID"],requiresBomReview=True))
    need(len(extra)<=2,"MULTIPLE_FLAG_REPAIRS")
    return replace,extra


def back_passives(z,pcb,begin,refs,selected,replace,changes):
    """Only explicit symmetric two-terminal SMDs, in an isolated re-route proposal."""
    need(len(set(selected))==len(selected) and 0<len(selected)<=24,"BACK_PASSIVE_SET")
    for ref in selected:
        c=refs[ref];obj=c["id"]
        need(re.fullmatch(r"[RC][1-9]\d*",ref) and c["layer"]==1 and c["primitiveLock"] is False and
             c["rotation"]%90==0 and len(c["pins"])==2 and all(p["layer"]==1 and p["net"] and not p.get("hole")
             for p in c["pins"]),"BACK_PASSIVE_ONLY")
        fp=attr(pcb[begin:],obj,"Footprint")
        need(fp==c["footprint"]["uuid"] and re.fullmatch("[a-fA-F0-9]{8,64}",fp) and not any(
            row[0]=="HEAD" and row[1].get("uuid")==fp for row in pcb[:begin]),"BACK_PASSIVE_TEMPLATE")
        model=[r for r in rows(z.read("FOOTPRINT/"+fp+".efoo")) if r]
        pads=[p for p in model if p[0]=="PAD"]
        need(only((p[1:3] for p in model if p[0]=="CANVAS"),"BACK_TEMPLATE_ORIGIN")==[0,0] and
             not any(p[0] in ("VIA","REGION","POUR") or
                     (p[0] in ("LINE","FILL","POLY","ARC") and p[4] in (1,2,12)) for p in model) and len(pads)==2 and
             {str(p[5]) for p in pads}=={"1","2"} and all(p[4]==1 and p[7:9]==[0,0] and
             p[9] in (None,["ROUND",0,0]) and p[10][0]=="RECT" for p in pads) and
             pads[0][6]==-pads[1][6]!=0 and pads[0][10]==pads[1][10],"BACK_TEMPLATE_ASYMMETRIC")
        idx=only((i for i,r in enumerate(pcb) if i>=begin and r[:2]==["COMPONENT",obj]),"BACK_INSTANCE")
        part=replace.get(idx,pcb[idx])
        need(part[2:4]==[0,1] and part[7]["Unique ID"] and not part[7].get("Group ID"),"BACK_IDENTITY")
        replace[idx]=part[:3]+[2]+part[4:]
        for i,row in enumerate(pcb):
            if i>=begin and row[0]=="ATTR" and row[3]==obj:
                target=replace.get(i,row)
                need(target[2]==0 and target[4]==3,"BACK_ATTRIBUTE_LAYER")
                replace[i]=target[:4]+[4]+target[5:]
        changes.append(dict(kind="back-passive",ref=ref,uniqueId=part[7]["Unique ID"],before=1,after=2,
                            footprint=fp,requiresAssemblyReview=True))


def close_rounding_gaps(pcb,begin,changes):
    """Match both ends uniquely. Preserve arc endpoints and every arc sweep."""
    ends={}
    for i,r in enumerate(pcb):
        if i<begin or r[0]!="POLY" or r[4]!=11:
            continue
        p=r[6]
        need(not r[2] and not r[3] and not r[7] and ((p[2]=="L" and len(p)==5) or
             (p[2]=="CARC" and len(p)==6 and abs(p[3])<=180)),"FLEX_EDGE_SCOPE")
        for j in (0,len(p)-2):
            ends.setdefault(tuple(p[j:j+2]),[]).append((i,j))
    need(3<=len(ends)<=128 and all(len(v)<=2 for v in ends.values()),"FLEX_EDGE_BRANCH")
    singles=[p for p,v in ends.items() if len(v)==1]
    limit=.002/MIL
    replace={}
    for p in singles:
        q=only((q for q in ends if q!=p and math.dist(p,q)<=limit),"FLEX_EDGE_NONUNIQUE")
        need(q in singles,"FLEX_EDGE_BRANCH")
        i,j=ends[p][0];k,_=ends[q][0]
        need(i!=k and {pcb[i][6][2],pcb[k][6][2]}=={"CARC","L"},"FLEX_EDGE_PAIR")
        if pcb[i][6][2]!="L":
            continue
        old=pcb[i];path=replace.get(i,old)[6][:]
        need(math.dist(path[:2],path[-2:])>100*math.dist(p,q),"FLEX_SHORT_EDGE")
        path[j:j+2]=list(q)
        replace[i]=old[:6]+[path]+old[7:]
        changes.append(dict(kind="outline-end",id=old[1],arc=pcb[k][1],index=j,before=p,after=q,
                            distanceMM=math.dist(p,q)*MIL))
    return replace


def flex_contacts(pcb,begin,geometry,inset,changes):
    """Preserve pitch and inner landing line. Only trim an identified flush contact row."""
    pads=[(i,r) for i,r in enumerate(pcb) if i>=begin and r[0]=="PAD"]
    hits={}
    for top in geometry["drc"]:
        need(top["name"]=="Clearance Error","FLEX_OTHER_ERROR")
        for group in top["list"]:
            need(group["name"]=="Board Outline to SMD Pad","FLEX_OTHER_ERROR")
            for item in group["list"]:
                e=item["explanation"]["errData"]
                need(e["obj1Type"]=="Board Outline" and e["obj2Type"]=="SMD Pad" and
                     e["obj2"] not in hits and e["layerIds"]==[1],"FLEX_CONTACT_AMBIGUOUS")
                hits[e["obj2"]]=e["obj1"]
    need(2<=len(pads)==len(hits)<=64 and set(hits)=={r[1] for _,r in pads} and
         len(set(hits.values()))==1 and len({tuple(r[10]) for _,r in pads})==1,"FLEX_CONTACT_SET")
    edge=only((r[6] for r in pcb[begin:] if r[0]=="POLY" and r[1]==next(iter(hits.values())) and
               r[4]==11 and r[6][2]=="L"),"FLEX_CONTACT_EDGE")
    axis=0 if edge[0]==edge[3] else 1
    need(edge[axis]==edge[axis+3],"FLEX_CONTACT_OBLIQUE")
    a,b=sorted([edge[1-axis],edge[4-axis]])
    limit=inset/MIL
    replace={}
    for i,r in pads:
        mid=r[6+axis];other=r[7-axis];size=r[10]
        need(r[2]==0 and r[4]==1 and not r[9] and r[8] in (0,90,180,270) and size[0]=="RECT" and
             len(size)==4 and size[3]==0,"FLEX_CONTACT_SHAPE")
        long=1+(axis^(int(r[8]//90)%2))
        length=size[long];width=size[3-long]
        need(length>2*width and limit<=length*.1 and abs(abs(mid-edge[axis])-length/2)<.001 and
             a<=other-width/2 and other+width/2<=b,"FLEX_CONTACT_OUTSIDE")
        sign=1 if mid>edge[axis] else -1
        need(any(t["boundsMil"][axis]-.001<=mid-length/2 and mid+length/2<=t["boundsMil"][axis+2]+.001 and
                 t["boundsMil"][1-axis]<=other-width/2 and other+width/2<=t["boundsMil"][3-axis]
                 for t in geometry["flex"]["regions"]),"FLEX_CONTACT_UNSUPPORTED")
        v=r[:];v[10]=size[:]
        v[6+axis]=round(mid+sign*limit/2,4)
        v[10][long]=round(length-limit,4)
        replace[i]=v
        changes.append(dict(kind="contact-inset",id=r[1],net=r[3],insetMM=inset,axis=axis,
                            before=[*r[6:9],size],after=[*v[6:9],v[10]],requiresAssemblyReview=True))
    return replace


def flex_lands(z,pcb,begin,sheet,config,refs,logical,electrical,changes):
    """Keep the local chamfered pads. Add only a proven NC from the local model's parent."""
    need(set(logical)==set(electrical)=={c["uniqueId"] for c in refs.values()},"FLEX_IDENTITY")
    patches={};insert={}
    for uid,l in logical.items():
        props=l["props"];r=electrical[uid];local=r["props"]["Footprint"];lib=props["Footprint"]
        if local==lib:
            continue
        c=refs[props["Designator"]];obj=c["id"]
        need(c["footprint"]["uuid"]==local==attr(pcb[begin:],obj,"Footprint") and
             config["footprints"][local]["source"].split("|")[0]==lib and
             props["Device"]==r["props"]["Device"]==attr(pcb[begin:],obj,"Device") and
             config["devices"][props["Device"]]["attributes"]["Footprint"]==lib and
             sum(1 for v in pcb[begin:] if v[0]=="ATTR" and v[7:9]==["Footprint",local])==1,
             "FLEX_LOCAL_PARENT")
        def lands(name):
            need(re.fullmatch(r"[a-zA-Z0-9_]{8,100}",name),"FLEX_LOCAL_NAME")
            data=[t for t in rows(z.read("FOOTPRINT/"+name+".efoo")) if t]
            need(only((t[1:3] for t in data if t[0]=="CANVAS"),"FLEX_MODEL_ORIGIN")==[0,0] and
                 [t[1] for t in data if t[0]=="DOCTYPE"]==["FOOTPRINT"],"FLEX_MODEL_FRAME")
            pads=[p for p in data if p[0]=="PAD"]
            out={str(p[5]):p for p in pads}
            need(len(out)==len(pads)>=3 and all(t[4]==1 and not t[9] for t in pads),"FLEX_MODEL_PAD")
            return out
        original,current=lands(lib),lands(local)
        maps={str(x[2]):(x[3] or "",x[4]) for x in pcb[begin:] if x[:2]==["PAD_NET",obj]}
        need(set(current)==set(maps)==set(r["pinInfoMap"]) and set(original)==set(l["pinInfoMap"]) and
             set(current)<=set(original),"FLEX_PAD_SET")
        offsets=[]
        for n,t in current.items():
            offset=math.dist(t[6:8],original[n][6:8])
            need(offset<.25 and maps[n]==(l["pinInfoMap"][n]["net"],t[1]) and
                 maps[n][0]==r["pinInfoMap"][n]["net"],"FLEX_PAD_CHANGED")
            offsets.append(offset)
        changes.append(dict(kind="local-footprint",ref=c["designator"],uniqueId=uid,source=lib,local=local,
                            kept=len(current),maxOffsetMil=max(offsets)))
        if set(original)==set(current):
            continue
        n=only(set(original)-set(current),"FLEX_ONE_NC")
        pad=original[n];pin=l["pinInfoMap"][n]
        need(not pin["net"] and pad[3]=="" and pad[10][0]=="RECT" and pad[8]==0 and not patches,
             "FLEX_ACTIVE_OR_UNSUPPORTED_LAND")
        symbol=only((a[2] for a in sheet if a[0]=="ATTR" and a[3:5]==["Unique ID",uid]),"FLEX_SYMBOL_ID")
        model=only((a[4] for a in sheet if a[:1]==["ATTR"] and a[2:4]==[symbol,"Symbol"]),"FLEX_SYMBOL")
        need(model==props["Symbol"] and re.fullmatch("[a-fA-F0-9]{8,64}",model),"FLEX_SYMBOL_UUID")
        data=rows(z.read("SYMBOL/"+model+".esym"))
        pid=only((a[2] for a in data if a[:1]==["ATTR"] and a[3:5]==["NUMBER",n]),"FLEX_SYMBOL_PIN")
        need(any(a[:1]==["ATTR"] and a[2:5]==[pid,"NAME",pin["name"]] for a in data) and
             sum(a[0]=="ATTR" and a[2:5]==[symbol+pid,"NO_CONNECT","yes"] for a in sheet)==1,
             "FLEX_NC_MARK_REQUIRED")
        entry="FOOTPRINT/"+local+".efoo"
        raw=z.read(entry)
        ids={str(t[1]) for t in rows(raw) if len(t)>1}
        new=pad[:];new[1]=new_id(ids,"e")
        last=max(i for i,t in enumerate(rows(raw)) if t[:1]==["PAD"])
        patches[entry]=splice(raw,{}, {last:[new]})
        ix=max(i for i,v in enumerate(pcb) if v[:2]==["PAD_NET",obj])
        insert[ix]=[["PAD_NET",obj,n,"",new[1],0]]
        changes.append(dict(kind="unassigned-land",ref=c["designator"],pin=n,uniqueId=uid,source=lib,
                            sourcePad=pad[1],added=new[1],centerMil=pad[6:8],shape=pad[10],net="",
                            explicitNC=symbol+pid))
    return patches,insert


def parallel_caps(plans,pcb,begin,sheet,sheet_raw,z,config,logical,electrical,changes):
    # A deliberately narrow template: a pair of existing horizontal
    # bypass symbols with a shared ground column. Use actual symbol pins
    # and wire endpoints. Unknown symbol rotations and crowded sheets stop.
    from copy import deepcopy
    need(len(plans)==2 and all(p["variant"]=="parallel"for p in plans),"PARALLEL_SCOPE")
    ids={str(r[1])for r in sheet+pcb if len(r)>1}
    next_id=max([int(x[1:])for x in ids if re.fullmatch(r"e\d{1,8}",x)]+[10])+1
    def fresh():
        nonlocal next_id
        while "e"+str(next_id)in ids: next_id+=1
        s="e"+str(next_id);ids.add(s);next_id+=1
        return s
    pairs=[]
    for change in plans:
        uid=change["uid"];p=logical[uid]["props"];b=electrical[uid]["props"]
        need(change["ref"]==p["Designator"]==b["Designator"] and
             change["newRef"]not in {c["props"]["Designator"]for c in logical.values()} and
             change["newUid"]not in logical and change["newUid"]not in electrical and
             p["Device"]==b["Device"]and p["Footprint"]==b["Footprint"]and
             p["Name"]=="={Value}" and not p.get("Supplier Part"),"PARALLEL_MODEL")
        sid=only((r[2] for r in sheet if r[0]=="ATTR"and r[3:5]==["Unique ID",uid]),"PARALLEL_ID")
        comp=only((r for r in sheet if r[:2]==["COMPONENT",sid]),"PARALLEL_SYMBOL")
        sym=config["devices"][p["Device"]]["attributes"]["Symbol"]
        records=rows(z.read("SYMBOL/"+sym+".esym"))
        pins={only((a[4]for a in records if a[0]=="ATTR"and a[2:4]==[r[1],"NUMBER"]),"PARALLEL_NUMBER"):r[4:6]
              for r in records if r[0]=="PIN"}
        need(comp[5:7]==[0,0]and pins=={"1":[-20,0],"2":[20,0]} and len(comp[7])==0,"PARALLEL_ORIENTATION")
        bc=only((r for r in pcb[begin:]if r[0]=="COMPONENT"and r[7].get("Unique ID")==uid),"PARALLEL_BOARD")
        need(not bc[8]and bc[3]in [1,2]and attr(pcb,bc[1],"Device")==p["Device"]and
             attr(pcb,bc[1],"Footprint")==p["Footprint"]and bc[7]["Channel ID"]=="$1"+sid,"PARALLEL_BOARD_SCOPE")
        nets={r[2]:r[3]for r in pcb[begin:]if r[:2]==["PAD_NET",bc[1]]}
        need(nets=={"1":change["net"],"2":change["ground"]} and change["ground"]!=change["net"],"PARALLEL_PIN_MAP")
        pairs.append((comp,bc,change))
    pairs.sort(key=lambda v:-v[0][4])
    (first,_,p),(second,_,q)=pairs
    x,y=first[3:5];low=second[4];mid=(y+low)/2
    need(p["ground"]==q["ground"] and p["net"]!=q["net"] and second[3]==x and 20<=y-low<=60 and
         not any(r[0]=="COMPONENT" and r[1]not in (first[1],second[1]) and x-25<=r[3]<=x+155 and
                 low<=r[4]<=y+65 for r in sheet),"PARALLEL_SHEET_CLEARANCE")
    a,b=x-20,x+20
    branches={(a,y):[[a,y,a,y+40]],(a,low):[[a,low,a,mid],[a,mid,x+120,mid],[x+120,mid,x+120,y]],
              (b,y):[[b,y,b,y+40],[b,y,x+80,y]]}
    patch={};extra=[];board=[]
    for pt,lines in branches.items():
        i,row=only(((i,r)for i,r in enumerate(sheet)if r[0]=="WIRE" and
                    any(list(pt)in [l[:2],l[2:]]for l in r[2])),"PARALLEL_WIRE_ANCHOR")
        need(i not in patch,"PARALLEL_WIRE_REUSE")
        patch[i]=deepcopy(row);patch[i][2].extend(lines)
    for j,(part,bc,plan)in enumerate(pairs):
        S,B=fresh(),fresh()
        X,Y,angle=(x,y+40,0)if j==0 else (x+100,y,180)
        sc=deepcopy(part);sc[1]=S;sc[3:6]=[X,Y,angle];extra.append(sc)
        style=None
        for row in sheet:
            if row[0]!="ATTR"or row[2]!=part[1]: continue
            need(row[3]in ("Value","Name","Unique ID","Designator","Device","Reuse Block","Group ID","Channel ID"),"PARALLEL_ATTRIBUTES")
            if row[3]=="Value": continue
            c=deepcopy(row);c[1:3]=[fresh(),S];style=c[-2]
            if c[3]=="Unique ID":c[4]=plan["newUid"]
            if c[3]=="Designator":c[4]=plan["newRef"]
            if c[7]is not None:c[7]+=X-part[3];c[8]+=Y-part[4]
            extra.append(c)
        extra.append(["ATTR",fresh(),S,"Value",plan["label"],0,0,None,None,0,style,0])
        item=deepcopy(bc);item[1]=B;item[4:6]=plan["positionMil"]
        item[7].update({"Unique ID":plan["newUid"],"Channel ID":"$1"+S,"Value":plan["label"]})
        board.append(item)
        for row in pcb[begin:]:
            if row[0]=="ATTR"and row[3]==bc[1]:
                c=deepcopy(row);c[1],c[3]=fresh(),B
                if c[7]=="Designator":c[8]=plan["newRef"]
                if c[5]is not None:c[5]+=item[4]-bc[4];c[6]+=item[5]-bc[5]
                board.append(c)
            if row[:2]==["PAD_NET",bc[1]]:
                c=deepcopy(row);c[1]=B;board.append(c)
        changes.append(dict(kind="parallel-capacitor",**plan))
    raw=splice(sheet_raw,patch,{})
    return board,raw+(b""if raw.endswith(b"\n")else b"\n")+b"\n".join(map(encode,extra))

def revise_values(chosen,pcb,begin,sheet,sheet_raw,z,config,logical,electrical,changes):
    # Operate only on identified ATTR records in a V2 exchange copy. Never
    # modify the installed library or reinterpret a supplier-specific capacitor.
    board,schematic,extra={},{},[]
    used=set()
    for plan in chosen:
        uid=plan["uid"]
        need(uid not in used and uid in logical and uid in electrical,"REVISION_ID")
        used.add(uid)
        p=logical[uid]["props"]
        b=electrical[uid]["props"]
        need(p["Designator"]==b["Designator"]==plan["ref"] and p["Device"]==b["Device"] and
             p["Footprint"]==b["Footprint"],"REVISION_MODEL_BINDING")
        pi,inst=only(((i,r) for i,r in enumerate(pcb) if i>begin and r[0]=="COMPONENT"
                      and r[7].get("Unique ID")==uid),"REVISION_PCB_KEY")
        sid=only((r[2] for r in sheet if r[0]=="ATTR" and r[3]=="Unique ID" and r[4]==uid),"REVISION_SHEET_KEY")
        si,part=only(((i,r) for i,r in enumerate(sheet) if r[:2]==["COMPONENT",sid]),"REVISION_PART")
        attrs={r[3]:(i,r) for i,r in enumerate(sheet) if r[0]=="ATTR" and r[2]==sid}
        need(len(attrs)==sum(r[0]=="ATTR" and r[2]==sid for r in sheet) and
             attrs["Device"][1][4]==attr(pcb,inst[1],"Device")==p["Device"] and
             attrs["Designator"][1][4]==attr(pcb,inst[1],"Designator")==plan["ref"] and
             attr(pcb,inst[1],"Footprint")==p["Footprint"] and not inst[8],"REVISION_LOCKED_OR_CHANGED")
        props=dict(inst[7]);updates={}
        dev=config["devices"][p["Device"]]["attributes"]
        if plan["rule"]=="oscillator":
            donor=logical[plan["donor"]]["props"]
            new=config["devices"][donor["Device"]]["attributes"]
            need(donor["Footprint"]==p["Footprint"]==new["Footprint"]==dev["Footprint"] and
                 donor["Supplier Part"]==new["Supplier Part"]==plan["supplier"] and
                 donor["Manufacturer Part"]==new["Manufacturer Part"] and
                 plan["donor"]!=uid and donor["Device"]!=p["Device"],"REVISION_DONOR")
            def shape(device):
                lib=rows(z.read("SYMBOL/"+device["Symbol"]+".esym"))
                return [only((r[1]for r in lib if r[0]=="PART"),"REVISION_PART_COUNT"),
                        [r for r in lib if r[0]=="PIN" or r[0]=="ATTR" and r[3]=="Pin Number"]]
            old_name,old=shape(dev);name,pins=shape(new)
            need(old_name==part[2] and old==pins and sum(a[0]=="PIN"for a in old)==2,"REVISION_SYMBOL_CHANGED")
            schematic[si]=part[:2]+[name]+part[3:]
            updates={"Device":donor["Device"],"Symbol":new["Symbol"],"Name":plan["label"]}
            for field in ("Supplier Part","Manufacturer","Manufacturer Part","Supplier"):
                need(donor.get(field)==new.get(field) and donor.get(field),"REVISION_SUPPLIER")
                updates[field]=donor[field]
            need(all(not props.get(k)and not p.get(k) for k in ("Value","Description","Datasheet","LCSC Part Name")),
                "REVISION_MATERIAL_OVERRIDE")
            di,da=only(((i,r) for i,r in enumerate(pcb)if i>begin and r[0]=="ATTR"and r[3]==inst[1]and r[7]=="Device"),"REVISION_DEVICE")
            board[di]=da[:8]+[donor["Device"]]+da[9:]
            props.update({k:v for k,v in updates.items() if k not in ("Device","Symbol")})
        else:
            need(plan["rule"] in ("regulator_cap_13","regulator_cap_14")and plan["label"]=="4.7uF"and
                 not any(v.get(n) for v in (dev,p,b,props) for n in ("Supplier Part","Manufacturer Part"))and
                 p["Name"]=="={Value}" and re.fullmatch("C[0-9]+",plan["ref"]),"REVISION_NEEDS_DEVICE")
            props["Value"]=plan["label"]
            if "Value"not in attrs:
                owner=attrs["Device"][1]
                key="e"+sha256(("revision-"+uid).encode()).hexdigest()[:15]
                need(not any(len(r)>1 and r[1]==key for r in sheet),"REVISION_ID_COLLISION")
                extra.append(["ATTR",key,sid,"Value",plan["label"],0,0,None,None,0,owner[-2],0])
            else:
                updates["Value"]=plan["label"]
        for field,value in updates.items():
            i,row=attrs[field]
            schematic[i]=row[:4]+[value]+row[5:]
        board[pi]=inst[:7]+[props]+inst[8:]
        changes.append(dict(kind="parameter-candidate",**plan))
    raw=splice(sheet_raw,schematic,{})
    if extra:
        raw+= (b"" if raw.endswith(b"\n") else b"\n")+b"\n".join(map(encode,extra))
    return board,raw

def prepare(raw,q,archive,exchange):
    from base64 import b64encode
    need(sha256(raw).hexdigest()==q["sourceHash"],"COMPAT_SOURCE_CHANGED")
    doc=q["doc"]; net=q["electrical"]; schematic=q["logical"];options=q["edits"]
    changes=[];insert={};replace={};extra=[]
    with archive(raw) as z:
        name,board,target=exchange["select"](z,q.get("boardName"))
        need(doc["documentUuid"]==board["pcb"] and doc["projectUuid"]==net["projectId"]==schematic["projectId"]
             and doc["status"]=="ok" and doc["truncated"] is False,"CAPTURE_BOARD_CHANGED")
        config=json.loads(z.read("project.json"))
        sheet_name=only((n for n in z.namelist() if n.startswith("SHEET/"+board["schematic"]+"/")
                         and n.endswith(".esch")),"ONE_SHEET_REQUIRED")
        source=z.read(target);sheet_raw=z.read(sheet_name)
        sheet=rows(sheet_raw);pcb=rows(source)
        begin=only((i for i,r in enumerate(pcb) if r[:2]==["DOCTYPE","PCB"]),"BOARD_DOCUMENT")
        exchange["parse"](source)
        plans=q["alignment"]
        refs={p["designator"]:p for p in doc["components"]}
        need(len(refs)==len(doc["components"]) and
             set(refs)=={attr(pcb,r[1],"Designator") for r in pcb[begin:] if r[0]=="COMPONENT"},
             "COMPAT_COMPONENT_SET")
        normalized=None
        patches={}
        if options.get("parameterCandidates"):
            need(len(options)==1,"REVISION_SCOPE")
            picks=options["parameterCandidates"]
            if any(v.get("variant")=="parallel"for v in picks):
                more,patches[sheet_name]=parallel_caps(picks,pcb,begin,sheet,sheet_raw,z,config,
                    schematic["components"],net["components"],changes)
                loc=only((i for i,r in enumerate(pcb)if i>begin and r[0]=="COMPONENT" and
                    r[7].get("Unique ID")==picks[0]["uid"]),"PARALLEL_LOCATION")
                insert[loc]=more
            else:
                replace,patches[sheet_name]=revise_values(picks,pcb,begin,sheet,sheet_raw,
                    z,config,schematic["components"],net["components"],changes)
        if options.get("flexContacts"):
            need(len(options)==1 and q["geometry"]["flex"]["regions"],"FLEX_REVIEW_REQUIRED")
            replace=close_rounding_gaps(pcb,begin,changes)
            replace.update(flex_contacts(pcb,begin,q["geometry"],options["flexContacts"]["insetMM"],changes))
            patches,insert=flex_lands(z,pcb,begin,sheet,config,refs,schematic["components"],net["components"],changes)
        if options.get("unwrapWireSegments"):
            need(len(options)==1,"WIRE_SCOPE")
            normalized=unwrap_segments(sheet_raw,sheet,changes)
        if options.get("reconcilePassives"):
            need(set(options)<={"reconcilePassives","backPassives"},"DETACHED_SCOPE")
            replace,extra=reconcile_passives(z,pcb,begin,sheet,doc,config,schematic["components"],net["components"],changes)
        if options.get("backPassives"):
            need(set(options)<={"reconcilePassives","backPassives"},"BACK_SCOPE")
            back_passives(z,pcb,begin,refs,options["backPassives"],replace,changes)
        if options.get("socketed"):
            need(len(options)==1,"SOCKET_SCOPE")
            extra=socketed_part(z,sheet,schematic["components"],net["components"],options["socketed"],changes)
        if options.get("useSchematicDevices"):
            need(len(options)==1,"DEVICE_SCOPE")
            replace.update(schematic_devices(pcb,begin,sheet,doc,config,schematic["components"],net["components"],changes))
        for ref in options.get("restoreLands",[]):
            c=refs[ref];uid=c["uniqueId"]
            need(c["primitiveLock"] is False and uid and uid in schematic["components"] and uid in net["components"],
                 "COMPAT_PAD_ID")
            updated=restore_lands(z,pcb,begin,pcb[begin:],c,schematic["components"][uid],changes)
            need(not insert,"ONE_MODEL_PER_PROPOSAL")
            insert.update(updated)
        for ref in options.get("clearOrphanOverrides",[]):
            c=refs[ref];uid=c["uniqueId"]
            need(plans["comparison"]=="matched" and c["primitiveLock"] is False and uid,"UNVERIFIED_OVERRIDE")
            replace.update(remove_orphan_flag(pcb,sheet,config,schematic["components"][uid],
                                              net["components"][uid],c,changes))
        if options.get("linkHeader"):
            c=refs[options["linkHeader"]]
            need(c["primitiveLock"] is False and len([p for p in refs.values() if not p["uniqueId"]])==1,
                 "HEADER_UNKNOWN_OR_LOCKED")
            replacements,extra=add_connector(z,config,pcb,sheet,c,changes,schematic["components"])
            replace.update(replacements)
        if options.get("boreTrial"):
            replace.update(suggest_shift(pcb,begin,q["geometry"],options["boreTrial"],changes))
        updated=splice(source,replace,insert)
        if options.get("alignDesignators"):
            updated=exchange["align_refs"](updated,board,z,plans)
            changes.extend(dict(kind="align-designator",**a) for a in plans["aliases"])
        need(changes,"NO_COMPAT_EDITS")
        exchange["parse"](updated)
        records={sheet_name:normalized} if normalized is not None else {target:updated,**patches}
        if extra:
            records[sheet_name]=sheet_raw+(b"" if sheet_raw.endswith(b"\n") else b"\n")+b"\n".join(map(encode,extra))
        buf=BytesIO()
        with ZipFile(buf,"w",compression=ZIP_DEFLATED) as out:
            for path in z.namelist():
                need(not PurePosixPath(path).is_absolute() and ".." not in PurePosixPath(path).parts
                     and ":" not in path and "\\" not in path,"UNSAFE_ARCHIVE")
                item=ZipInfo(path);item.create_system=3
                item.external_attr=(0o40700 if path.endswith("/")else 0o100600)<<16
                out.writestr(item,records.get(path,z.read(path)),compress_type=ZIP_DEFLATED)
        result=buf.getvalue()
        with archive(result) as proof:
            need(z.namelist()==proof.namelist() and
                 all(proof.read(p)==records.get(p,z.read(p)) for p in z.namelist()),"ARCHIVE_MUTATED")
        entries=[dict(entry=p,before=sha256(z.read(p)).hexdigest(),after=sha256(v).hexdigest())for p,v in records.items()]
        return dict(payload=b64encode(result).decode(),sha256=sha256(result).hexdigest(),boardName=name,
                    changes=changes,entries=entries,retained=len(z.namelist())-len(entries))
