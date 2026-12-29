# The addresses of the server

Everything the pages use, under `http://127.0.0.1:4610`. Answers are JSON unless the table says otherwise. A mistake answers with a 4xx code and `{ "error": "a sentence to show" }`.

## Rules for all of them

- Only this computer is served. A request with another `Host`, or with the `Origin` of another website, gets 403. So does a request to `/api` that a browser marks as coming from another website (`Sec-Fetch-Site`).
- Until the first start is finished, every address except setup, health and shutdown answers 409 with `"setup": true`.
- Longer work answers 202 with `{ task_id }`. Ask `GET /api/tasks/:id` until its `status` is `done` or `failed`; `result` holds the answer.
- **Shares are fractions**: an expense ratio of 0.0045 is 0.45%, a return of 0.081 is 8.1%.
- **Three figures of the popular index funds are percentage points**, as the funds report them: `tracking_diff`, `gross_diff` and `tracking_error`. There, -0.04 is -0.04%.
- A Fund Score runs from 1 to 100 and lower is better. A fund that loses no points has 0.
- Dates are `YYYY-MM-DD`. `next_due` in `/api/scheduler` is a local time without a zone (`2026-07-02T19:00`).
- A fund without a name yet is called `Unnamed fund (TICKER)`.

## The program

| Address | What it does |
|---|---|
| `GET /api/health` | `{ ok, app: "erisa-suite", version, busy, busyText, waiting, problem }` (`waiting`: true when a load that stopped only waits for its next try; `problem`: a sentence when the load of the public data has failed, else null); 503 while it starts |
| `POST /api/shutdown` | Ends the program cleanly. Only with the token of the desktop window (`x-desktop-token`) |
| `GET /api/setup`, `POST /api/setup` | The first start: `{ tiingoKey, contactName, contactEmail, agreed }`. Saving it starts the first load |
| `POST /api/setup/test-tiingo` | `{ key? }` answers `{ ok, result: works, bad-key, limit or no-connection, message }` |
| `PUT /api/setup/tiingo`, `/api/setup/tiingo-plan`, `/api/setup/contact` | Change the key (`null` deletes it), the plan (`free` or `business`) and the contact |
| `GET /api/load` | How far the first load is, step by step |
| `POST /api/load/start`, `/pause`, `/retry` | Start or go on, pause, try again. Starting a finished load reads everything again |
| `GET /api/scheduler` | The program's own work: when each part runs next, what ran, how new the data is |
| `POST /api/jobs/:name` | Starts one part now (202): `alerts`, `replacements`, `best-funds`, `popular-index`, `universe`, `score`, `screen`, `freshness` |
| `GET /api/tasks/:id` | Longer work a page started |
| `GET /api/settings`, `PUT` and `DELETE /api/settings/:key` | Every rule with its value and default; change one; go back to the default |
| `GET /api/backup` | A ZIP file with the plan, lists, decisions, funds entered by hand and settings. No key and no contact |
| `POST /api/restore` | Takes that ZIP file (`application/zip`): all of it, or nothing |

## Your plan

| Address | What it does |
|---|---|
| `GET /api/home` | Counts, funds with results, open alerts, the state of the load |
| `GET /api/plan`, `PUT /api/plan` | The plan `{ name, notes, funds }`; change its name and notes |
| `POST /api/plan/funds` | `{ classId or ticker, from, note }` adds a fund |
| `PATCH /api/plan/funds/:classId` | `{ from, to, note }`. `to` is the day the fund **left the plan on**: the first day it is no longer in it |
| `DELETE /api/plan/funds/:classId` | Takes a fund out as if it had never been there, with its results |
| `GET /api/plan/screen` | Every fund of the plan with score, place, result (`pass`, `fail`, `look`, `none`), reasons and better funds |
| `POST /api/plan/screen/run` | Records a screening of the last completed quarter (202) |
| `POST /api/plan/report` | `{ notes }` gives the PDF report |
| `GET /api/plan/results.xlsx` | The results as an Excel file |
| `GET /api/alerts/prices` | `{ note }`: a sentence when prices from Tiingo are old, else null |
| `GET /api/alerts`, `POST /api/alerts/:id/close` | Alerts; close one with `{ outcome, note }` |
| `GET /api/watchlist`, `POST /api/watchlist/:id/notes` | The watch list; `{ decision, note, replacement_class_id, effective_date }` with `monitor`, `note`, `retain`, `replace` or `remove` |
| `GET /api/watchlist/:id/replacements` | Better funds in the same peer group |
| `GET /api/score-reviews`, `POST /api/score-reviews/:id/decision` | Index funds above the score limit; `{ decision: retain or watchlist, note }` |

## Funds

| Address | What it does |
|---|---|
| `GET /api/funds?q=&group=&limit=` | Search by name, company, ticker or class id |
| `GET /api/funds/:classId`, `/scores`, `/monitoring`, `/index` | One fund: its sheet, its scores by month, what watches it, its index |
| `PUT /api/funds/:classId/watch` | `{ enabled }` puts a fund on or off daily watching |
| `PUT` and `DELETE /api/funds/:classId/index` | Name the fund's index yourself, or take that back |
| `GET`, `PUT /api/funds/:classId/platforms`, `GET /api/platforms` | Which recordkeepers offer the fund, as you typed it in: `{ platforms: [{ platform, available, class_id, note }] }` takes the place of the whole list. The second gives every name typed so far |
| `GET /api/compare?classes=A,B` | 2 to 5 funds side by side |
| `GET /api/universe`, `/export.xlsx`, `/options` | All funds with filters. `tickers=` takes tickers, class ids and series ids; `inPlan=true` the funds in the plan today |
| `GET`, `POST /api/screens`, `POST /api/screens/:id/run`, `DELETE /api/screens/:id` | Saved searches |
| `GET /api/best-funds`, `GET /api/popular-index`, `POST …/rebuild` | The two lists the program makes |
| `GET`, `POST /api/lists`, `GET`, `PUT`, `DELETE /api/lists/:id` | Your own lists |
| `POST /api/lists/:id/items`, `PUT` and `DELETE …/items/:itemId` | `{ text }` with tickers, or `{ class_ids }` |
| `POST /api/lists/:id/screen`, `GET /api/lists/:id/export.xlsx` | Screen a list (202); save it as an Excel file |
| `GET`, `POST /api/manual-funds`, `GET`, `PUT`, `DELETE /api/manual-funds/:id` | Funds entered by hand |
| `POST /api/manual-funds/suggest-group`, `GET /api/manual-funds/peer-summary?group=` | Help with entering one |
| `GET /api/peer-groups`, `/coverage`, `/:code/members`, `/overrides` | The peer groups, with the name and ticker of each group's benchmark |
| `POST /api/peer-groups/overrides`, `DELETE …/:seriesId` | Put a fund in another group with a reason, or take that back |
