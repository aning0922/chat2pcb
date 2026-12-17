// CH32V003DS0 v1.7, TSSOP20 only. Alternate-function labels with a
// trailing underscore are remapped pins, not the power-on routing.
export const wchModel='CH32V003F4P6';
export const wchPart={kind:'controller',manufacturerPart:wchModel,supplierId:'C5187096',
  package:'TSSOP-20_L6.5-W4.4-P0.65-LS6.4-BL',pins:20,url:'https://www.lcsc.com/product-detail/C5187096.html',
  functions:['PD4','PD5','PD6','PD7','PA1','PA2','VSS','PD0','VDD','PC0',
    'PC1','PC2','PC3','PC4','PC5','PC6','PC7','PD1','PD2','PD3']};
export const wchReferences=[
  ['沁恒 CH32V003DS0 · TSSOP20 引脚、复用、电源与复位','https://www.wch.cn/downloads/CH32V003DS0_PDF.html'],
  ['CH32V003DS0 V1.7 · 第 2、3 章','https://atta.szlcsc.com/upload/public/pdf/source/20250604/86DFE64B14CD7099775DB96D45CE90A6.pdf']
];
const aliases={2:['UTX'],3:['URX'],4:['NRST'],11:['SDA','NSS'],12:['SCL'],15:['SCK'],16:['MOSI'],17:['MISO'],18:['SWIO']};
export function wchPin(number,name){
  const tokens=name.split('/');
  return (aliases[number]??[]).every(t=>tokens.includes(t))?tokens[0]:null;
}
export function wchPad(number,pad){
  const x=((number<=10?number:21-number)-5.5)*.65;
  return pad.shape==='OVAL'&&pad.layerIds?.length===1&&pad.layerIds[0]===1&&pad.rotation===0&&
    Math.abs(pad.x*.0254-x)<.002&&Math.abs(pad.y-(number<=10?-113.03:113.03))<.02&&
    Math.abs(pad.width-14.331)<.02&&Math.abs(pad.height-68.583)<.02;
}
export function wchMapping(q){
  const used={VSS:'GND',VDD:'VDD',PD1:'SWIO',PD7:'NRST'};
  if(q.modules.key)used.PD4='KEY';
  if(q.modules.indicator)used.PD0='CTRL';
  if(q.modules.uart)Object.assign(used,{PD5:'TX',PD6:'RX'});
  if(q.i2c)Object.assign(used,{PC1:'SDA',PC2:'SCL'});
  // PC1 is also NSS. Software NSS management leaves PC1 available for SDA.
  if(q.spi)Object.assign(used,{PC3:'CS_N',PC4:'DC',PC5:'SCK',PC6:'MOSI',PC7:'MISO'});
  return {signals:wchPart.functions.map(p=>used[p]??p),spares:wchPart.functions.filter(p=>!used[p])};
}
export function wchSupply({ldo,port,add,capacitors,regulator,reservoir}){
  const local=capacitors.find(c=>c.nF===100);
  if(ldo)add('U2',regulator,'3V3 LDO',['GND','VDD','VIN'],245,487);
  add('C1',local,'MCU bypass',['VDD','GND'],501,482,90);
  add('C2',reservoir,'Input',[ldo?'VIN':'VDD','GND'],82,482,90);
  if(ldo)add('C3',reservoir,'Output',['VDD','GND'],398,482,90);
  add('C4',local,'Reset',['NRST','GND'],622,482,90);
  port('J6','swio','SWIO + reset',['VDD','SWIO','GND','NRST'],1124,615);
}
