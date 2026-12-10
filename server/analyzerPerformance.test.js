'use strict';

// Performance collection. Chromium reports Largest Contentful Paint and long
// tasks only to a PerformanceObserver; performance.getEntriesByType() returns
// an empty list for both. Tare used getEntriesByType, so every page's Total
// Blocking Time was "0 ms — Good" and LCP was never measured. These tests pin
// that unrecorded metrics are null (never 0) and, where Chromium is available,
// that the buffered observers really record LCP and long tasks.

const { test, describe } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { summarisePerformance, collectPerformanceMetrics, PERF_OBSERVER_SCRIPT } = require('./analyzer');

describe('summarisePerformance', () => {
  test('no observer data means LCP and TBT are null, not 0', () => {
    const m = summarisePerformance({ nav: { requestStart: 10, responseStart: 110 }, fcp: 300, observed: null });
    assert.equal(m.lcp, null);
    assert.equal(m.tbt, null);
    assert.equal(m.ttfb, 100);
    assert.equal(m.fcp, 300);
  });

  test('an observer that could not run leaves the metric null', () => {
    const m = summarisePerformance({ observed: { lcp: null, longTasks: [], lcpObserved: false, longTaskObserved: false } });
    assert.equal(m.lcp, null);
    assert.equal(m.tbt, null);
  });

  test('TBT sums each long task beyond 50 ms', () => {
    const m = summarisePerformance({ observed: { lcp: 1234.4, longTasks: [60, 200, 40], lcpObserved: true, longTaskObserved: true } });
    assert.equal(m.lcp, 1234);
    assert.equal(m.tbt, 10 + 150);
  });

  test('a running observer with no long tasks is a real 0', () => {
    const m = summarisePerformance({ observed: { lcp: 500, longTasks: [], lcpObserved: true, longTaskObserved: true } });
    assert.equal(m.tbt, 0);
  });

  test('empty input is all null', () => {
    assert.deepEqual(summarisePerformance(), { ttfb: null, domContentLoaded: null, pageLoad: null, fcp: null, lcp: null, tbt: null });
  });
});

test('in Chromium the buffered observers record LCP and long tasks', async (t) => {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { t.skip('playwright not installed'); return; }

  // A page with visible content (an LCP candidate) and a script that blocks
  // the main thread for ~300 ms (one long task).
  const html = `<!doctype html><html><body>
    <h1 style="font-size:64px">A headline big enough to be the largest paint</h1>
    <p>${'Body text. '.repeat(200)}</p>
    <script>const end = Date.now() + 300; while (Date.now() < end) {}</script>
  </body></html>`;
  const site = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));

  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (e) { site.close(); t.skip(`chromium not available: ${e.message.split('\n')[0]}`); return; }

  try {
    const context = await browser.newContext();
    await context.addInitScript(PERF_OBSERVER_SCRIPT);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${site.address().port}/`, { waitUntil: 'load' });
    await page.waitForTimeout(500);
    const m = await collectPerformanceMetrics(page);
    assert.equal(typeof m.lcp, 'number', 'LCP must be measured');
    assert.ok(m.lcp > 0, `LCP should be positive, got ${m.lcp}`);
    assert.equal(typeof m.tbt, 'number', 'TBT must be measured');
    assert.ok(m.tbt >= 150, `a ~300 ms block should give TBT >= 150 ms, got ${m.tbt}`);
  } finally {
    await browser.close();
    site.close();
  }
});
