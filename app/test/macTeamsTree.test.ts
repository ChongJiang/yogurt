import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The Mac helper is Swift; this pins the order that matters (#111). Teams shows its Leave and Mute buttons to
// accessibility only once asked, and a Teams window counts as a call only when it has one of them, so the helper must
// ask Teams for its tree before it looks for a call window there, not after it found one.
const swift = readFileSync(join(__dirname, '../native/yogurt-mac/main.swift'), 'utf8').replaceAll('\r\n', '\n')

describe('call-watch on the installed Google Meet Chrome app', () => {
  it('accepts only Meet Chrome apps as Chrome watch targets and reports them as Chrome to the parser', () => {
    const targets = swift.slice(swift.indexOf('func callWatchBundleID'), swift.indexOf('func owningApp'))
    expect(targets).toContain('hasPrefix("com.google.Chrome.app.")')
    expect(targets).toContain('CrAppModeShortcutURL')
    expect(targets).toContain('url.scheme == "https", url.host == "meet.google.com"')
    expect(targets).toContain('return "com.google.Chrome"')
    expect(swift).toContain('let id = callWatchBundleID(r), ids.contains(id)')
    expect(swift).toContain('callWatchBundleID($0) == id')
    expect(swift).toContain('let id = callWatchBundleID(target)')
    expect(swift).toContain('let id = callWatchBundleID(r), chromium.contains(id)')
    expect(swift).toContain('if id != target.bundleIdentifier && !isMeetTitle(title) { title = "Google Meet" }')
  })
})

describe('call-watch on the Teams desktop app (#111)', () => {
  it('asks Teams for its tree before looking for call controls', () => {
    const loop = swift.slice(swift.indexOf('func watchCalls'))
    const ask = loop.indexOf('askTree(')
    const look = loop.indexOf('callWindows(app')
    expect(ask).toBeGreaterThan(-1)
    expect(ask).toBeLessThan(look)
    expect(swift).toMatch(/func askTree[\s\S]*?hasPrefix\("com\.microsoft\.teams"\)/)
  })
  it("finds the Leave button deep in Teams' page: Chromium's own button search first, Teams' hangup-button id too (#111)", () => {
    const look = swift.slice(swift.indexOf('func hasCallControl'))
    expect(swift.slice(swift.indexOf('func searchButtons'), swift.indexOf('func hasCallControl'))).toContain('AXUIElementsForSearchPredicate')
    expect(look.indexOf('searchButtons(w)')).toBeGreaterThan(-1)
    expect(look.indexOf('searchButtons(w)')).toBeLessThan(look.indexOf('queue.removeFirst'))
    expect(swift).toMatch(/AXDOMIdentifier"\)\) == "hangup-button"/)
  })
  it('says in the log why no window was a call', () => {
    expect(swift).toContain('"no-call-window (\\(lastControlLook))"')
  })
  it("asks Chrome for the Meet page the way screen readers do, and turns that off when the watch ends", () => {
    const ask = swift.slice(swift.indexOf('func askTree'), swift.indexOf('func resetTrees'))
    expect(ask).toContain('"AXEnhancedUserInterface" as CFString, kCFBooleanTrue')
    expect(swift).toMatch(/readDataToEndOfFile\(\); DispatchQueue\.main\.sync \{ resetTrees\(\) \}; exit\(0\)/)
  })
  it("reads a Meet tab in a browser whose window title is only the browser's name, and asks the window itself for the page (#123)", () => {
    expect(swift).toMatch(/"com\.ardia\.browser", "company\.thebrowser\.dia", "com\.microsoft\.edgemac", "com\.brave\.Browser", "com\.apple\.Safari"\]\.contains\(id\)/)
    const windows = swift.slice(swift.indexOf('func callWindows'), swift.indexOf('func watchCalls'))
    expect(windows).toContain('browserTitle(id)')
    expect(windows).toContain('kAXFocusedWindowAttribute')
    expect(windows).toContain('let tab = browserTitle(id), browserCall(w, tab) { return ([w], tab) }')
    expect(windows.indexOf('let tab = browserTitle(id)')).toBeLessThan(windows.indexOf('for w in all {\n    guard Date() < callDiscoveryDeadline'))
    expect(swift.slice(swift.indexOf('func watchCalls'))).toContain('var title = tab ?? axText(axAttr(w, kAXTitleAttribute))')
    expect(swift).not.toContain('meetTabTitle')
    expect(swift).toMatch(/for w in wins\.prefix\(4\) \{ AXUIElementSetAttributeValue\(w, "AXManualAccessibility"/)
  })
  it('checks Teams browser windows and active tabs for call controls before sending them to the parser', () => {
    const windows = swift.slice(swift.indexOf('func callWindows'), swift.indexOf('func owningApp'))
    expect(windows).toMatch(/if !isTeamsTitle\(title\)[\s\S]*?prepareBrowser\(\)[\s\S]*?return hasCallControl\(w\)/)
    expect(windows).toContain('browserCall(w, title)')
    expect(windows).toContain('browserCall(w, tab)')
    expect(swift).toContain('callWindows(app, id, installedMeet: id != r.bundleIdentifier) { askTree(app, r, force: true) }')
  })
  it('shares a discovery cutoff across control scans and leaves time for the tree copy', () => {
    const scan = swift.slice(swift.indexOf('func hasCallControl'), swift.indexOf('func isMeetTitle'))
    expect(scan).toMatch(/guard Date\(\) < callDiscoveryDeadline[\s\S]*?searchButtons\(w\)/)
    expect(scan).toContain('while !queue.isEmpty && left > 0 && Date() < callDiscoveryDeadline')
    const loop = swift.slice(swift.indexOf('func watchCalls'))
    expect(loop).toContain('callDiscoveryDeadline = readDeadline.addingTimeInterval(-0.7)')
  })
  it('asks Teams (Chromium in a web view, not Electron) the way screen readers do, again until it takes, and its windows too (#138)', () => {
    const ask = swift.slice(swift.indexOf('func askTree'), swift.indexOf('func resetTrees'))
    // AXManualAccessibility is Electron's: the new Teams ignores it, as Chrome does
    expect(ask).not.toMatch(/if !id\.hasPrefix\("com\.microsoft\.teams"\) \{\s*AXUIElementSetAttributeValue\(app, "AXEnhancedUserInterface"/)
    expect(ask).toContain('AXEnhancedUserInterface')
    const windows = swift.slice(swift.indexOf('func callWindows'), swift.indexOf('func owningApp'))
    expect(windows).toMatch(/AXManualAccessibility[\s\S]*hasCallControl/)
  })
  it('searches the page itself when the window cannot be searched, and says which error and how much the walk saw (#138)', () => {
    const look = swift.slice(swift.indexOf('func hasCallControl'), swift.indexOf('func isMeetTitle'))
    expect(look).toContain('AXWebArea')
    expect(look).toContain('search unavailable (\\(')
    expect(look).toContain('elements')
  })
  it('pictures the Teams windows once when none is a call, so the next log shows what Teams gives (#138)', () => {
    const loop = swift.slice(swift.indexOf('func watchCalls'))
    expect(loop).toMatch(/"error": [\s\S]*"windows"/)
  })
  it('asks a busy Teams (cannotComplete) again until it answers (#138)', () => {
    const ask = swift.slice(swift.indexOf('func askTree'), swift.indexOf('func resetTrees'))
    expect(ask).toContain('.cannotComplete')
  })
  it('pictures every Teams window, minimised ones and ones only listed as children of the app too, and counts what the Mac shows (#138)', () => {
    const dump = swift.slice(swift.indexOf('func missedWindows'), swift.indexOf('func watchCalls'))
    expect(dump).toContain('kAXMinimizedAttribute')
    expect(dump).toContain('kAXChildrenAttribute')
    expect(dump).toContain('CGWindowListCopyWindowInfo')
    expect(swift.slice(swift.indexOf('func watchCalls'))).toContain('missedWindows(')
  })
  it('says when the page shows only a popup, which hides the rest of the page from accessibility (#138)', () => {
    const look = swift.slice(swift.indexOf('func hasCallControl'), swift.indexOf('func isMeetTitle'))
    expect(look).toContain('page shows only a popup')
  })
  it("copies a page element's DOM id when it has no AXIdentifier, so Teams' hangup-button reaches the reader on a Mac (#138)", () => {
    expect(swift).toMatch(/let axKeys = \[[^\]]*"AXDOMIdentifier"/)
    const copy = swift.slice(swift.indexOf('func axCopy'), swift.indexOf('let callControls'))
    expect(copy).toMatch(/n\["i"\] = x/)
    expect(copy).toContain('at(9)')
  })
})

// The new Teams (26334 and later) draws its pages in a nested app of its own, "Microsoft Teams WebView"
// (com.microsoft.teams2.helper): the app that owns the call window exposes only a native shell. Its page is built only
// when read a moment after the ask, and the read is not allowed at all on macOS 27.3+ until the WebView app is added
// to System & App Protection Override.
describe('call-watch on the new Teams WebView app (#138)', () => {
  it('reads the nested Microsoft Teams WebView app too, where the page is built, and asks it for its tree', () => {
    expect(swift).toMatch(/func isTeamsWebView[\s\S]*?com\.microsoft\.teams2\.helper[\s\S]*?Microsoft Teams WebView\.app/)
    expect(swift.slice(swift.indexOf('let chromium'), swift.indexOf('var askedTree'))).toContain('"com.microsoft.teams2.helper"')
    expect(swift.slice(swift.indexOf('func watchCalls'))).toContain('isTeamsWebView')
  })
  it('reads again every 10 ms for a moment after asking Teams, since the page builds only when read just after the ask', () => {
    expect(swift.slice(swift.indexOf('func watchCalls'))).toMatch(/usleep\(10_000\)/)
  })
  it('asks a Teams process again while its page stays closed, waiting longer each time up to 64 s', () => {
    expect(swift).toMatch(/teamsAsks/)
    const ask = swift.slice(swift.indexOf('func askTree'), swift.indexOf('func resetTrees'))
    expect(ask).toMatch(/min\(64/)
  })
  it('turns AXEnhancedUserInterface back off at the end even when Teams answered the ask with an error', () => {
    const ask = swift.slice(swift.indexOf('func askTree'), swift.indexOf('func resetTrees'))
    expect(ask).not.toMatch(/if asked == \.success \{ enhanced\.append/)
    expect(ask).toMatch(/enhanced\.append/)
  })
  it('stops asking a Teams process once its call window is found', () => {
    expect(swift.slice(swift.indexOf('func watchCalls'))).toMatch(/askedTree\.insert/)
  })
  it("says in the log when Accessibility is not allowed to read the app (macOS 27.3+ System & App Protection Override)", () => {
    const look = swift.slice(swift.indexOf('func hasCallControl'), swift.indexOf('func isMeetTitle'))
    expect(look).toMatch(/\.apiDisabled/)
    expect(look).toContain('System & App Protection Override')
  })
})

describe('call-watch permission on macOS 27.3+ (scoped Accessibility)', () => {
  it('says in the log when the app denies accessibility (-25211): the Teams WebView app must be allowed in System & App Protection Override', () => {
    const ask = swift.slice(swift.indexOf('func askTree'), swift.indexOf('func resetTrees'))
    expect(ask).toMatch(/\.apiDisabled/)
    expect(ask).toContain('System & App Protection Override')
  })
})
