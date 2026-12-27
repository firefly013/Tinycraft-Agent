/**
 * 人类采纳：把 self 分支 fast-forward 合入当前分支。
 *
 * 不做门禁、不自动重启：把 diff 和提交日志原样打出来，由人判断是否采纳。
 * 用法：
 *   node scripts/self/adopt.ts
 *   node scripts/self/adopt.ts -- --branch=self/auto
 */
import { spawnSync } from 'node:child_process';

/** 读 `--name=value` 或 `--name value` 形式的参数。 */
function argOf(name: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline != null) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const repo = process.cwd();
const branch = argOf('branch') ?? 'self/auto';

/** 在主工作区跑 git；失败直接退出，不带着半截状态继续。 */
function git(...args: string[]): string {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(`git ${args.join(' ')} 失败：${result.stderr ?? ''}`);
    process.exit(1);
  }
  return (result.stdout ?? '').trim();
}

if (git('status', '--porcelain') !== '') {
  console.error('主工作区不干净：先提交或清理，再采纳。');
  process.exit(1);
}

const head = git('rev-parse', 'HEAD');
if (git('rev-list', '--count', `${head}..${branch}`) === '0') {
  console.error(`${branch} 没有新提交可采纳。`);
  process.exit(1);
}

console.log(`将把 ${branch} 合入 ${git('rev-parse', '--abbrev-ref', 'HEAD')}：`);
console.log();
console.log(git('diff', '--stat', `${head}..${branch}`));
console.log();
console.log(git('log', '--oneline', `${head}..${branch}`));
console.log();

const merge = spawnSync('git', ['merge', '--ff-only', branch], { cwd: repo, stdio: 'inherit' });
if (merge.status !== 0) {
  console.error('fast-forward 失败：主分支与 self 分支已经分叉，需要手工 merge。');
  process.exit(1);
}
console.log('已合入。重启生产进程后生效（这一步故意不自动做）。');
