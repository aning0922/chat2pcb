import { constants } from 'node:fs';
import { access, link, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { canonicalTarget, signedProfile, profileId } from './profile.mjs';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const server = path.join(root, 'dist/server.mjs');
const directory = await canonicalTarget(path.resolve(process.env.JLC_EDA_CONFIG_DIR || path.join(homedir(), '.jlc-eda/clients')));
const files = new Map([['codex', 'codex.toml'], ['claude', 'claude.json'], ['dsh', 'dsh.yaml']]);
const [action = 'help', client, ...args] = process.argv.slice(2);
const print = value => console.log(JSON.stringify(value, null, 2));

async function findExecutable(name) {
  const candidates = (process.env.PATH ?? '').split(path.delimiter)
    .filter(path.isAbsolute).map(dir => path.join(dir, name));
  if (name === 'dsh' && process.platform === 'darwin') {
    candidates.push('/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh');
  }
  for (const file of candidates) {
    try {
      await access(file, constants.X_OK);
      return file;
    } catch { /* Try the next PATH entry. */ }
  }
  return null;
}

// The launcher passes the absolute Node and server paths as separate arguments.
// A native profile can also be used directly, independently of this launcher.
function profile(host) {
  return signedProfile(id => renderProfile(host, id));
}

function renderProfile(host, id) {
  const env = { JLC_EDA_EXPECTED_VERSION: version, JLC_EDA_PROFILE_ID: id,
    JLC_EDA_PROFILE_FILE: path.join(directory, files.get(host)) };
  if (process.env.JLC_EDA_HEADLESS_ONLY==='1') env.JLC_EDA_HEADLESS_ONLY='1';
  if (process.env.JLCEDA_CLI_PATH) env.JLCEDA_CLI_PATH = process.env.JLCEDA_CLI_PATH;
  if (process.env.JLCEDA_EDITOR_TMPDIR) env.JLCEDA_EDITOR_TMPDIR = process.env.JLCEDA_EDITOR_TMPDIR;
  if (process.env.JLCEDA_PLACEMENT_ENGINE) env.JLCEDA_PLACEMENT_ENGINE = process.env.JLCEDA_PLACEMENT_ENGINE;
  const options = { command: process.execPath, args: [server], env };
  if (host === 'codex') {
    const tomlEnv = Object.entries(env).map(([k,v]) => k+' = '+JSON.stringify(v)).join(', ');
    return 'mcp_servers.jlc_eda = { command = '+JSON.stringify(options.command)+
      ', args = '+JSON.stringify(options.args)+', env = { '+tomlEnv+' }, tool_timeout_sec = 360 }\n';
  }
  if (host === 'claude') {
    return JSON.stringify({mcpServers: {jlc_eda: {type:'stdio', ...options}}}, null, 2)+'\n';
  }
  const config = {serverName:'jlc_eda', transport:'stdio', ...options, toolCallTimeoutMs:360000, expandTemplates:false};
  const entry = {id:'mcp-jlc-eda', name:'@deepseek-ai/dsh-mcp-client', config};
  return JSON.stringify([{insert:[entry]}], null, 2)+'\n';
}

async function inspect(host) {
  const file = path.join(directory, files.get(host));
  let state = 'missing';
  try {
    const meta = await lstat(file);
    if (!meta.isFile()) throw Error('配置路径不是普通文件，请选择独立的 JLC_EDA_CONFIG_DIR。');
    const text = await readFile(file, 'utf8');
    if (text === profile(host)) state = 'ready';
    else if (profileId(text)) state = 'stale';
    else state = 'foreign';
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const executable = await findExecutable(host);
  let nextAction = './jlc-eda start '+host;
  if (state !== 'ready') nextAction = './jlc-eda setup '+host+' --apply';
  if (!executable) nextAction = '请安装 '+host+' 或把其命令行程序加入 PATH。';
  if (state === 'foreign') nextAction = '请保留已有文件，指定其他 JLC_EDA_CONFIG_DIR。';
  return {host, executable, file, state, nextAction};
}

async function configure(info) {
  if (args.length > 1 || (args.length && args[0] !== '--apply')) throw Error('只支持可选参数 --apply。');
  const remove = action === 'remove';
  const content = profile(client);
  if (!args.length) {
    print({...info, version, preview:action, configuration:remove ? undefined : content,
      apply:'./jlc-eda '+action+' '+client+' --apply'});
    return;
  }
  if (info.state === 'foreign') throw Error(info.nextAction);
  if (remove) {
    if (info.state !== 'missing') await rm(info.file);
  } else if (info.state !== 'ready') {
    await mkdir(directory, {recursive:true, mode:0o700});
    const temporary = info.file+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(temporary, content, {flag:'wx', mode:0o600});
      if (info.state === 'missing') await link(temporary, info.file);
      else await rename(temporary, info.file);
    } finally {
      await rm(temporary, {force:true});
    }
  }
  const result = await inspect(client);
  print({...result, version, action});
}

async function start(info) {
  if (!info.executable || info.state !== 'ready') throw Error(info.nextAction);
  let flags;
  if (client === 'codex') flags = ['-c', profile(client).trim()];
  if (client === 'claude') flags = ['--mcp-config', info.file];
  if (client === 'dsh') {
    const mode = args[0] === '--profile' ? args.splice(0,2)[1] : 'tui';
    if (!mode) throw Error('请指定 dsh profile，例如 --profile headless。');
    flags = ['--profile', mode, '--patch', info.file];
  }
  const child = spawn(info.executable, [...flags, ...args], {stdio:'inherit'});
  const stop = () => child.kill('SIGTERM');
  process.once('SIGTERM', stop);
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1); });
}

