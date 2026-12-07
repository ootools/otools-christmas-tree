/**
 * CI 构建入口：安装依赖 → typecheck → vite build → dist/。
 * 与独立插件仓 release-plugin.yml 约定的脚本名保持一致。
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error || result.status !== 0) process.exit(result.status ?? 1);
};

run('npm', ['ci']);
run('npm', ['run', 'build']);
console.log('前端构建完成：dist/index.html 就绪');
