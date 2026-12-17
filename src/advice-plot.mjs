import path from 'node:path';
import {escape as e} from './diy-report.mjs';
import {need,read} from './confirmation-record.mjs';

const mm=n=>+(n*.0254).toFixed(5);
const xy=([x,y])=>mm(x)+','+mm(-y);
const paint=(n,net,gate)=>n===net?'#ffb638':n===gate?'#f5dd87':['VDD','VIN'].includes(n)?'#4cd0d7':'#819ba5';

function draw(row,doc,board,driver,outline,net,all){
  const target=new Set([...driver.loop.drive,...driver.loop.local,...driver.loop.returns.flat()]);
  const color=n=>driver.loop.targets?.includes(n)?'#ffb638':paint(n,driver.loop.targets?null:net,driver.loop.gateNet);
  const items=board.objects;
  const lines=items.filter(t=>t.kind==='Line'),vias=items.filter(t=>t.kind==='Via');
  need(vias.length===row.vias&&Math.abs(lines.reduce((v,t)=>v+Math.hypot(t.startX-t.endX,t.startY-t.endY)*.0254,0)-
    row.totalMm)<.001,'ADVICE_COPPER');
  const faces=[2,1].map(l=>{
    const tracks=lines.filter(t=>t.layer===l).map(t=>
      '<path stroke="'+color(t.net)+'" stroke-width="'+mm(t.lineWidth)+'" d="M'+xy([t.startX,t.startY])+' L'+xy([t.endX,t.endY])+'"><title>'+
      e(t.net)+' · L'+l+'</title></path>').join('');
    const lands=doc.components.flatMap(c=>c.pins.filter(p=>p.layer===l||p.layer===12).map(p=>{
      const [shape,w,h]=p.padShape,ref=c.designator+'.'+p.number;
      const r=['ROUND','OVAL','ELLIPSE'].includes(shape)?mm(Math.min(w,h)/2):0;
      return '<g transform="translate('+xy([p.x,p.y])+') rotate('+(-p.rotation)+')"><title>'+e(ref)+' · '+e(p.net)+
        '</title><rect x="'+mm(-w/2)+'" y="'+mm(-h/2)+'" width="'+mm(w)+'" height="'+mm(h)+'" rx="'+r+'" fill="'+color(p.net)+'"/>'+
        (p.hole?'<circle r="'+mm(p.hole[1]/2)+'" fill="#061c22"/>':'')+
        (target.has(ref)?'<circle r="1.05" stroke="#fff" stroke-width=".065" fill="none"/>':'')+'</g>';
    })).join('');
    const back=(all??[driver.paths[0]]).map((p,i)=>p.path.legs.filter(t=>t.layer===l).map(t=>
      '<polyline '+(all?'data-return="'+i+'" ':'')+'points="'+t.points.map(xy).join(' ')+'" fill="none" stroke="#a2ef73" stroke-width=".18"/>').join('')).join('');
    return '<g class="plane'+l+'"><g fill="none" stroke-linecap="round">'+tracks+'</g>'+lands+
      '<g class="return">'+back+'</g></g>';
  }).join('');
  const holes=vias.map(t=>'<circle cx="'+mm(t.x)+'" cy="'+mm(-t.y)+'" r="'+mm((t.diameter+t.holeDiameter)/4)+
    '" fill="#061c22" stroke="'+color(t.net)+'" stroke-width="'+mm((t.diameter-t.holeDiameter)/2)+'"><title>'+e(t.net)+' · '+
    mm(t.holeDiameter)+' mm</title></circle>').join('');
  return '<svg viewBox="0 0 '+outline.widthMM+' '+outline.heightMM+'" role="img" aria-label="重开走线 '+row.id+'">'+faces+holes+'</svg>';
}