async function engineInfo() {
  const file = process.env.JLCEDA_PLACEMENT_ENGINE || await findExecutable('easyeda');
  if (!file) return {status:'missing', nextAction:'可继续检查工程。需要离线摆件时再配置 easyeda。'};
  try {
    const options = {timeout:4000, maxBuffer:128*1024};
    const {stdout} = await run(file, ['--version'], options);
    const help = await run(file, ['pcb','layout','--help'], options);
    const commands = ['simulate','solve','check','render'].filter(c => help.stdout.split('\n').some(s => s.trim().startsWith(c+' ')));
    return {status:commands.length===4?'available':'limited', version:stdout.trim(), commands};
  } catch {
    return {status:'unavailable', nextAction:'请检查 JLCEDA_PLACEMENT_ENGINE 的路径、版本和执行权限。'};
  }
}

async function main() {
  if (action === '--version') return console.log(version);
  if (['help','--help','-h'].includes(action)) {
    return console.log('CopperBrief · 嘉立创小板助手 '+version+'  ·  Node.js 20+\n'+
      '  ./jlc-eda doctor                    检查环境和连接\n'+
      '  ./jlc-eda setup codex|claude|dsh    预览配置，加 --apply 安装或更新\n'+
      '  ./jlc-eda status                    查看三个独立配置\n'+
      '  ./jlc-eda start codex|claude|dsh    用所选助手启动新会话\n'+
      '  ./jlc-eda remove codex|claude|dsh   预览移除，加 --apply 生效\n'+
      '  ./jlc-eda example                   创建空白模板与 RC 示例指引\n'+
      '  ./jlc-eda benchmark-board 请求文件   双层成品板四组离线评测，不调用编辑器\n'+
      '  ./jlc-eda improve-reference 请求文件 基于实测地铜缺口重布，重铺后比较\n'+
      '  ./jlc-eda revise-board 请求文件      依据器件约束生成独立修订候选并复核\n'+
      '  ./jlc-eda pour-board 请求文件        在隐藏副本原生铺地、重铺并复核制造铜\n'+
      '  ./jlc-eda accept-board 请求文件      分开复核软件结果、设计参数和实物工艺\n'+
      '  ./jlc-eda design-board 请求文件      主控测温与低压信号板选料、建图和布板，默认只计算\n'+
      '  ./jlc-eda auto-board 请求文件        隐藏副本自动摆件与布线，默认只预览\n'+
      '  ./jlc-eda optimize-batch 请求文件    从已核实的未布线布局离线比较同网起点\n'+
      '  ./jlc-eda verify-solver 快照文件     双层无铜板的一组供电和回地试算\n'+
      '  ./jlc-eda work-status 工作目录      只读查询上次任务和未决操作\n'+
      '  ./jlc-eda mcp                       启动标准输入输出服务');
  }
  if (action === 'example') {
    return console.log('1. 在嘉立创专业版新建本地工程，保留一块板、一页空白原理图和空 PCB。\n'+
      '2. 另存为 blank.eprj2 并关闭。为工作副本选择一个尚不存在的目录。\n'+
      '3. 在助手中输入“先检查环境，按 RC 示例从我的空白模板创建副本，先预览并核对 8 件、13 脚、3 网。”\n'+
      '连接表与预期结果见 '+path.join(root,'examples/rc-filter/README.md')+'\n'+
      '在浏览器打开示意图 '+path.join(root,'docs/assets/rc-filter.svg'));
  }
  if (action === 'work-status') {
    if (!client || args.length) throw Error('请提供一个工作目录，路径含空格时使用引号。');
    const file = path.resolve(client, 'work-project.json');
    const record = JSON.parse(await readFile(file,'utf8'));
    const actions = Object.entries(record.actions ?? {}).map(([key,a])=>({key,state:a.state}));
    return print({file, requestId:record.requestId, kind:record.kind, binding:record.bindingStatus,
      open:record.taskOpenAttempt?.state, finish:record.finish?.state, actions,
      nextAction:'这是磁盘工作记录。请核对原请求与现场，未决操作不能直接重发。'});
  }
  if (action === 'doctor' || action === 'status') {
    const clients = await Promise.all([...files.keys()].map(inspect));
    if (action === 'status') return print({version, clients});
    const {stdout} = await run(process.execPath,[path.join(root,'dist/cli.mjs'),'doctor'],{timeout:20000})
      .catch(error => { if (error.stdout) return error; throw error; });
    const result = JSON.parse(stdout);
    print({...result, runtimeVersion:version, platform:process.platform, nodeVersion:process.versions.node,
      nextAction:result.nextAction ?? result.message ?? '请检查嘉立创环境，重新运行 ./jlc-eda doctor。',
      clients, placementEngine:await engineInfo()});
    if (!['ok','needs_ui'].includes(result.status) || result.pluginVersion!==version) process.exitCode = 1;
    return;
  }
  if (!files.has(client)) throw Error('请选择 codex、claude 或 dsh。');
  const info = await inspect(client);
  if (action === 'start') return start(info);
  if (action === 'setup' || action === 'remove') return configure(info);
  throw Error('未知操作，请运行 ./jlc-eda help。');
}

main().catch(error => {
  console.error(error.stdout?.trim() || error.message);
  process.exitCode = 1;
});
