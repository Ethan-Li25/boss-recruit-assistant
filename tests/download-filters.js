// CR-2 回归：简历下载的岗位过滤 + 日期范围过滤。
// 覆盖时间解析（相对/简写/跨年）、岗位模糊匹配，以及过滤在列表扫描后、逐个下载前生效。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { executablePath } = require('./browser.js');

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayMs = 86400000;
const today = new Date();
today.setHours(0, 0, 0, 0);
const shift = (days) => fmt(new Date(today.getTime() + days * dayMs));
const weekdayName = (days) => '周' + '日一二三四五六'[new Date(today.getTime() + days * dayMs).getDay()];

const ROWS = [
  { name: '张壹', job: 'IT培训讲师', time: '昨天' },
  { name: '李贰', job: '新媒体运营', time: weekdayName(-2) },
  { name: '王叁', job: 'IT培训讲师', time: `${today.getMonth() + 1}月${today.getDate()}日` },
  { name: '赵肆', job: '前端工程师', time: '12-30' },
  { name: '孙伍', job: '培训讲师', time: '刚刚' }
];

(async () => {
  const browser = await chromium.launch({ executablePath: executablePath(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    await page.route('https://www.zhipin.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await page.goto('https://www.zhipin.com/web/geek/chat');
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(`<html><head><title>下载过滤回归</title><style>
      .row{margin-left:180px;width:320px;height:70px;background:#eef;margin-top:10px}
      </style></head><body><div class="chat-list">
      ${ROWS.map((row, i) => `<div class="row" data-i="${i}"><strong>${row.name}</strong><div>${row.job}</div><time>${row.time}</time></div>`).join('')}
      </div></body></html>`);
    await page.evaluate(() => { window.chrome = { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) } }; });
    await page.addScriptTag({ path: path.resolve('lib/constants.js') });
    let source = fs.readFileSync('content/download.js', 'utf8');
    source = source.replace(/\}\)\(\);\s*$/, 'window.testFilters={extractConversationTime,parseConversationDate,jobNameMatches,applyConversationFilters};})();');
    await page.addScriptTag({ content: source });

    const parsed = await page.evaluate(() => ({
      relative: testFilters.parseConversationDate('昨天'),
      dayBefore: testFilters.parseConversationDate('前天'),
      clock: testFilters.parseConversationDate('14:30'),
      full: testFilters.parseConversationDate('2026-03-05'),
      monthDay: testFilters.parseConversationDate('3月5日'),
      dash: testFilters.parseConversationDate('3-5'),
      crossYear: testFilters.parseConversationDate('12月31日'),
      futureMonthDay: testFilters.parseConversationDate('12月31日', new Date('2026-01-02T10:00:00')),
      garbage: testFilters.parseConversationDate('刚刚'),
      empty: testFilters.parseConversationDate(''),
      invalid: testFilters.parseConversationDate('13月40日')
    }));
    assert.equal(parsed.relative, shift(-1));
    assert.equal(parsed.dayBefore, shift(-2));
    assert.equal(parsed.clock, fmt(today));
    assert.equal(parsed.full, '2026-03-05');
    assert.equal(parsed.monthDay, `2026-03-05`);
    assert.equal(parsed.dash, `2026-03-05`);
    assert.equal(parsed.crossYear, '2025-12-31', '跨年日期应归到上一年');
    assert.equal(parsed.futureMonthDay, '2025-12-31', '基准日 1 月 2 日时 12 月 31 日属于去年');
    assert.equal(parsed.garbage, null);
    assert.equal(parsed.empty, null);
    assert.equal(parsed.invalid, null);

    const matched = await page.evaluate(() => ({
      all: testFilters.jobNameMatches('IT培训讲师', ''),
      exact: testFilters.jobNameMatches('IT培训讲师', 'IT培训讲师'),
      subset: testFilters.jobNameMatches('IT培训讲师', '培训讲师'),
      spacing: testFilters.jobNameMatches('IT 培训讲师', 'IT培训讲师'),
      caseInsensitive: testFilters.jobNameMatches('Java engineer', 'java engineer'),
      unrelated: testFilters.jobNameMatches('IT培训讲师', '新媒体运营'),
      emptyActual: testFilters.jobNameMatches('', 'IT培训讲师')
    }));
    assert.deepEqual(matched, {
      all: true, exact: true, subset: true, spacing: true, caseInsensitive: true,
      unrelated: false, emptyActual: false
    });

    const keep = await page.evaluate(({ from, to }) => {
      const rows = Array.from(document.querySelectorAll('.row'));
      const names = (items) => items.map((item) => item.querySelector('strong').textContent);
      const byJob = testFilters.applyConversationFilters(rows, { jobName: '培训讲师', dateFrom: '', dateTo: '' });
      const byDate = testFilters.applyConversationFilters(rows, { jobName: '', dateFrom: from, dateTo: to });
      const combined = testFilters.applyConversationFilters(rows, { jobName: '培训讲师', dateFrom: from, dateTo: to });
      const empty = testFilters.applyConversationFilters(rows, null);
      const rowsInfo = rows.map((item) => ({
        name: item.querySelector('strong').textContent,
        date: testFilters.parseConversationDate(testFilters.extractConversationTime(item))
      }));
      return {
        jobKept: names(byJob.kept),
        dateKept: names(byDate.kept),
        dateUnparsed: byDate.unparsed,
        combinedKept: names(combined.kept),
        rowsInfo,
        noopLength: empty.kept.length
      };
    }, { from: shift(-30), to: fmt(today) });
    // 「培训讲师」同时命中两名 IT培训讲师与岗位名相同的孙伍；新媒体运营与前端工程师被过滤。
    assert.deepEqual(keep.jobKept, ['张壹', '王叁', '孙伍']);
    // 「刚刚」无法解析时间，按放行处理；区间外的会话（如跨年归到上一年的 12-30）被排除。
    assert.equal(keep.dateUnparsed, 1);
    const expectedByDate = keep.rowsInfo
      .filter((row) => row.date === null || (row.date >= shift(-30) && row.date <= fmt(today)))
      .map((row) => row.name);
    assert.deepEqual(keep.dateKept, expectedByDate);
    // 岗位与日期条件同时生效（AND）。
    assert.deepEqual(keep.combinedKept, ['张壹', '王叁', '孙伍']);
    assert.equal(keep.noopLength, ROWS.length, '无过滤条件时原样返回');

    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ parsed, matched, keep, consoleErrors: errors }));
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
