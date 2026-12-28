import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startProfileWatchServer } from './server.mjs';

const modulePath = process.env.SENTINEL_PLAYWRIGHT_MODULE;
if (!modulePath?.startsWith('/')) throw new Error('LOCAL_PLAYWRIGHT_MODULE_PATH_REQUIRED');
const { chromium } = await import(pathToFileURL(modulePath).href);
const root = await mkdtemp(join(tmpdir(), 'sentinel-browser-'));
let now = Date.parse('2026-12-03T12:00:00.000Z');
const app = await startProfileWatchServer({ stateDirectory: root, port: 0, clock: () => now });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.SENTINEL_CHROME ?? '/usr/bin/google-chrome',
    headless: true, args: ['--disable-background-networking', '--no-first-run'] });
  const page = await browser.newPage();
  let externalRequests = 0;
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
    externalRequests += 1;
    return route.abort();
  });
  await page.goto(app.address);
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await page.getByRole('button', { name: 'Watching' }).click();
  assert.match(await page.locator('#rows').innerText(), /PERSISTUSDT.*Watching/s);
  now += 1_800_000;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await page.getByRole('button', { name: 'Eligible', exact: true }).click();
  assert.match(await page.locator('#rows').innerText(), /PERSISTUSDT.*Eligible/s);
  now += 1_800_000;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await page.getByRole('button', { name: 'New candidates' }).click();
  assert.match(await page.locator('#rows').innerText(), /NEWUSDT.*Watching/s);
  await page.getByText('Round history').click();
  assert.match(await page.locator('#history').innerText(), /PERSISTUSDT.*Entered/s);
  now += 3_600_000;
  await page.getByRole('button', { name: 'Eligible', exact: true }).click();
  await page.reload();
  assert.match(await page.locator('#health').innerText(), /Historical observation expired/);
  assert.match(await page.locator('#rows').innerText(), /No pairs in this list/);
  assert.equal(externalRequests, 0);
  process.stdout.write('BROWSER_UI_PASS: button, tabs, history, English labels, expired eligibility, zero external requests\n');
} finally {
  await browser?.close();
  await app.close();
  await rm(root, { recursive: true, force: true });
}
