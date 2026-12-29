// HTML to PDF: through the desktop program when it says so (PDF_PRINTER_URL), else with a Chrome or Chromium on this
// computer.
import { access } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import type { Env } from '../config/settings.js';
import { Refusal } from '../config/refusal.js';

export interface PdfOptions { format: 'Letter'; landscape: boolean; margin: { top: string; right: string; bottom: string; left: string }; headerTemplate: string; footerTemplate: string; displayHeaderFooter: boolean; printBackground: boolean }
export type PdfPrinter = (html: string, options: PdfOptions) => Promise<Buffer>;

const CHROMES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];
const TIMEOUT_MS = 90_000;

export async function findChrome(configured: string | null): Promise<string> {
  for (const c of configured ? [configured, ...CHROMES] : CHROMES) {
    try { await access(c); return c; } catch { /* the next one */ }
  }
  throw new Refusal('A PDF needs Chrome, Chromium or Edge on this computer. Install one of them, or name it in CHROME_PATH.', 503);
}

async function byDesktop(url: string, token: string | null, html: string, options: PdfOptions): Promise<Buffer> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-desktop-token': token } : {}) }, body: JSON.stringify({ html, options }), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`the PDF printer answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function byChrome(chromePath: string | null, html: string, options: PdfOptions): Promise<Buffer> {
  const executablePath = await findChrome(chromePath);
  const browser = await puppeteer.launch({
    executablePath, headless: /headless[-_]shell(\.exe)?$/i.test(path.basename(executablePath)) ? 'shell' : true,
    // the report is the program's own page, without scripts and without anything from the internet
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run'],
  });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (r) => void (/^(data|about):/.test(r.url()) ? r.continue() : r.abort()));
    await page.setContent(html, { waitUntil: 'load', timeout: TIMEOUT_MS });
    return Buffer.from(await page.pdf({ ...options, timeout: TIMEOUT_MS }));
  } finally { await browser.close(); }
}

export function pdfPrinter(env: Pick<Env, 'pdfPrinterUrl' | 'desktopToken' | 'chromePath'>): PdfPrinter {
  return (html, options) => (env.pdfPrinterUrl ? byDesktop(env.pdfPrinterUrl, env.desktopToken, html, options) : byChrome(env.chromePath, html, options));
}
