import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, win32 } from 'node:path'

// npm.cmd cannot be invoked with execFile on current Node for Windows.
// Use the npm CLI that launched this script, preserving every path argument.
export function npmPack(args) {
  const cli = process.env.npm_execpath || join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js')
  const [file, prefix] = existsSync(cli) ? [process.execPath,[cli]] : ['npm',[]]
  const output = execFileSync(file,[...prefix,'pack','--json','--ignore-scripts',...args],{encoding:'utf8'})
  return JSON.parse(output)[0]
}

export function windowsDsh(env, exists = existsSync) {
  const configured = env.DSH_BIN?.replace(/^"|"$/g,'')
  const search = (env.PATH || env.Path || '').split(';').filter(Boolean).map(p => p.replace(/^"|"$/g,''))
  const roots = [env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Programs'),env.ProgramFiles,
    env['ProgramFiles(x86)']].filter(Boolean)
  const names = configured ? [configured] : ['dsh.exe','dsh.cmd','dsh.bat']
  const candidates = configured && /[\\/]/.test(configured) ? [configured] :
    search.flatMap(dir => names.map(name => win32.join(dir,name)))
  if (!configured) {
    for (const root of roots) {
      for (const folder of ['DeepSeek Harness','deepseek-harness']) {
        candidates.push(win32.join(root,folder,'resources/runtime/cli/bin/dsh.cmd'))
      }
    }
  }
  const file = candidates.find(path => exists(path))
  if (!file) throw new Error('找不到 DSH。请将 DSH_BIN 设为 dsh.cmd 的完整路径。')
  if (!/\.(cmd|bat)$/i.test(file)) return {file, prefix:[], env}

  // Mirror the installed desktop launcher without cmd.exe reinterpreting
  // whitespace or metacharacters. The Electron child owns the server PID.
  const resources = win32.resolve(win32.dirname(file),'../../..')
  const exe = win32.join(resources,'..','DeepSeek Harness.exe')
  const archive = win32.join(resources,'app.asar')
  if (exists(exe) && exists(archive)) {
    return {file:exe, prefix:['--expose-internals',win32.join(archive,'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')],
      env:{...env,ELECTRON_RUN_AS_NODE:'1'}}
  }
  // Other PATH shims require cmd. Values are expanded once inside double quotes.
  return {file, prefix:[], env, batch:true}
}

export function dshLauncher(env) {
  if (process.platform === 'win32') return windowsDsh(env)
  const app = 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
  const paths = [join('/Applications',app),join(homedir(),'Applications',app)]
  return {file:env.DSH_BIN || paths.find(p => existsSync(p)) || 'dsh', prefix:[], env}
}

export function invocation(launcher, args) {
  const {file,prefix,env,batch} = launcher
  if (!batch) return {file,args:[...prefix,...args],options:{env}}
  const variables = {...env}
  const words = [file,...args].map((value,i) => {
    if (/["\r\n\0]/.test(value)) throw new Error('Invalid Windows launcher argument')
    const key = 'KITTENS_DSH_ARG_' + i
    variables[key] = value
    return '"%' + key + '%"'
  })
  return {file:env.ComSpec || 'cmd.exe',args:['/d','/v:off','/s','/c','"' + words.join(' ') + '"'],
    options:{env:variables,windowsVerbatimArguments:true}}
}

export function installBundle(launcher, archive) {
  // DSH resolves file: specs from the caller's cwd before changing profiles.
  const path = join(launcher.env.DSH_HOME,'packages',archive).replaceAll('\\','/')
  const cmd = invocation(launcher,['plugin','--profile','web','add','file:'+path,'--offline'])
  execFileSync(cmd.file,cmd.args,{...cmd.options,stdio:'inherit'})
}

export function startWeb(launcher, flags, stdio = 'inherit') {
  const cmd = invocation(launcher,['web',...flags,'--port','0'])
  return spawn(cmd.file,cmd.args,{...cmd.options,stdio})
}

export function stopWeb(server, signal = 'SIGTERM') {
  if (!server.pid || server.exitCode !== null || server.signalCode !== null) return
  if (process.platform === 'win32') {
    // Only for the test server or an explicit shutdown. Include any children
    // started by a third-party shim, never an unrelated running instance.
    try {
      execFileSync('taskkill.exe',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore'})
      return
    } catch {}
  }
  server.kill(signal)
}

export async function launchBrowser() {
  const {chromium} = await import('playwright-core')
  if (process.env.CHROME_PATH) return chromium.launch({executablePath:process.env.CHROME_PATH})
  const channels = process.platform === 'win32' ? ['msedge','chrome'] : ['chrome','msedge']
  for (const channel of channels) {
    try { return await chromium.launch({channel}) } catch {}
  }
  throw new Error('请安装 Chrome 或 Edge，或使用 CHROME_PATH 指定浏览器可执行文件。')
}
