// 视觉验证：岗位卡片「待补充详情与匹配规则」提示 UI。
// stub chrome.storage 注入两个岗位（一个缺 JD、一个已配置），打开岗位设置面板截图。
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser');

const projectRoot = path.resolve(__dirname, '..');
const pageUrl = 'file:///' + path.join(projectRoot, 'recruitment/recruitment.html').replace(/\\/g, '/');

const KEY = 'recruitment_settings';
const saved = {
  positions: [
    { id: 'j1', name: '新媒体运营', location: '西安', minYears: 3, degree: '本科', salary: '5-6K', jd: '', matchRule: '' },
    { id: 'j2', name: '售前技术支持', location: '杭州', minYears: 3, degree: '本科', salary: '15-25K', jd: '负责售前方案与客户沟通', matchRule: '只匹配有 B 端销售经验者' }
  ],
  selectedPositionId: ''
};

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  await page.addInitScript(key => {
    window.chrome = {
      runtime: {
        sendMessage: async () => ({ ok: true, data: {} }),
        onMessage: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async keys => ({ [key]: saved }),
          set: async () => {}
        }
      }
    };
    window.__SAVED__ = saved;
  }, KEY);
  // addInitScript 无法引用外部 saved，重新内联注入
  await page.addInitScript(`window.chrome = {
    runtime:{sendMessage:async()=>({ok:true,data:{}}),onMessage:{addListener:()=>{}}},
    storage:{local:{
      get:async k=>({recruitment_settings:${JSON.stringify(saved)}}),
      set:async()=>{}
    }}
  };`);
  await page.goto(pageUrl);
  await page.waitForTimeout(400);
  await page.click('#open-job-settings');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(projectRoot, 'tests', 'job-card-cta-preview.png'), fullPage: false });
  const banner = await page.locator('#job-todo-banner').textContent().catch(() => '');
  const ctaCount = await page.locator('.job-card-cta').count();
  const todoCount = await page.locator('.job-card.todo').count();
  const doneHint = await page.locator('.job-card-jd.done').count();
  console.log(JSON.stringify({ banner: banner.trim(), ctaCount, todoCount, doneHint }));
  const ok = ctaCount === 1 && todoCount === 1 && doneHint === 1 && /1 个岗位待补充/.test(banner || '');
  console.log(ok ? 'PASS: 待补充 CTA / 高亮卡片 / 已配置绿标 / 顶部提示条 均正常' : 'FAIL: 提示 UI 不符合预期');
  await browser.close();
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
