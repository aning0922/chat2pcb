// Build the proof tree from the compiled board, never the pin count of a
// previous design. Every branch is bound to the same net at both endpoints.
export function busProfile(plan){
  const {nodes,parts,metrics}=plan;
  const order=['U1','C1','C4','J1','U2','C2','C3','J3','J4','J2','J5','J6','J7','Q1','R5','R6','R7','R4','R1','R2','R3','J8','J9','J10']
    .filter(r=>parts.some(p=>p.ref===r));
  const core=parts.find(p=>p.ref==='U1');
  const ref=name=>nodes[name].find(x=>x.startsWith('U1.'));
  const pin=ref('GND'),supply=ref('VDD'),ldo=metrics.ldo;
  const forward=[],back=[],taps=[],links=[],portAnchors={J1:supply},sections={},labels={},directions=[];
  const seen=new Set();
  const add=(key,title,from,to,weight=1,branch=forward)=>{
    if(!Object.values(nodes).some(xs=>xs.includes(from)&&xs.includes(to))||from===to)throw Error('BUS_PATH_NET');
    const pair=[from,to],id=pair.slice().sort().join('/');
    if(seen.has(id))throw Error('BUS_DUPLICATE_PAIR');
    seen.add(id);branch.push(pair);links.push([...pair,weight]);
    (sections[key]??=[]).push(pair);labels[key]=title;
  };
  add('bypass','主控去耦','C1.1',supply,15);
  add('bypass','主控去耦',pin,'C1.2',15,back);
  if(nodes.NRST){
    add('reset','复位滤波去回',ref('NRST'),'C4.1',10,taps);
    add('reset','复位滤波去回','C4.2',pin,7,back);
  }
  add('entry','入口电容','J1.1','C2.1',6);
  add('entry','入口电容','C2.2','J1.2',6,back);
  if(ldo){
    add('ldoIn','稳压器输入去回','C2.1','U2.3',10);
    add('ldoIn','稳压器输入去回','U2.1','C2.2',10,back);
    add('ldoOut','稳压器输出去回','U2.2','C3.1',12);
    add('ldoOut','稳压器输出去回','C3.2','U2.1',12,back);
    // Place the regulator between the supply header and the MCU, before
    // adding its local capacitors. These links only bias placement.
    links.push(['J1.1','U2.3',5],['U2.2','C1.1',3],['J1.2','U2.1',3]);
  }
  const bank=ldo?'C3':'C2';
  add('feed','储能到去耦去回',bank+'.1','C1.1',3);
  add('feed','储能到去耦去回','C1.2',bank+'.2',3,back);
  directions.push(['feed','J1']);
  for(const p of parts.filter(x=>x.kind==='header'&&x.ref!=='J1')){
    const r=p.ref,key='port'+r;
    if(r==='J7'&&plan.spec.circuit.modules?.indicator){
      portAnchors.J7=ref('CTRL');
      add('gate','驱动控制到栅极',ref('CTRL'),'R5.1',3);
      add('gateLocal','栅极局部串阻','R5.2','Q1.1',12);
      add('gateOff','关断下拉','R6.1','Q1.1',10,taps);
      add('gateOff','关断下拉','R6.2','Q1.2',8,back);
      add('portJ7','指示灯供电与回地',bank+'.1','R7.1',1.5);
      add('portJ7','指示灯供电与回地','R7.2','J7.1',6);
      add('portJ7','指示灯供电与回地','J7.2','Q1.3',6);
      add('portJ7','指示灯供电与回地','Q1.2',bank+'.2',3,back);
      directions.push([key,r]);
      continue;
    }
    for(let i=1;i<=p.pins;i++){
      const label=r+'.'+i;
      const n=Object.keys(nodes).find(name=>nodes[name].includes(label));
      if(n==='VDD')add('distribution','外设供电合计',bank+'.1',label,1);
      else if(n==='GND')add('return'+r,r+' 到主控地',label,pin,1,back);
      else{
        const endpoint=ref(n);
        portAnchors[r]??=endpoint;
        const incoming=['RX','MISO','READY','AIN3','UPDI','SWIO','NRST','KEY'].includes(n);
        add(key,r+' '+p.role+' 信号合计',...(incoming?[label,endpoint]:[endpoint,label]),
          ['SCK','SDA','SCL'].includes(n)?5:2,taps);
      }
    }
    directions.push([key,r]);
  }
  for(const p of parts.filter(x=>x.kind==='resistor'&&['R1','R2','R3','R4'].includes(x.ref))){
    const n=Object.keys(nodes).find(name=>nodes[name].includes(p.ref+'.2'));
    add('pull','总线与片选上拉',supply,p.ref+'.1',1.5);
    add('pull','总线与片选上拉',p.ref+'.2',ref(n),4,taps);
  }
  if(core.signals.length!==core.pins||seen.size!==plan.pinCount-Object.keys(nodes).length)throw Error('BUS_TREE_COVERAGE');
  return {kind:'busBoard',...(plan.spec.circuit.modules?{composed:true}:{}),core:'U1',order,portAnchors,links,sections,labels,directions,forward,back,taps};
}

export function busMeasures(profile,paths){
  const result={};
  for(const [key,pairs]of Object.entries(profile.sections)){
    const list=pairs.map(([a,b])=>paths.find(p=>p.from===a&&p.to===b));
    if(list.some(x=>!Number.isFinite(x?.lengthMm)||!Number.isInteger(x.vias)))throw Error('BUS_UNPROVEN_PATH');
    result[key]={lengthMm:+list.reduce((n,p)=>n+p.lengthMm,0).toFixed(5),vias:list.reduce((n,p)=>n+p.vias,0)};
  }
  return result;
}

export function busScore(paths,metrics){
  const core=[paths.bypass,paths.ldoIn,paths.ldoOut,paths.gateLocal,paths.reset].filter(Boolean);
  const penalty=core.reduce((n,p)=>n+p.vias,0);
  const cost=p=>p.lengthMm+4*p.vias;
  const buses=Object.keys(paths).filter(k=>k.startsWith('port')).map(k=>paths[k]);
  const score=metrics.uniqueLength*.0254+7*metrics.newVias+8*cost(paths.bypass)+
    4*core.slice(1).reduce((n,p)=>n+cost(p),0)+cost(paths.feed)+cost(paths.entry)+(paths.gate?cost(paths.gate)+cost(paths.gateOff):0)+
    .42*buses.reduce((n,p)=>n+cost(p),0);
  return {penalty,score:+score.toFixed(4)};
}
