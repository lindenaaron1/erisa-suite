import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { findChrome, pdfPrinter } from '../src/pdf/print.js';
import { reportPdfOptions } from '../src/plans/report.js';

const chrome = await findChrome(process.env.CHROME_PATH ?? null).catch(() => null);

it.skipIf(!chrome)('prints a report without asking any address for anything', async () => {
  const asked: string[] = [];
  const server = createServer((req, res) => { asked.push(req.url!); res.end('x'); });
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const pdf = await pdfPrinter({ pdfPrinterUrl: null, desktopToken: null, chromePath: chrome })(`<html><head><link rel="stylesheet" href="${at}/a.css"></head><body>Report<img src="${at}/b.png"><iframe src="${at}/c.html"></iframe><script>fetch('${at}/d')</script></body></html>`, reportPdfOptions('Example plan'));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(asked).toEqual([]);
  } finally { server.close(); }
}, 120_000);
