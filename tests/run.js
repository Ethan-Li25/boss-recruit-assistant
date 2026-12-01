// 统一测试入口：串行执行 tests 目录下的所有用例文件并汇总结果。
// 串行是因为 playwright 用例会争抢浏览器实例资源，且 headless 机器并发容易超时。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const testsDir = __dirname;
const projectRoot = path.resolve(testsDir, '..');
const SKIP = new Set(['run.js', 'browser.js']);

const files = fs
  .readdirSync(testsDir)
  .filter((file) => file.endsWith('.js') && !SKIP.has(file))
  .sort();

const results = [];
let failed = 0;

for (const file of files) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join(testsDir, file)], {
    cwd: projectRoot,
    stdio: 'inherit'
  });
  const ok = res.status === 0;
  if (!ok) failed += 1;
  results.push({ file, ok, ms: Date.now() - started });
}

console.log('\n================ 测试汇总 ================');
for (const { file, ok, ms } of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${file}  (${ms}ms)`);
console.log(`\n共 ${results.length} 个用例：通过 ${results.length - failed}，失败 ${failed}`);

process.exit(failed ? 1 : 0);
