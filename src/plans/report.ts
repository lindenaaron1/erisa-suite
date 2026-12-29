// The one report: how the plan's funds stand today, as a PDF to print or keep. It carries no name of the program's
// maker and no picture: black on white, so it prints well anywhere.
import { SCORE_NAME } from '../config/names.js';
import type { PdfOptions } from '../pdf/print.js';
import { passWords, type PlanScreen, type PlanScreenRow, type ResultWord } from './plan-screen.js';

export const RESULT_LABEL: Record<ResultWord, string> = { pass: 'Pass', fail: 'Fail', look: 'Take a look', none: 'No score' };
export const FIDUCIARY_LINE = 'This is a research tool, not investment advice. The employer who chooses the funds stays responsible as a fiduciary.';

/** Pure: text made safe inside HTML. */
export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const percent = (v: number | null) => (v === null ? '' : `${(v * 100).toFixed(2)}%`);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const CSS = `
*{box-sizing:border-box}
html{font-family:"Segoe UI",system-ui,-apple-system,"Liberation Sans",Arial,sans-serif;font-size:10pt;line-height:1.45;color:#181818}
body{margin:0}
h1{font-size:19pt;line-height:1.2;margin:0 0 2pt;font-weight:600}
h2{font-size:12.5pt;margin:20pt 0 6pt;font-weight:600;break-after:avoid}
h3{font-size:10.5pt;margin:0 0 2pt;font-weight:600}
p{margin:0 0 6pt}
.quiet{color:#5c5c5c}
.counts{display:flex;gap:8pt;margin:14pt 0 4pt}
.counts div{flex:1;border:.75pt solid #c9c9c9;border-radius:4pt;padding:7pt 9pt}
.counts b{display:block;font-size:17pt;line-height:1.1;font-weight:600}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th{text-align:left;font-weight:600;font-size:8.5pt;color:#444;border-bottom:1pt solid #747474;padding:4pt 6pt 4pt 0;vertical-align:bottom}
td{border-bottom:.5pt solid #dcdcdc;padding:4.5pt 6pt 4.5pt 0;vertical-align:top}
tr{break-inside:avoid}
thead{display:table-header-group}
.n{text-align:right}
.word{white-space:nowrap;font-weight:600}
.fail{color:#a11212}.look{color:#7a4a00}.pass{color:#1d5f2b}.none{color:#5c5c5c}
.fund{break-inside:avoid;border-top:.75pt solid #c9c9c9;padding:8pt 0 6pt}
ul{margin:3pt 0 4pt;padding-left:14pt}
li{margin:0 0 2pt}
.notes{white-space:pre-wrap;border:.75pt solid #c9c9c9;border-radius:4pt;padding:8pt 10pt}
.foot{margin-top:18pt;border-top:.75pt solid #c9c9c9;padding-top:8pt;font-size:8.5pt;color:#444;break-inside:avoid;break-before:avoid}
`;

function fundRow(r: PlanScreenRow): string {
  const place = r.rank !== null && r.peers !== null ? `${r.rank.toLocaleString('en-US')} of ${r.peers.toLocaleString('en-US')}${(r.sharing ?? 1) > 1 ? `<div class="quiet">shared by ${r.sharing!.toLocaleString('en-US')}</div>` : ''}` : '';
  const passed = r.result === 'pass' && r.note ? `<div class="quiet">${esc(passWords(r))}</div>` : '';
  // a fund that does not pass has its remarks further down, beside the reasons
  const remarks = r.result === 'pass' ? r.remarks.map((x) => `<div class="quiet">${esc(x)}.</div>`).join('') : '';
  return `<tr><td>${esc(r.ticker)}</td><td>${esc(r.name)}<div class="quiet">${esc(r.peerGroup ?? 'No peer group yet')}</div>${passed}${remarks}</td><td class="n">${r.score ?? ''}</td><td class="n">${place}</td><td class="word ${r.result}">${RESULT_LABEL[r.result]}</td></tr>`;
}

