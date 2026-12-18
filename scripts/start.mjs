import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
// 当前环境可能预设 ELECTRON_RUN_AS_NODE=1，会让 Electron 退化成普通 Node 进程
delete env.ELECTRON_RUN_AS_NODE;

const args = [root];
if (process.platform === 'linux') {
  args.push('--no-sandbox');
  if (process.env.DISPLAY) args.push('--ozone-platform=x11');
  if (env.JIAOYUE_DISABLE_GPU === '1') args.push('--disable-gpu');
}

const child = spawn(electronPath, args, { stdio: 'inherit', env, cwd: root });
child.on('close', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
