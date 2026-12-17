import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {lstat, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {csv, sha} from './manufacturing-files.mjs';

const worker = fileURLToPath(new URL('../scripts/review-dfm.py', import.meta.url));
const run = promisify(execFile);
const outputs = ['report.json', 'findings.csv', '制造几何复核.md'];
const inputs = ['fabrication.zip', 'pcb-document.json', 'routing.json'];
const labels = {mask_web:'细阻焊桥', open_via_in_paste:'孔口与锡膏开窗相交', component_ring:'元件镀孔铜环',
  silk_overlap:'丝印压开窗', silk_near:'丝印接近开窗', silk_outside_board:'板框外丝印', silk_stroke_width:'丝印细笔画'};
const fail = (code, message = code, status = 'unknown') => { throw Object.assign(new Error(message), {code, status}); };
const json = value => JSON.stringify(value, null, 2) + '\n';

export function formatDfm(report) {
  const summary = {};
  const rows = [['面别','类别','位号与焊盘','X mm','Y mm','净距 mm','铜环 mm','交叠或越界面积 mm²','笔画宽 mm','笔画数','过孔 ID','网络']];
  for (const [face, {findings, ...counts}] of Object.entries(report.faces)) {
    summary[face] = counts;
    for (const f of findings) {
      rows.push([face === 'top' ? '顶面' : '底面', labels[f.kind], f.pads.join(' / '), ...f.xyMm,
        f.gapMm, f.ringMm, f.overlapMm2 ?? f.areaMm2, f.widthMm, f.strokeCount, f.nativeVia, f.net]);
    }
  }
  const lines = ['# 外层制造几何复核', '', '原生制造 ZIP 的 SHA-256 为 `'+report.inputSha256['fabrication.zip']+'`。',
    '', '| 面别 | 孔口与锡膏相交 | 细阻焊桥 | 元件最薄铜环与位置 | 丝印压开窗 | 距开窗不足 0.15 mm，含相交 | 板框外丝印 mm² |',
    '|---|---:|---:|---|---:|---:|---:|'];
  for (const [face,s] of Object.entries(summary)) {
    const r = s.minimumComponentRing;
    const ring = r ? r.ringMm.toFixed(4)+' mm，'+r.pads.join('/')+' ('+r.xyMm.join(', ')+')' : '无元件镀孔';
    lines.push('| '+[face==='top'?'顶面':'底面', s.openViaInPaste, s.maskWebBelowLimit, ring, s.silkOverlapOpenings,
      s.silkWithinLimitOpenings, s.silkOutsideBoardAreaMm2].join(' | ')+' |');
  }
  lines.push('', '测量单位为 mm，采用制造文件的原点和坐标。孔形取自主镀孔 NC，其中槽长包含两端圆弧。阻焊桥按相邻独立开窗实边之间的最小距离测量，丝印按实际油墨与开窗复核。',
    '', '筛查值为阻焊桥 0.10 mm、丝印至开窗 0.15 mm、元件外层孔环 0.20 mm。CSV 列出整板定位，丝印统计按受影响的开窗去重。同宽细笔画按宽度汇总并列出一处坐标。工厂需结合所选叠层、镀槽与钢网工艺签收。',
    '', '[问题定位 CSV](findings.csv) · [逐项测量 JSON](report.json)', '');
  return {summary, csv:csv(rows), markdown:lines.join('\n')};
}

export async function reviewDfm(root, journal, sourcePath) {
  const dir = root+'-dfm', manifestPath = path.join(dir, 'manifest.json');
  const sealed = Object.fromEntries(journal.manifest.map(f=>[f.path, f.sha256]));
  const inputSha256 = Object.fromEntries(inputs.map(k=>[k,sealed[k]]));
  if (inputs.some(k=>!sealed[k]) || sealed['fabrication.zip']!==journal.exports.gerber.sha256) fail('MANUFACTURE_DFM_CAPTURE_UNBOUND');
  const binding = {revision:1, workerSha256:sha(await readFile(worker)), sourceSha256:journal.sourceSha256, inputSha256};
  const result = (summary, reused) => ({status:'ok', reviewCompleted:true, nativeExportReplayed:false, manufacturingReady:false,
    sourceSha256:journal.sourceSha256, gerberSha256:inputSha256['fabrication.zip'], reviewDirectory:dir,
    manifestPath, reportPath:path.join(dir,outputs[0]), findingsPath:path.join(dir,outputs[1]), summary, reusedVerifiedReview:reused});
  async function checkExisting() {
    let stat;
    try { stat = await lstat(dir); } catch(e) { if(e.code==='ENOENT') return; throw e; }
    if (!stat.isDirectory()) fail('MANUFACTURE_DFM_OUTPUT_CONFLICT');
    const manifest = await readFile(manifestPath,'utf8').then(JSON.parse).catch(()=>fail('MANUFACTURE_DFM_OUTPUT_CONFLICT'));
    if (JSON.stringify(manifest.binding)!==JSON.stringify(binding)) fail('MANUFACTURE_DFM_SOURCE_CONFLICT');
    for (const name of outputs) {
      const f=path.join(dir,name);
      if (!(await lstat(f)).isFile() || sha(await readFile(f))!==manifest.files?.[name]) fail('MANUFACTURE_DFM_REPORT_CHANGED');
    }
    const report=JSON.parse(await readFile(path.join(dir,outputs[0]),'utf8'));
    return result(formatDfm(report).summary, true);
  }
  const existing = await checkExisting();
  if (existing) return existing;
  let stdout;
  try {
    ({stdout} = await run('uv',['run','--offline','--python','3.12','--script',worker,root],
      {timeout:290000,maxBuffer:32*1024*1024,windowsHide:true,encoding:'utf8'}));
  } catch(e) {
    if (e.code==='ENOENT' || /offline mode|No interpreter found|No solution found|No .*Python.*found/i.test(e.stderr??''))
      fail('MANUFACTURE_DFM_RUNTIME_REQUIRED','Prepare the documented uv CAM environment, then repeat review_dfm.','needs_input');
    const detail=(e.stderr??'').trim().split('\n').slice(-1)[0];
    fail('MANUFACTURE_DFM_GEOMETRY_INCOMPLETE',detail || 'CAM geometry review did not complete.');
  }
  const report = JSON.parse(stdout);
  for (const name of inputs) {
    if (report.inputSha256?.[name]!==sealed[name] || sha(await readFile(path.join(root,name)))!==sealed[name]) fail('MANUFACTURE_DFM_INPUT_CHANGED');
  }
  if (sha(await readFile(sourcePath))!==binding.sourceSha256) fail('MANUFACTURE_DFM_INPUT_CHANGED');
  const formatted=formatDfm(report), payload=[json({...report, sourceSha256:binding.sourceSha256}), formatted.csv, formatted.markdown];
  const tmp=await mkdtemp(dir+'.tmp-');
  try {
    const files={};
    for (const [i,name] of outputs.entries()) {
      await writeFile(path.join(tmp,name),payload[i]); files[name]=sha(Buffer.from(payload[i]));
    }
    await writeFile(path.join(tmp,'manifest.json'),json({binding,files}));
    const winner=await checkExisting();
    if (winner) return winner;
    try { await rename(tmp,dir); }
    catch(e) { if (!['EEXIST','ENOTEMPTY'].includes(e.code)) throw e; return await checkExisting() ?? fail('MANUFACTURE_DFM_OUTPUT_CONFLICT'); }
    return result(formatted.summary,false);
  } finally { await rm(tmp,{recursive:true,force:true}); }
}
