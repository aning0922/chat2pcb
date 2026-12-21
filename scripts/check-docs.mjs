import {readFile,access} from 'node:fs/promises';
import path from 'node:path';import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const allow=JSON.parse(await readFile(path.join(root,'release-files.json'))),pkg=JSON.parse(await readFile(path.join(root,'package.json')));
const issues=[];
const runtimeDocs=new Set(allow.runtime);
const rootDocs=new Set(allow.runtimeRoot);
const slug=s=>s.toLowerCase().replace(/<[^>]+>/g,'').replace(/[^\p{L}\p{N}\s_-]/gu,'').replace(/\s/g,'-');
// Markdown links and GitHub picture fallbacks must survive both kinds of ZIP.
function targets(text) {
 return [
  ...Array.from(text.matchAll(/!?\[[^\]]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g), m=>m[1]),
  ...Array.from(text.matchAll(/<(?:img|source|a)\s[^>]*?\b(?:srcset|src|href)="([^"]+)"/gi), m=>m[1])
 ];
}
for(const name of allow.source.filter(p=>p.endsWith('.md'))){
 const text=await readFile(path.join(root,name),'utf8');
 if((text.match(/^```/gm)??[]).length%2)issues.push({path:name,kind:'unclosed-code-fence'});
 for(const target of targets(text)){
  if(/^[a-z]+:/i.test(target))continue;
  const [rel,anchor]=target.split('#'),full=path.resolve(path.dirname(path.join(root,name)),rel||path.basename(name));
  if(!full.startsWith(root+path.sep)){issues.push({path:name,kind:'outside-root-link'});continue;}
  const destPath=path.relative(root,full);
  if(!allow.source.includes(destPath))issues.push({path:name,kind:'unpackaged-source-link',target});
  for(const files of [runtimeDocs,rootDocs]){
   if(files.has(name)&&!files.has(destPath))issues.push({path:name,kind:'unpackaged-link',target});
  }
  try{await access(full);}catch{issues.push({path:name,kind:'missing-link',target});continue;}
  if(anchor&&full.endsWith('.md')){
   const dest=await readFile(full,'utf8'),anchors=[...dest.matchAll(/^#{1,6}\s+(.+)$/gm)].map(x=>slug(x[1]));
   if(!anchors.includes(decodeURIComponent(anchor)))issues.push({path:name,kind:'missing-anchor',target});
  }
 }
}
const read=name=>readFile(path.join(root,name),'utf8');
const zh=await read('README.zh-CN.md'),en=await read('README.md');
const zhRef=await read('docs/mcp.zh-CN.md'),enRef=await read('docs/mcp.en.md');
const catalog = JSON.parse(await readFile(path.join(root, 'tests/fixtures/public-tools.json'), 'utf8'));
const expectedTools = catalog.map(tool => tool.name).sort();
for(const [name,text,other,reference]of [['README.zh-CN.md',zh,'README.md',zhRef],['README.md',en,'README.zh-CN.md',enRef]]){
 const links = new Set(targets(text));
 const images = new Set([
  ...Array.from(text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g), m => m[1]),
  ...Array.from(text.matchAll(/<(?:img|source)\s[^>]*?\b(?:srcset|src)="([^"]+)"/gi), m => m[1])
 ]);
 const demo = 'https://aning0922.github.io/chat2pcb/' + (name === 'README.md' ? '' : '?lang=zh');
 if (!links.has(demo) || !links.has(demo + '#inspect')) issues.push({path:name,kind:'demo-link-missing'});
 for (const file of Object.keys(allow.reviewedImages)) {
  if (file.endsWith('.webp') && file.includes('-zh') !== (name === 'README.zh-CN.md')) continue;
  if (!images.has(file)) issues.push({path:name,kind:'gallery-image-missing',file});
 }
 const listedTools = [...reference.matchAll(/^- `(jlc_eda_[a-z0-9_]+)`/gm)].map(match => match[1]).sort();
 if (JSON.stringify(listedTools) !== JSON.stringify(expectedTools)) {
  issues.push({path: name, kind: 'tool-directory-mismatch', listed: listedTools.length,
   missing: expectedTools.filter(tool => !listedTools.includes(tool)),
   unexpected: listedTools.filter((tool, index) => !expectedTools.includes(tool) || tool === listedTools[index - 1])});
 }
 const required = [
  pkg.version, '37', '70.2 mA', 'docs/assets/shared-routing.svg',
  `https://github.com/aning0922/${pkg.name}/releases/download/v${pkg.version}/${pkg.name}-${pkg.version}-runtime.zip`,
  './jlc-eda design-board examples/design-board/panel.json',
  './jlc-eda design-board examples/design-board/filter.json'
 ];
 if (!text.startsWith('<p align="center">') || !text.split('</p>')[0].includes('alt="Chat2PCB"') || required.some(value => !text.includes(value))) {
  issues.push({path:name,kind:'missing-shared-facts'});
 }
 if(!links.has(other))issues.push({path:name,kind:'language-switch-missing'});
 if(/shields\.io|badge\.svg|actions\/workflows\/.*badge/.test(text))issues.push({path:name,kind:'unverified-badge'});
}
const blocks=s=>[...s.matchAll(/```sh\n([\s\S]*?)```/g)].map(m=>m[1]);
if(JSON.stringify(blocks(zh))!==JSON.stringify(blocks(en)))issues.push({kind:'bilingual-shell-commands-differ'});
const calls = s => [...s.matchAll(/^```json\n([\s\S]*?)^```/gm)].map(match => JSON.parse(match[1]));
if (JSON.stringify(calls(zhRef)) !== JSON.stringify(calls(enRef))) issues.push({kind: 'bilingual-mcp-examples-differ'});
const commands=s=>s.match(/`\.\/jlc-eda (?:setup|start) [^`]+`/g)??[];
if(commands(en).length!==6||JSON.stringify(commands(en))!==JSON.stringify(commands(zh)))issues.push({kind:'client-commands-differ'});
if(!enRef.includes('tools/list')||!calls(enRef).length)issues.push({kind:'mcp-examples-missing'});
for (const file of allow.source.filter(name=>name.endsWith('.svg'))) {
 const svg=await read(file);
 if(/<script|<foreignObject|href="https?:/i.test(svg)||!svg.includes('<title')||!svg.includes('<desc')) {
  issues.push({path:file,kind:'svg-accessibility-or-external-content'});
 }
}
console.log(JSON.stringify({status:issues.length?'failed':'passed',version:pkg.version,markdownFiles:allow.source.filter(x=>x.endsWith('.md')).length,bilingualCommandBlocks:blocks(zh).length,issues},null,2));
if(issues.length)process.exitCode=1;
