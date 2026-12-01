const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

(async () => {
  const browser = await chromium.launch({
    executablePath: executablePath(),
    headless: true
  });
  const page = await browser.newPage({ viewport: { width: 400, height: 900 } });
  const consoleIssues = [];
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) consoleIssues.push(`${message.type()}: ${message.text()}`);
  });
  await page.goto(pathToFileURL(path.resolve('recruitment/recruitment.html')).href);

  assert.deepEqual(await page.locator('.mode-card').allTextContents(), ['1牛人触达', '2招呼回复', '3简历下载']);
  assert.equal(await page.locator('#page-path').textContent(), '开始后自动跳转 → BOSS直聘 · 推荐牛人');
  assert.equal(await page.locator('#mode-title').textContent(), '牛人触达设置');
  assert.equal(await page.locator('#log-mode-label').textContent(), '牛人触达');
  assert.equal(await page.getByText('打招呼数量', { exact: true }).isVisible(), true);
  assert.equal(await page.getByText('本次最多向多少位候选人打招呼；填写 1–50，达到数量后自动停止。', { exact: true }).isVisible(), true);
  assert.equal(await page.locator('#threshold-label').textContent(), '最低契合值');
  assert.equal(await page.getByText('填写 0–100，数值越高筛选越严格；模型契合度达到该值且建议推进时，才会打招呼或回复。', { exact: true }).isVisible(), true);

  await page.locator('#open-job-settings').click();
  assert.equal(await page.locator('#job-panel').isVisible(), true);
  // 两级岗位设置：一级列表（同步按钮 + 卡片区 + 下载筛选岗位），编辑视图默认隐藏
  assert.equal(await page.locator('#sync-jobs').isVisible(), true);
  assert.equal(await page.locator('#job-cards').isVisible(), true);
  assert.equal(await page.locator('#download-job-filter').isVisible(), true);
  assert.equal(await page.locator('#job-edit-view').isVisible(), false);
  await page.locator('#job-panel [data-close-settings]').click();

  await page.locator('#open-model-settings').click();
  assert.equal(await page.locator('#ai-rules-panel').isVisible(), true);
  assert.equal(await page.locator('.api-actions #load-models').textContent(), '获取可用模型');
  assert.equal(await page.locator('.api-actions #test-model').textContent(), '测试连通性');
  assert.equal(await page.locator('#model-name').evaluate(element => Boolean(element.compareDocumentPosition(document.querySelector('.api-actions')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
  await page.locator('#load-models').click();
  assert.equal(await page.locator('#api-test-result').textContent(), '获取失败：请填写 API 密钥');
  assert.equal(await page.locator('#api-test-result').getAttribute('class'), 'api-result wide error');
  await page.locator('#test-model').click();
  assert.equal(await page.locator('#api-test-result').textContent(), '模型配置未完成：请填写 API 密钥');
  // 通用匹配规则已删除：模型设置里不应再有全局规则编辑区，规则下沉到每个岗位
  assert.equal(await page.locator('#matching-prompt').count(), 0);
  assert.equal(await page.locator('input[name="reply-style"][value="concise"]').isVisible(), true);
  await page.locator('input[name="reply-style"][value="concise"]').check();
  assert.match(await page.locator('#reply-prompt').inputValue(), /回复风格：简洁直接/);
  assert.equal(await page.locator('#reply-prompt').isVisible(), false);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#ai-rules-panel').isVisible(), false);

  await page.locator('[data-mode="reply"]').click();
  assert.equal(await page.locator('#page-path').textContent(), '开始后自动跳转 → BOSS直聘 · 沟通（新招呼）');
  assert.equal(await page.locator('#mode-title').textContent(), '招呼回复设置');
  assert.equal(await page.locator('#log-mode-label').textContent(), '招呼回复');
  assert.equal(await page.locator('#batch-wrap').isVisible(), true);
  assert.equal(await page.locator('#threshold-wrap').isVisible(), true);
  assert.equal(await page.getByText('回复数量', { exact: true }).isVisible(), true);
  assert.equal(await page.getByText('本次最多回复多少个新招呼会话；填写 1–50，达到数量后自动停止。', { exact: true }).isVisible(), true);

  await page.locator('[data-mode="download"]').click();
  assert.equal(await page.locator('#page-path').textContent(), '开始后自动跳转 → BOSS直聘 · 沟通（已获取简历）');
  assert.equal(await page.locator('#download-limit-wrap').isVisible(), true);
  assert.equal(await page.locator('#batch-wrap').isVisible(), false);
  assert.equal(await page.locator('#stats').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 4);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  assert.deepEqual(consoleIssues, []);

  console.log(JSON.stringify({
    modeOrder: await page.locator('.mode-card').allTextContents(),
    activePath: await page.locator('#page-path').textContent(),
    settingsButtons: await page.locator('.header-button').allTextContents(),
    viewport: await page.viewportSize(),
    noHorizontalOverflow: true
  }));
  await browser.close();
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
