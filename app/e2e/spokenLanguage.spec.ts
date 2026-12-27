import { openFromCorner } from './cornerNavigation'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')

async function launch(userData = mkdtempSync(join(tmpdir(), 'yogurt-spoken-')), system?: string) {
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData, ...(system ? { YOGURT_SYSTEM_LANGUAGES: system } : {}) } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page, userData }
}
const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>
const told = async (app: ElectronApplication) => (await fake<{ languages: string[] }>(app, 'prompts')).languages
const saved = (userData: string) => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).spokenLanguages as string[] | undefined

test('main language checkboxes: English only by default, more than one by chunk, none is Auto; the chip and Settings share the pick', async () => {
  const a = await launch()
  const { app, page } = a
  try {
    await page.locator('#workspace-actions').getByRole('button', { name: 'Record', exact: true }).click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await page.getByTestId('note-transcript-toggle').click()
    await expect(page.getByTestId('spoken-name')).toHaveText('English')
    // Whisper is told English, nothing is detected
    await expect.poll(async () => (await told(app)).length, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(new Set(await told(app))).toEqual(new Set(['en']))

    await page.getByTestId('spoken-chip').click()
    const menu = page.getByTestId('spoken-menu')
    await expect(menu).toBeVisible()
    await expect(page.getByTestId('language-checkbox-en')).toBeChecked()
    await expect(page.getByTestId('language-checkbox-zh')).not.toBeChecked()
    await expect(page.getByTestId('language-option').first()).toHaveAttribute('data-code', 'en')

    // Picking 中文 too: English + Chinese, each chunk's language heard first
    const beforeMulti = (await told(app)).length
    await page.getByTestId('language-checkbox-zh').check()
    await expect(menu).toHaveCount(0)
    await expect(page.getByTestId('spoken-name')).toHaveText('English, Chinese')
    await expect.poll(() => saved(a.userData)).toEqual(['en', 'zh'])
    await expect.poll(async () => (await told(app)).slice(beforeMulti), { timeout: 30_000 }).toContain('auto')
    // a meeting still recording asks whether to read it again
    const no = page.getByTestId('spoken-confirm-no')
    if (await no.count()) await no.click()

    // reopening shows both checked; unchecking English leaves Chinese alone, told to whisper
    await page.getByTestId('spoken-chip').click()
    await expect(page.getByTestId('language-checkbox-en')).toBeChecked()
    await expect(page.getByTestId('language-checkbox-zh')).toBeChecked()
    const beforeZh = (await told(app)).length
    await page.getByTestId('language-checkbox-en').uncheck()
    await expect(page.getByTestId('spoken-name')).toHaveText('Chinese')
    await expect.poll(() => saved(a.userData)).toEqual(['zh'])
    await expect.poll(async () => (await told(app)).slice(beforeZh), { timeout: 30_000 }).toContain('zh')
    if (await page.getByTestId('spoken-confirm-no').count()) await page.getByTestId('spoken-confirm-no').click()

    // none checked: Auto detects every language
    await page.getByTestId('spoken-chip').click()
    await page.getByTestId('language-checkbox-zh').uncheck()
    await expect(page.getByTestId('spoken-name')).toHaveText('Auto')
    await expect.poll(() => saved(a.userData)).toEqual([])
    await expect.poll(async () => (await told(app)).slice(beforeZh), { timeout: 30_000 }).toContain('auto')
    if (await page.getByTestId('spoken-confirm-no').count()) await page.getByTestId('spoken-confirm-no').click()

    await page.getByTestId('note-stop').click()
    await expect(page.getByTestId('note-state')).not.toHaveAttribute('data-state', 'recording')

    // Settings → Language shows the same checkboxes; picking there changes the next recording
    await openFromCorner(page, 'settings-open', 'recording', 'language')
    await expect(page.getByTestId('settings-languages')).toBeVisible()
    await expect(page.getByTestId('settings-language-options').getByTestId('language-checkbox-en')).not.toBeChecked()
    await page.getByTestId('settings-language-options').getByTestId('language-checkbox-en').check()
    await expect.poll(() => saved(a.userData)).toEqual(['en'])
    await expect.poll(() => page.evaluate(() => window.yogurt.settings.get().then((p) => p.languages))).toEqual(['en'])
    await page.getByTestId('settings-language-options').getByTestId('language-checkbox-zh').check()
    await expect.poll(() => saved(a.userData)).toEqual(['en', 'zh'])
  } finally { await app.close() }

  // after a relaunch the saved set is shown and used
  const b = await launch(a.userData)
  try {
    await expect.poll(() => b.page.evaluate(() => window.yogurt.settings.get().then((p) => p.languages))).toEqual(['en', 'zh'])
    await b.page.locator('#workspace-actions').getByRole('button', { name: 'Record', exact: true }).click()
    await b.page.getByTestId('note-transcript-toggle').click()
    await expect(b.page.getByTestId('spoken-name')).toHaveText('English, Chinese')
    await expect.poll(async () => (await told(b.app)).length, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(new Set(await told(b.app))).toEqual(new Set(['auto']))
  } finally { await b.app.close() }
})

test('a language picked: the interface\'s own comes first after English, and whisper is told it', async () => {
  const { app, page, userData } = await launch(undefined, 'es-ES')
  try {
    await page.locator('#workspace-actions').getByRole('button', { name: 'Grabar', exact: true }).click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await page.getByTestId('note-transcript-toggle').click()
    await page.getByTestId('spoken-chip').click()
    await expect(page.getByTestId('language-option').first()).toHaveAttribute('data-code', 'en')
    await expect(page.getByTestId('language-option').nth(1)).toHaveAttribute('data-code', 'es')
    const before = (await told(app)).length
    await page.getByTestId('language-checkbox-es').check()
    await expect(page.getByTestId('spoken-name')).toHaveText(/Español/)
    await expect.poll(() => saved(userData)).toEqual(['en', 'es'])
    if (await page.getByTestId('spoken-confirm-no').count()) await page.getByTestId('spoken-confirm-no').click()
    // English + Spanish still hears each chunk's language
    await expect.poll(async () => (await told(app)).slice(before), { timeout: 30_000 }).toContain('auto')
    await page.getByTestId('spoken-chip').click()
    await page.getByTestId('language-checkbox-en').uncheck()
    await expect.poll(() => saved(userData)).toEqual(['es'])
    await expect.poll(async () => (await told(app)).slice(before), { timeout: 30_000 }).toContain('es')
  } finally { await app.close() }
})
