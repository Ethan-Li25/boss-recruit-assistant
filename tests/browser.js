const fs = require('node:fs');
const path = require('node:path');

// 测试用浏览器解析：优先 TEST_BROWSER_PATH，其次本机已安装的 Edge / Chrome，
// 都找不到时返回 undefined（由 playwright-core 使用自带 chromium）。
// 之所以不写死路径：不同机器 Edge/Chrome 的安装位置不同（x86 / x64）。
const browsersRoot = process.env.PLAYWRIGHT_BROWSERS_PATH
  || path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');

const CANDIDATES = [
  'C:/Program Files (x86)/Microsoft Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  // 本机 playwright 缓存里的 chromium（headless 场景优先用它，避免依赖系统浏览器）
  path.join(browsersRoot, 'chromium-1243', 'chrome-win64', 'chrome.exe'),
  path.join(browsersRoot, 'chromium_headless_shell-1243', 'chrome-win64', 'chrome-headless-shell.exe')
];

function executablePath() {
  const override = process.env.TEST_BROWSER_PATH;
  if (override) return override;
  for (const target of CANDIDATES) if (fs.existsSync(target)) return target;
  return undefined;
}

module.exports = { executablePath };
