import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { pickableLanguages, spokenLanguageName } from '../../../shared/spoken'
import { language, t } from '../../../shared/i18n'
import { LoadingContent } from './LoadingContent'
import { SettingsInfo, SettingsLabel } from './SettingsKit'
import { Modal, ModalClose } from './Modal'
import { retryToast, toasts } from './TrashToast'
import { PopupLayer } from './PopupLayer'
import { usePopoverPresence } from '../motion'
import { Check, ChevronDown } from './Icons'
import { ActionTooltip } from './ActionTooltip'

/** the main languages of meetings (checkboxes; none = Auto), and how to save a new pick */
export function useLanguages(): readonly [string[] | undefined, (v: string[]) => Promise<boolean>] {
  const [languages, setLanguages] = useState<string[]>()
  const revision = useRef(0)
  const saving = useRef(false)
  useEffect(() => {
    const load = async () => {
      if (saving.current) return
      const request = ++revision.current
      try {
        const prefs = await window.yogurt.settings.get()
        if (request === revision.current) { setLanguages(prefs.languages); toasts.close('languages-read-error') }
      } catch { if (request === revision.current) retryToast('languages-read-error', t("Couldn't load the languages."), 'languages-read-retry', load) }
    }
    load()
    window.addEventListener('focus', load)
    return () => { revision.current++; window.removeEventListener('focus', load) }
  }, [])
  const pick = async (v: string[]): Promise<boolean> => {
    const request = ++revision.current
    saving.current = true
    try {
      const saved = await window.yogurt.settings.setLanguages(v)
      if (saved === false) return false
      if (request === revision.current) { setLanguages(v); toasts.close('languages-save-error') }
      return true
    } catch {
      if (request === revision.current) retryToast('languages-save-error', t("Couldn't change the languages."), 'languages-save-retry', async () => { await pick(v) })
      return false
    } finally { if (request === revision.current) saving.current = false }
  }
  return [languages, pick]
}

/** the label the language chip and Settings show: 'Auto' when none are checked */
export function languagesLabel(codes: string[], ui: string): string {
  return codes.length ? codes.map((code) => spokenLanguageName(code, ui)).join(', ') : t('Auto')
}

function LanguageChoices({ value, onChange, disabled = false, tall = false, testId = 'language-options' }: { value: string[]; onChange: (next: string[]) => void; disabled?: boolean; tall?: boolean; testId?: string }) {
  const ui = language()
  const rows = useMemo(() => [{ code: 'en', name: spokenLanguageName('en', ui) }, ...pickableLanguages(ui)], [ui])
  const toggle = (code: string) => {
    const next = value.includes(code) ? value.filter((c) => c !== code) : [...value, code]
    onChange(next)
  }
  return (
    <div data-testid={testId} role="group" aria-label={t('Main languages')} className={`main-language-list ${tall ? 'main-language-list-tall' : ''} workspace-menu-options h-52 overflow-y-auto rounded-lg border border-line bg-float p-1`}>
      <p className="px-2 py-1.5 text-xs text-muted">{t('No languages picked: Auto detects every language.')}</p>
      {rows.map((row) => (
        <label key={row.code} className="workspace-menu-row flex cursor-pointer items-center gap-2.5" data-testid="language-option" data-code={row.code}>
          <input type="checkbox" data-testid={`language-checkbox-${row.code}`} disabled={disabled} checked={value.includes(row.code)} onChange={() => toggle(row.code)} className="accent-[var(--accent,currentColor)]" />
          <span>{row.name}</span>
          {value.includes(row.code) && <Check size={14} aria-hidden="true" className="ms-auto" />}
        </label>
      ))}
    </div>
  )
}

