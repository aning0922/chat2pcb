import {wchModel} from './wch-design.mjs';
import {z} from 'zod/v3';
import {transistor} from './controller-design.mjs';

const addr=z.number().int().min(8).max(119);
export const modulesSchema=z.object({
  sensorAddress:addr.optional(),
  display:z.discriminatedUnion('bus',[
    z.object({bus:z.literal('i2c'),address:addr}).strict(),
    z.object({bus:z.literal('spi')}).strict()
  ]).optional(),
  key:z.boolean().default(false),uart:z.boolean().default(false),indicator:z.boolean().default(false)
}).strict();

export function useModules(m){
  return {sensor:m.sensorAddress!=null,display:!!m.display,uart:m.uart,key:m.key,indicator:m.indicator};
}
export function needsWide(q){
  const m=q.modules;
  if(!m)return !!(q.i2c&&q.spi);
  return !!(q.spi&&(q.i2c||m.uart||m.key||m.indicator))||
    2*!!q.i2c+2*m.uart+Number(m.key)+Number(m.indicator)>5;
}
export function validateModules(q,ports,wide,issue){
  const m=q.modules,use=useModules(m);
  if(!Object.values(use).some(Boolean))issue(['circuit','modules'],'请选择至少一个功能');
  if(!!q.i2c!==(use.sensor||m.display?.bus==='i2c'))
    issue(['circuit','i2c'],'按传感器和屏幕的实际接法提供 I²C 条件');
  if(!!q.spi!==(m.display?.bus==='spi'))issue(['circuit','spi'],'SPI 屏需要时钟上限');
  if(use.sensor&&m.display?.bus==='i2c'&&m.sensorAddress===m.display.address)
    issue(['circuit','modules','display'],'同一总线的设备地址冲突');
  if(!wide&&needsWide(q))issue(['circuit','mcu'],'引脚不足或复用冲突，请选择自动或 14 脚主控');
  for(const k of ['sensor','display','uart','key','indicator','spi','i2c','io']){
    if(!!ports[k]!==!!use[k])issue(['board','ports',k],use[k]?'请选择接口方向':'已关闭的功能不能指定接口');
  }
}

export function allocatePins(q,functions){
  const wide=functions.length===14,m=q.modules,used=new Map(),free=[];
  const set=(signal,pin)=>{
    if(used.has(pin)||!functions.includes(pin))throw Error('BUS_PIN_CONFLICT');
    used.set(pin,signal);
  };
  set('UPDI','PA0');set('VDD','VDD');set('GND','GND');
  if(q.i2c){set('SDA',wide?'PB1':'PA1');set('SCL',wide?'PB0':'PA2');}
  if(q.spi){
    set('CS_N',wide?'PA4':'PA6');set('DC',wide?'PA5':'PA7');
    set('MOSI','PA1');set('MISO','PA2');set('SCK','PA3');
  }
  if(m.uart){set('TX',wide?'PB2':'PA6');set('RX',wide?'PB3':'PA7');}
  for(const pin of (wide?['PA6','PA7','PA5','PA4','PA3','PA2','PA1','PB2','PB3','PB0','PB1']:['PA3','PA7','PA6','PA2','PA1'])){
    if(!used.has(pin))free.push(pin);
  }
  if(m.key)set('KEY',free.shift());
  if(m.indicator)set('CTRL',free.shift());
  const signals=functions.map(pin=>used.get(pin)??pin);
  return {signals,spares:free};
}

// The assembly is explicit. A port for an external module does not put
// the module, its pull-ups or a second regulator on the PCB.
export function assembleModules(q,spares,{add,port,ports,resistors}){
  const m=q.modules;
  const res=value=>resistors.find(r=>r.ohm===value);
  const wch=q.mcu===wchModel;
  if(m.uart)port('J2','uart','UART',['TX','RX','GND'],wch?1124:978,wch?482:574);
  if(m.sensorAddress)port('J3','sensor','I2C sensor',['VDD','SDA','SCL','GND'],177,335);
  if(m.display)port('J4','display',q.spi?'SPI display':'I2C display',
    q.spi?['VDD','SCK','MISO','MOSI','CS_N','DC','GND']:['VDD','SDA','SCL','GND'],627,325);
  if(m.key){
    port('J5','key','Button',['KEY','GND'],959,337);
    add('R4',res(10000),'Key pull',['VDD','KEY'],1052,322,90);
  }
  if(m.indicator){
    port('J7','indicator','LED',['LEDA','LEDK'],1130,201);
    add('Q1',transistor,'LED driver',['GATE','GND','LEDK'],965,180);
    add('R5',res(1000),'Gate',['CTRL','GATE'],651,186);
    add('R6',res(100000),'Off',['GATE','GND'],820,181,90);
    add('R7',res(1000),'Limit',['VDD','LEDA'],1028,105);
  }
  // Count the return pin in every bank. Pack six spare signals only
  // when a third header would overfill the available board edges.
  const span=wch&&spares.length>10&&ports.length===6?6:5;
  for(let i=0;i<spares.length;i+=span){
    const edge=['right','top','bottom','left'].map(e=>[e,ports.filter(p=>p.edge===e).length])
      .sort((a,b)=>a[1]-b[1])[0];
    if(edge[1]>=2)throw Object.assign(Error('BUS_HEADER_LIMIT'),{code:'BUS_HEADER_LIMIT'});
    const [x,y]=[[206,167],[426,167],[878,485]][i/span];
    port('J'+(8+i/span),null,'Spare IO',[...spares.slice(i,i+span),'GND'],x,y,edge[0]);
  }
}

export function moduleLoad(m){
  if(!m)return {};
  const keyMA=m.key?3.465/9.9:0;
  const indicatorMA=m.indicator?3.465/.99:0;
  // Include the transient gate-resistor current and a shorted LED.
  const localMA=keyMA+indicatorMA*2;
  return {moduleBudget:{keyMA,indicatorMA,gatePeakMA:indicatorMA,localMA}};
}
