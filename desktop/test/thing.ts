import { expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { environment, resources, type Outside, type Thing } from './program.js'

// What a person does in ERISA Suite: the first start, the name of the plan, and one fund typed in by hand.

/** To a page of the program. The window has no fixed address of its own in the tests, so it is taken from the page that is open. */
const go = (page: Page, route: string) => page.goto(new URL(route, page.url()).href)
/** The beginning of the sentence to tick (a mark for "needed" stands before it). The rest may differ in an older version, which the update test starts too; e2e/work.spec.ts holds it word for word. */
const SENTENCE = /This is a research tool/
const settled = async (page: Page) => {
  await expect(page.locator('h1').first()).toBeVisible()
  await expect(page.locator('.slds-spinner')).toHaveCount(0)
}
const post = (page: Page, route: string) => page.evaluate(async (r) => { const answer = await fetch(r, { method: 'POST' }); if (!answer.ok) throw new Error(`${r} answered ${answer.status}`) }, route)
const firstStartDone = (page: Page) => page.evaluate(async () => ((await (await fetch('/api/setup')).json()) as { done: boolean }).done)

/**
 * Saving the first start begins to load public data from the SEC, and the SEC asks every program to say who it is.
 * A test has no name to give. So it enters a made-up one, and a made-up SEC on this computer takes the place of the real one:
 * it writes down what it is asked and never answers, so the load waits at its first step and nothing else is asked.
 * Whoever wants to try the first start with the real SEC puts an own e-mail address into SEC_CONTACT_EMAIL before the tests.
 */
const ownAddress = process.env.SEC_CONTACT_EMAIL?.trim() || null
const MADE_UP = { name: 'Test run', email: 'test@example.com' }
/** The setting of the server that sends everything meant for the SEC to an address on this computer. */
const STAND_IN = 'SEC_TEST_ADDRESS'
let madeUpSec: Server | null = null
const asked: { what: string; who: string }[] = []

const outside: Outside = {
  madeUp: !ownAddress,
  who: `${MADE_UP.name} ${MADE_UP.email}`,
  start: async (): Promise<Record<string, string>> => {
    if (ownAddress) return {}
    const server = createServer((request) => { asked.push({ what: request.url ?? '', who: request.headers['user-agent'] ?? '' }) })
    await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve) })
    madeUpSec = server
    return { [STAND_IN]: `http://127.0.0.1:${outside.port()}` }
  },
  stop: async () => {
    const server = madeUpSec
    madeUpSec = null
    if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections() })
  },
  port: () => (madeUpSec?.address() as { port: number } | null)?.port ?? 0,
  asked: () => [...asked],
}

/** A made-up name is entered only when it is sure that the real SEC cannot hear it. Otherwise the test stops here, before anything is entered. */
function realSecIsOutOfReach(): void {
  if (!madeUpSec || environment()[STAND_IN] !== `http://127.0.0.1:${outside.port()}`) throw new Error('The made-up SEC of the tests is not running, so nothing is entered in the first start.')
  if (!readFileSync(path.join(resources, 'program', 'server', 'server.mjs'), 'utf8').includes(STAND_IN)) throw new Error(`The server of this program does not know the setting ${STAND_IN}. It would ask the real SEC under a made-up name, so nothing is entered in the first start.`)
}

/** The first start as a person does it, without a Tiingo key. Saving it begins the first load of public data, which the test stops again at once. */
async function firstStart(page: Page): Promise<void> {
  if (await firstStartDone(page)) return
  if (!ownAddress) realSecIsOutOfReach()
  const before = asked.length
  await go(page, '/')
  await expect(page.getByRole('heading', { level: 1, name: 'Welcome to ERISA Suite' })).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await page.getByLabel('Contact name').fill(MADE_UP.name)
  await page.getByLabel('Contact e-mail').fill(ownAddress ?? MADE_UP.email)
  await page.getByText(SENTENCE).click()
  await page.getByRole('button', { name: 'Save and start' }).click()
  await expect(page.locator('#sf-navigation')).toBeVisible()
  // The first question of the load has arrived at the made-up SEC: the proof that the program asks there.
  if (!ownAddress) await expect.poll(() => asked.length, { timeout: 60_000, message: 'the load did not ask the made-up SEC' }).toBeGreaterThan(before)
  await post(page, '/api/load/pause')
}

export const thing: Thing = {
  firstStart,
  save: async (page, text) => {
    await firstStart(page)
    await go(page, '/plan')
    await settled(page)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByLabel('Name of the plan').fill(`Plan ${text}`)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: new RegExp(`Plan ${text}`) })).toBeVisible()

    await go(page, '/manual-funds/new')
    await settled(page)
    await page.getByRole('textbox', { name: /^\W*Name$/ }).fill(`Fund ${text}`)
    await page.getByLabel('Bonds').fill('95')
    await page.getByLabel('Cash').fill('5')
    await page.getByRole('button', { name: 'Suggest a group' }).click()
    await expect(page.getByText(/: 95% bonds/)).toBeVisible()
    await page.getByLabel('Expense ratio (%)').fill('0.35')
    await page.getByLabel('Calendar years').fill('2024 2.5\n2025 3.1')
    await page.getByRole('button', { name: 'Save the fund' }).click()
    // Saved: the program goes to the fund's own page. The list of these funds shows it under its name.
    await page.waitForURL(/\/manual-funds\/\d+$/)
    await go(page, '/manual-funds')
    await settled(page)
    await expect(page.getByRole('link', { name: `Fund ${text}`, exact: true })).toBeVisible()
  },
  // The fund typed in under this name is in the list, and the plan still has a name that was given to it.
  isThere: async (page, text) => {
    if (!(await firstStartDone(page))) return false
    await go(page, '/manual-funds')
    await settled(page)
    if (await page.getByRole('link', { name: `Fund ${text}`, exact: true }).count() === 0) return false
    await go(page, '/plan')
    await settled(page)
    return /Plan /.test(await page.locator('h1').first().innerText())
  },
  // The name of a fund that is typed in by hand, typed and left on its page.
  type: async (page, text) => {
    await firstStart(page)
    await go(page, '/manual-funds/new')
    await settled(page)
    const field = page.getByRole('textbox', { name: /^\W*Name$/ })
    await field.click()
    await field.pressSequentially(text)
  },
  typed: async (page, text) => {
    const field = page.getByRole('textbox', { name: /^\W*Name$/ })
    return await field.count() > 0 && await field.inputValue() === text
  },
  // The first load of public data is the long work of this program. It is asked for without the page, because the window can be hidden then.
  loading: async (page, on) => {
    await firstStart(page)
    await post(page, on ? '/api/load/start' : '/api/load/pause')
  },
  // The report of the plan, asked for as the Reports page asks.
  pdf: async (page) => {
    await firstStart(page)
    const [status, bytes] = await page.evaluate(async () => {
      const answer = await fetch('/api/plan/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ notes: 'A note for the report.' }) })
      return [answer.status, Array.from(new Uint8Array(await answer.arrayBuffer()))] as const
    })
    if (status !== 200) throw new Error(`The report answered ${status}: ${Buffer.from(bytes).toString().slice(0, 300)}`)
    return Buffer.from(bytes)
  },
  standIn: null,
  outside,
}