/** Settings → Language: the languages meetings are mostly in (checkboxes; none = Auto) */
export function MainLanguagesSetting({ description, disabled = false }: { description?: string; disabled?: boolean } = {}) {
  const [value, pick] = useLanguages()
  return (
    <LoadingContent pending={!value}><div className="settings-row" data-testid="settings-languages">
      <div className="settings-row-copy">
        <SettingsLabel htmlFor="settings-main-languages" className="settings-label">{t('Main languages')}</SettingsLabel>
        <SettingsInfo id="settings-main-languages-description">{description ?? t('Pick the languages your meetings are in. Other languages are still detected automatically.')}</SettingsInfo>
      </div>
      <div className="w-full max-w-sm">
        {value && <LanguageChoices tall value={value} disabled={disabled} onChange={(next) => void pick(next)} testId="settings-language-options" />}
      </div>
    </div></LoadingContent>
  )
}

type MeetingLanguages = { id: string; recording: boolean; /** why the picker stands still */ unavailable?: string; transcribe: () => Promise<boolean> }
/** The main languages beside the transcript tools (checkboxes in a popover). */
export function LanguageSetMenu({ state: [value, pick], meeting, disabled = false }: { state: readonly [string[] | undefined, (v: string[]) => Promise<boolean>]; meeting?: MeetingLanguages; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const presence = usePopoverPresence(open)
  const root = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const choice = useRef(0)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  useEffect(() => () => { choice.current++ }, [])
  const ui = language()

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); button.current?.focus() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const change = async (next: string[]) => {
    const request = ++choice.current
    if (await pick(next) === false) return
    if (!meeting) return
    setOpen(false); button.current?.focus()
    if (await window.yogurt.transcript.canReread(meeting.id).catch(() => false) && request === choice.current) {
      button.current?.focus({ preventScroll: true })
      setClosing(false); setConfirm(languagesLabel(next, ui))
    }
  }
  const transcribe = async () => {
    if (!confirm || !meeting || busy) return
    setBusy(true)
    try { if (await meeting.transcribe()) setClosing(true) }
    finally { setBusy(false) }
  }

  if (!value) return null
  const name = languagesLabel(value, ui)
  const about = t('Pick the languages your meetings are in. Other languages are still detected automatically.')
  return (
    <div ref={root} className="relative flex min-w-0 items-center">
      {confirm && <Modal testId="spoken-confirm" role="alertdialog"
        title={t('Transcribe again with these languages?')}
        description={meeting?.recording
          ? t('Yogurt will transcribe this recording again after you stop. New words use the new languages now.')
          : t('Yogurt can listen to this recording again using the new language setting.')}
        onCancel={() => setConfirm(null)} busy={busy} closing={closing}>
        <div className="modal-actions">
          <button data-testid="spoken-confirm-yes" data-dialog-focus className="modal-button primary" disabled={busy || closing} onClick={() => void transcribe()}>{t('Transcribe again')}</button>
          <ModalClose data-dialog-cancel data-testid="spoken-confirm-no" className="workspace-button" disabled={busy}>{t('Not now')}</ModalClose>
        </div>
      </Modal>}
      <ActionTooltip visibleText="[data-testid=spoken-name]" label={meeting?.unavailable} wrap><button ref={button} data-testid="spoken-chip" aria-haspopup="dialog" aria-expanded={!!open} aria-label={name}
        aria-disabled={disabled || !!meeting?.unavailable} aria-description={meeting?.unavailable} onClick={disabled || meeting?.unavailable ? undefined : () => setOpen((o) => !o)} className="bar-btn aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs leading-5 text-muted hover:text-ink aria-expanded:text-ink">
        <span data-testid="spoken-name" className="truncate">{name}</span>
        <ChevronDown size={11} aria-hidden="true" className="shrink-0" />
      </button></ActionTooltip>
      {presence.value && (
        <PopupLayer anchor={button} offset={4}>
          <div ref={menu} data-testid="spoken-menu" {...presence.props} className="menu-entry workspace-menu w-64">
            <p className="px-2 pb-1 pt-1.5 text-xs text-muted">{about}</p>
            <LanguageChoices value={value} onChange={(next) => void change(next)} testId="spoken-language-options" />
          </div>
        </PopupLayer>
      )}
    </div>
  )
}

/** The main languages beside the transcript tools. */
export const MainLanguagesMenu = (meeting: MeetingLanguages) => <LanguageSetMenu key={meeting.id} state={useLanguages()} meeting={meeting} />
