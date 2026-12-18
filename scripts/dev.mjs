import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import electronPath from 'electron';

const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5178/';
console.log(`[dev] renderer: ${url}`);

const env = { ...process.env, JIAOYUE_DEV_SERVER_URL: url, JIAOYUE_OPEN_DEVTOOLS: process.env.JIAOYUE_OPEN_DEVTOOLS ?? '' };
delete env.ELECTRON_RUN_AS_NODE;

const args = ['.'];
if (process.platform === 'linux') {
  args.push('--no-sandbox');
  if (process.env.DISPLAY) args.push('--ozone-platform=x11');
}

const child = spawn(electronPath, args, { stdio: 'inherit', env });

child.on('close', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
