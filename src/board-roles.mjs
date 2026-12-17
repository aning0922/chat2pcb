function farads(text){
  const m=/^(\d+(?:\.\d+)?)\s*([pnuµμm]?)f$/i.exec(String(text).trim());
  const units={'':1,p:1e-12,n:1e-9,u:1e-6,'µ':1e-6,'μ':1e-6,m:1e-3};
  return m?Number(m[1])*units[m[2].toLowerCase()]:null;
}

// Use symbol pin functions before testing the nets. Address straps can be
// electrically grounded without being the return terminal of a supply loop.
export function describeCircuit(components){
  const pins=[],interfaces=[],supplies=[],regulators=[],pending=[],links=[];
  const type=c=>{
    const model=c.footprint.name??'';
    if(/^HDR-|^CONN-/i.test(model))return 'connector';
    if(/^C\d{4}/i.test(model)&&c.terminals.length===2)return 'capacitor';
    if(/^R\d{4}/i.test(model)&&c.terminals.length===2)return 'resistor';
    if(c.terminals.length===1)return 'testpoint';
    return 'other';
  };
  for(const c of components){
    if(type(c)==='connector')interfaces.push({key:c.key,locked:c.locked,insertionEnvelope:null,source:'footprint'});
    // An LDO sources VDD. Treating it as another supply consumer would
    // assign the MCU bypass to two owners. Only classify a proven pinout.
    if(c.part==='MCP1700T-3302E/TT'){
      const named=[['GND','GND'],['VOUT','VDD'],['VIN','VIN']].map(([name,net],i)=>
        c.terminals.find(p=>p.number===String(i+1)&&p.name===name&&p.net===net&&p.padId));
      if(c.footprint.name!=='SOT-23-3_L2.9-W1.6-P1.90-LS2.8-BR'||c.terminals.length!==3||
         !named.every(Boolean)||new Set(named.map(p=>p.padId)).size!==3){
        pending.push({key:c.key,reason:'SUPPLY_PAIR_AMBIGUOUS'});
      }else{
        regulators.push({key:c.key,ground:named[0].padId,output:named[1].padId,input:named[2].padId,
          source:'manufacturer-pinout-and-netlist'});
      }
      continue;
    }
    const powered=c.terminals.filter(p=>/^(VDD|VCC|AVDD|DVDD)$/i.test(p.name)&&p.net);
    const returns=c.terminals.filter(p=>/^(VSS|GND|AGND|DGND)$/i.test(p.name)&&p.net);
    if(!powered.length&&!returns.length)continue;
    if(powered.length!==1||returns.length!==1||powered[0].net===returns[0].net){
      pending.push({key:c.key,reason:'SUPPLY_PAIR_AMBIGUOUS'});continue;
    }
    const supply=powered[0],ground=returns[0];
    const endpoint=p=>({number:p.number,name:p.name,net:p.net,padId:p.padId});
    supplies.push({key:c.key,supply:endpoint(supply),ground:endpoint(ground),source:'symbol-and-netlist'});
    for(const passive of components){
      const kind=type(passive);
      if(!['capacitor','resistor'].includes(kind))continue;
      const high=passive.terminals.find(p=>p.net===supply.net);
      const far=passive.terminals.find(p=>p!==high);
      if(!high||!far?.net||far.net===high.net)continue;
      const target=c.terminals.filter(p=>p.net===far.net);
      if(kind==='capacitor'&&far.net===ground.net){
        pins.push({key:passive.key,owner:c.key,type:'supplyCapacitor',value:passive.value,
          supplyPad:high.padId,returnPad:far.padId,chipSupply:supply.padId,chipReturn:ground.padId});
      } else if(kind==='resistor'&&far.net!==ground.net&&target.length===1){
        pins.push({key:passive.key,owner:c.key,type:'pullUp',value:passive.value,signal:far.net,
          supplyPad:high.padId,signalPad:far.padId,chipPad:target[0].padId});
      }
    }
  }
  for(const key of new Set(pins.map(x=>x.key))){
    const owners=pins.filter(x=>x.key===key);
    if(owners.length===1)links.push(owners[0]);
    else pending.push({key,reason:'MULTIPLE_POSSIBLE_OWNERS',candidates:owners.map(x=>x.owner)});
  }
  for(const pair of supplies){
    const caps=links.filter(x=>x.owner===pair.key&&x.type==='supplyCapacitor');
    for(const item of caps){
      const f=farads(item.value);
      item.intent=f>0&&caps.every(c=>farads(c.value)>0&&farads(c.value)>=f)?
        'decouplingCandidate':'supplyCapacitor';
      item.evidence='same supply and named return pins; relative capacitance only';
    }
  }
  return {interfaces,supplies,links,pending,...(regulators.length?{regulators}:{})};
}