// Both panels share the same viewBox and board-side orientation. No
// transform is inferred from thumbnails or a convenience preview.
export async function advicePlot(dir,d,outline,expanded=false){
  if(!d.rows.length)return '';
  const comparison=d.rows[0];
  const returns=expanded?d.original.returns.map((a,i)=>{
    const b=comparison.returns.find(p=>p.start===a.start&&p.end===a.end);
    need(b,'ADVICE_RETURN');
    return {i,a,b,delta:b.mm-a.mm};
  }).sort((x,y)=>Math.abs(y.delta)-Math.abs(x.delta)):[];
  const select=expanded?'<p><label>回程 <select id="path" style="max-width:100%">'+returns.map(({i,a,b})=>
    '<option value="'+i+'">'+e(a.start+' → '+a.end)+' · '+a.mm.toFixed(2)+' → '+b.mm.toFixed(2)+' mm</option>').join('')+
    '</select></label></p>':'';
  const panels=await Promise.all([d.original,...d.rows].map(async row=>{
    const root=path.dirname(path.dirname(row.board)),folder=path.join(root,'reopened');
    const [board,doc]=await Promise.all(['routing','pcb-document'].map(k=>read(path.join(folder,k+'.json'))));
    const driver=row.id?(await read(path.join(root,'tested.json'))).driver:d.baselineReturn;
    need(row.sha256===driver.board&&board.layers===2,'ADVICE_BINDING');
    let paths;
    if(expanded){
      const v=await read(path.join(root,'verification.json'));
      need(v.seal===row.seal&&v.sha256===row.sha256,'ADVICE_BINDING');
      const records=[...v.reference.returnPaths,...driver.paths];
      paths=d.original.returns.map(r=>{
        const t=records.filter(p=>p.start===r.start&&p.end===r.end);
        need(t.length===1&&row.returns.some(p=>p.start===r.start&&p.end===r.end&&p.mm===t[0].path.projectedMm),
          'ADVICE_RETURN');
        return t[0];
      });
    }
    return '<div data-variant="'+row.id+'"'+(!row.id||row.id===(d.selected||d.rows[0].id)?'':' hidden')+'>'+
      '<b>'+e(row.id?'第 '+row.id+' 组':'原版')+'　'+row.totalMm.toFixed(3)+' mm · '+row.vias+' 孔</b>'+
      draw(row,doc,board,driver,outline,d.net,paths)+'</div>';
  }));
  return '<section id="paired"><style>#paired svg{display:block;width:100%;background:#082631;border-radius:8px;margin-top:8px}'+
    '#paired select{font:inherit;color:inherit;padding:5px;border:1px solid #aaa;border-radius:6px;background:white}'+
    '#paired .boards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}'+
    '#paired[data-side="1"] .plane2,#paired[data-side="2"] .plane1,#paired.hideReturn .return{display:none}'+
    '#paired[data-side="both"] .plane2 path{stroke-dasharray:.52 .24}'+
    '@media(max-width:650px){#paired .boards{grid-template-columns:1fr}}</style>'+
    '<h2>同板框实测走线</h2><label>对照组 <select id="variant">'+d.rows.map(t=>
      '<option value="'+t.id+'"'+(t.id===d.selected?' selected':'')+'>第 '+t.id+' 组</option>').join('')+'</select></label>　'+
    '<label>查看 <select id="side"><option value="both">两层叠加</option><option value="1">顶层</option><option value="2">底层</option></select></label>　'+
    select+'<label><input type="checkbox" checked id="back"> 显示回地</label><p>橙色 '+e(d.loop.targets?.join(' / ')??d.net)+'，青色供电，绿色为地铜可行回程。'+
    '顶视图，叠加时底层虚线，白圈标记相关焊盘。图中省略铺铜面，焊盘为定位示意。</p><div class="boards">'+panels.join('')+'</div>'+
    '<script>(()=>{const root=document.getElementById("paired"),pick=id=>root.querySelector("#"+id);function show(){'+
    'for(const b of root.querySelectorAll("[data-variant]"))b.hidden=b.dataset.variant!=="0"&&b.dataset.variant!==pick("variant").value;'+
    (expanded?'for(const p of root.querySelectorAll("[data-return]"))p.style.display=p.dataset.return===pick("path").value?"":"none";':'')+
    'root.dataset.side=pick("side").value;root.classList.toggle("hideReturn",!pick("back").checked)}'+
    'root.addEventListener("change",show);show()})()</script></section>';
}