function fundDetail(r: PlanScreenRow): string {
  const points = r.points.length ? `<p class="quiet">Points against it: ${r.points.map((p) => `${esc(p.label)} ${p.points}`).join(', ')}.</p>` : '';
  const better = r.better.length
    ? `<p style="margin-top:6pt">Funds in the same group with a better score:</p><table><thead><tr><th style="width:52pt">Ticker</th><th>Fund</th><th class="n" style="width:54pt">Score</th><th class="n" style="width:60pt">Expense</th></tr></thead><tbody>${r.better.map((b) => `<tr><td>${esc(b.ticker)}</td><td>${esc(b.name)}</td><td class="n">${b.score}</td><td class="n">${percent(b.expense)}</td></tr>`).join('')}</tbody></table>`
    : '';
  return `<section class="fund"><h3>${esc([r.ticker, r.name].filter(Boolean).join(' · '))}</h3><p class="word ${r.result}">${RESULT_LABEL[r.result]}</p><ul>${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${r.remarks.length ? `<p>Also to know:</p><ul>${r.remarks.map((x) => `<li>${esc(x)}.</li>`).join('')}</ul>` : ''}${points}${better}</section>`;
}

/** Said on the report and in the Excel file while the second part of the first load runs or waits. */
export const STILL_LOADING = 'Older history was still loading when this was made. Peer groups, scores and results can still change.';

export interface ReportInput { planName: string; madeOn: string; screen: PlanScreen; notes: string | null; stillLoading?: boolean }

/** Pure: the whole report as one HTML page with nothing to load. */
export function planReportHtml(i: ReportInput): string {
  const rows = i.screen.rows;
  const n = (w: ResultWord) => rows.filter((r) => r.result === w).length;
  const open = rows.filter((r) => r.result !== 'pass');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(i.planName)}: screening report</title><style>${CSS}</style></head><body>
<h1>${esc(i.planName)}</h1>
<p class="quiet">Screening report of ${longDate(i.madeOn)}. ${esc(i.screen.basis)}</p>
${i.stillLoading ? `<p><b>${STILL_LOADING}</b></p>\n` : ''}<div class="counts"><div><b>${n('pass')}</b>pass</div><div><b>${n('fail')}</b>fail</div><div><b>${n('look')}</b>need a look</div><div><b>${n('none')}</b>without a score</div></div>
<h2>Every fund in the plan</h2>
${rows.length ? `<table><thead><tr><th style="width:52pt">Ticker</th><th>Fund and peer group</th><th class="n" style="width:50pt">${SCORE_NAME}</th><th class="n" style="width:80pt">Place among the share classes of the group</th><th style="width:74pt;padding-left:10pt">Result</th></tr></thead><tbody>${rows.map(fundRow).join('').replaceAll('<td class="word', '<td style="padding-left:10pt" class="word')}</tbody></table>` : '<p>The plan holds no funds yet.</p>'}
${open.length ? `<h2>${count(open.length, 'fund', 'funds')} to talk about</h2>${open.map(fundDetail).join('')}` : ''}
${i.notes?.trim() ? `<h2>Notes</h2><div class="notes">${esc(i.notes.trim())}</div>` : ''}
<div class="foot"><p>The ${SCORE_NAME} runs from 1 to 100, and lower is better. A fund that loses no points gets 0. It ranks a fund against funds that hold the same kind of investments, by returns, risk, cost, size, managers and how well it keeps to its style. It says nothing about future returns.</p><p>${FIDUCIARY_LINE}</p><p>A pass is not a decision. Write down what else you looked at, and why you decided.</p><p>Figures come from filings with the U.S. Securities and Exchange Commission and, when a key is set, from Tiingo.</p></div>
</body></html>`;
}

export function reportPdfOptions(planName: string): PdfOptions {
  const style = 'font-family:Arial,sans-serif;font-size:7.5pt;color:#5c5c5c;width:100%;padding:0 0.7in;display:flex;justify-content:space-between';
  return {
    format: 'Letter', landscape: false, printBackground: true, displayHeaderFooter: true, margin: { top: '0.7in', right: '0.7in', bottom: '0.8in', left: '0.7in' }, headerTemplate: '<span></span>',
    footerTemplate: `<div style="${style}"><span>${esc(planName)}: screening report</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
  };
}
