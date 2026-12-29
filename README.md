<p align="center"><img src="web/public/logo.svg" alt="" width="96"></p>

# ERISA Suite

**Screen and monitor your own plan's funds.** ERISA Suite is a free program for an employer who sponsors a 401(k) or 403(b) plan. It reads what funds report to the SEC, puts each fund in a group with its peers, gives it a Fund Score, and shows which funds of your plan pass, which fail, and why.

It runs on your own Windows PC or Mac. To run it on a small server of your own instead, see the one-page [AWS guide](AWS-GUIDE.md).

![The home page with a made-up plan](docs/home.png)

> **Please read this first.** ERISA Suite is a research tool, not investment advice. The employer who chooses the funds stays responsible as a fiduciary (a person who by law has to act with care and only in the interest of the plan's members), and this program doesn't lower that responsibility. Data can be late or wrong. Check a fund's own documents before you decide. Some 403(b) plans, such as those of governments and churches, are not under ERISA. Other rules then say who is responsible.

## What it does

- **My Plan:** the funds of your plan with their dates, your notes, and a screen of the whole line-up with a reason for each result.
- **Fund Score:** from 1 to 100, **lower is better**, with the points behind it. A fund that loses no points gets 0. It compares a fund only with funds of the same peer group (funds that invest in a similar way).
- **Better-scoring funds** of the same peer group, next to each fund.
- **All funds:** search about 13,700 funds with 33,000 share classes, compare them side by side, save lists.
- **A watch list** of your funds that fail, and **alerts** from new filings and prices.
- **A report** as PDF with date, results and your notes, and the results as an Excel file.
- **New data by itself** while its window is open: prices daily (with a Tiingo key), returns and scores monthly, holdings quarterly. What was missed while it was closed is done when you open it again.

## Install

You need Windows 10 or 11 (64-bit) or a Mac with macOS 13.5 or newer, 8 GB of memory, and **12 GB of free disk space**. You don't need Docker or any other program.

| Your computer | Download |
|---|---|
| Windows | [ERISA-Suite-Setup.exe](https://github.com/lindenaaron1/erisa-suite/releases/latest/download/ERISA-Suite-Setup.exe) |
| Mac with Apple silicon (M1 or newer) | [ERISA-Suite-mac-arm64.dmg](https://github.com/lindenaaron1/erisa-suite/releases/latest/download/ERISA-Suite-mac-arm64.dmg) |
| Mac with Intel | [ERISA-Suite-mac-x64.dmg](https://github.com/lindenaaron1/erisa-suite/releases/latest/download/ERISA-Suite-mac-x64.dmg) |

The download is about 140 MB, and the installed program takes about 500 MB. Its first page comes after half a minute to a minute the first time, and after about 6 to 12 seconds later on.

The files are not signed with a paid certificate, so your computer warns you the first time. That is expected.

**Windows**
1. Download the file. If Microsoft Edge warns that it isn't commonly downloaded, point at the message and choose **...**, **Keep**, **Show more**, **Keep anyway**.
2. Double-click `ERISA-Suite-Setup.exe`.
3. If you see "Windows protected your PC", choose **More info**, then **Run anyway**.
4. The program installs for you alone, without administrator rights, and opens.

If **Smart App Control** is switched on, Windows will probably block this program, because it is unsigned, and offers no way past it for a single program. Please don't switch your protection off for this. Use another computer, or the [AWS guide](AWS-GUIDE.md).

**Mac**
1. Double-click the `.dmg` file and drag **ERISA Suite** into **Applications**.
2. Double-click **ERISA Suite** in Applications. The Mac says it can't check the app. Close the message.
3. Open **System Settings**, **Privacy & Security**, scroll down to **Security** and choose **Open Anyway**. The button is there for about an hour after step 2. The Mac asks once more: choose **Open** and give your Mac password. ([Apple's own page](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac))

To be sure that your file is the real one, compare its SHA-256 with the one in the [release notes](https://github.com/lindenaaron1/erisa-suite/releases/latest). Windows: `certutil -hashfile ERISA-Suite-Setup.exe SHA256`. Mac: `shasum -a 256 <file>`.

## First start

One page asks for three things:

1. **Your Tiingo key** (optional). [Tiingo](https://www.tiingo.com) sells price data and has a free plan. "Skip for now" is fine: everything that comes from public filings works without it.
2. **A contact name and e-mail address.** The SEC asks automated programs to say who they are. ERISA Suite sends them to the SEC only.
3. A tick that you have read the note above.

Then it loads the public data. The page shows each step.

| | Time | Downloaded | Disk space |
|---|---|---|---|
| Until you can use it | 30 to 60 minutes | 0.8 GB | about 6 GB |
| The history, in the background | 2 h 20 min to 3 h 40 min more | 6.4 GB | about 8 GB in all |

Measured twice on a laptop with 24 GB of memory and a fast internet line, on December 27 and 29, 2026. The slower time is from a computer that was busy with other work. While it loads, the program and its database use up to about 4 GB of memory. You can close the window; a small icon stays while data is loading. If you quit or the computer restarts, it goes on where it stopped when you open it again.

## Tiingo's plans

The free plan is for personal use only. **A company needs Tiingo's business plan.** Tiingo's figures are for your own use, with the business plan for use inside your firm. The report and the Excel file can hold such figures. Ask Tiingo before you give them to anybody else. Your use of Tiingo falls under your own agreement with them. Tell ERISA Suite which plan you have in **Settings**, and it stays under that plan's limits. On the free plan it asks only for your plan's funds, your watch list, funds you opened, the lists (yours, and the program's own two with about 100 funds) and about 40 funds that stand for an index. ([Tiingo's prices](https://www.tiingo.com/about/pricing))

## Update, back up, remove

- **Update:** in the menu choose **Help**, **Get the newest version**, download the file and install it over the old one. Save what you typed first: the installer closes the program. Your data stays. The program never looks for updates by itself.
- **Back up:** menu **File**, **Back up…** makes one ZIP file with what you made: plan, lists, notes and settings, without your Tiingo key. Public data isn't in it, because it can be loaded again. The file goes to your Documents folder unless you choose another place. **Restore…** reads it back; on a new installation do the first start before that, and pause the load on the page **Jobs** first. Restore only a backup that you made yourself. If your computer copies Documents to OneDrive or iCloud, the backup goes there too.
- **Remove:** Windows: **Settings**, **Apps**, **ERISA Suite**, **Uninstall**. Mac: drag the app to the Trash. Your data stays in its folder until you delete that too: `%LOCALAPPDATA%\ERISA Suite` on Windows, `~/Library/Application Support/ERISA Suite` on a Mac (menu **File**, **Open the data folder**).

## Your data

Everything stays in that folder on your computer. The program answers only to your own computer. While it runs, another person who is signed in to the same computer could open it too. It has no tracking. It talks to the SEC, the US Treasury and, if you gave a key, Tiingo. The key is stored encrypted and is never shown again in full. The file that opens it is in the same folder, so don't give that folder to anybody.

## What it doesn't do

- It doesn't give advice and doesn't choose funds for you.
- **A pass is not a decision.** The program looks at figures such as returns, risk and cost. It doesn't look at everything that matters. A [rule of the US Labor Department](https://www.federalregister.gov/documents/2026/12/10/2026-25049/fiduciary-duties-in-selecting-designated-investment-alternatives), in effect from February 16, 2027, describes one way to choose funds with care. It names performance, fees, liquidity, valuation, a benchmark and complexity. Write down what you looked at and why you decided.
- It isn't an investment manager and doesn't make anybody one.
- It doesn't trade, and it isn't connected to your plan's recordkeeper.
- It knows US mutual funds and ETFs. You can write down other funds, such as collective trusts, by hand.
- A 403(b) plan can usually hold mutual funds but not ETFs, and some 403(b) plans aren't under ERISA. The program doesn't check either.
- It doesn't know which share classes your plan can buy. Classes meant only for other funds and classes with a sales fee are left out of "Better-scoring funds", but one in the list can still be closed or meant for other investors.
- It can't give every fund a score: a fund needs three years of monthly returns. Without Tiingo's business plan the returns come from the SEC's reports, which are about four to seven months behind.
- For ETFs, Tiingo's returns follow the price on the exchange and the SEC's reports follow the value of what the ETF holds. The two can differ by half a point in a month. The program uses the report as soon as there is one.
- A score isn't final on the day it is made. Funds report late and correct what they reported, so the program scores the last four months again every month and the last twelve every quarter, and those scores can change. The screening of an earlier quarter stays as it was recorded.
- It shows costs as the SEC's data has them, with two decimals of a percent. A fund that costs 0.015% stands there with 0.01%.
- It has no sign-in. Don't open it to a network.

## For developers

Docker: `docker compose up -d --build`, then http://127.0.0.1:4610. Settings, such as your time zone: [`.env.example`](.env.example).

Without Docker you need Node.js 22 or newer and PostgreSQL 16:

```
npm ci
npm run build
DATABASE_URL=postgres://user:password@127.0.0.1:5432/database DATA_FOLDER=./data npm start
```

`npm run check` runs the type check, the tests of the server and the pages, and the build. The tests that need a database use the one in `TEST_DATABASE_URL`, or start a PostgreSQL 16 container by themselves when Docker runs. With neither they are left out. The tests in a browser run by themselves: `npm run test:ui` and `npm run test:browser`, after `npx playwright install chromium`. The window program is in [`desktop`](desktop), the addresses of the server are in [`docs/ADDRESSES.md`](docs/ADDRESSES.md). Security: [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). Styles and icons come in part from a third-party design system; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), which also names the packages the program is built from.

Mac is a trademark of Apple Inc. Microsoft and Windows are trademarks of the Microsoft group of companies. All other names belong to their owners. They stand here only to say what the program works with.

This is an independent open-source project. It isn't affiliated with, endorsed or supported by any company whose service or data it uses.
