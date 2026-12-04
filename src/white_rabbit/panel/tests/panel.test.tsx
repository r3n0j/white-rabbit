import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const VIEW = {
  mrs: [
    { label: 'atlas-api!45', url: 'https://gitlab.com/g/atlas-api/-/merge_requests/45', state: 'merged', title: 'feat: x', fresh: true },
    { label: 'ops!3', url: 'https://gitlab.com/g/ops/-/merge_requests/3', state: 'opened', title: null, fresh: false },
  ],
  counts: { merged: 1, to_merge: 1 },
  notes: [
    { title: 'plan', action: 'created', link: 'obsidian://open?vault=V&file=plan' },
    { title: 'edited', action: 'modified', link: 'obsidian://open?vault=V&file=edited' },
  ],
  todos: [{ text: 'Relire ops!3', next: true }],
  then: null,
  display: 'band',
}

const AUTO = '[WR-auto]'
const MANUAL = '[WR-manual]'

const kept = new Map<string, unknown>()

function panes(on: On) {
  const open = new Set<string>()
  kept.clear()
  on('store.get', async (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', async (_, e) => {
    kept.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.id', async () => ({ value: 'sid' }))
  on('clock.now', async () => ({ value: Date.parse('2026-11-25T15:00:00') }))
  on('session.model', async () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', async () => ({ value: {
    startedAt: Date.parse('2026-11-12T15:00:00'),
    context: { tokens: 84_000, window: 200_000, percent: 42 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 62, resetsAt: '2026-11-25T17:00:00' }],
    cost: { usd: 3.2 },
  } }) as never)
  on('ui.open', async (_, e) => {
    open.add(e.id)
    return { value: { isPlaced: true as const } }
  })
  on('ui.close', async (_, e) => {
    open.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', async () => ({
    value: [...open].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })),
  }))
  return open
}

const PANE_PROPS = { title: 'White rabbit', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} }

const BAND = {
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns: 120, scroll: { offset: 0, bodyRows: 3 }, view: {} },
} as const

test('the band summarises the session and its button toggles the pane', async ($, on) => {
  const open = panes(on)
  on('process.run', async (_, e) => ({ value: { exitCode: 0, stdout: e.argv[1] === 'view' ? JSON.stringify(VIEW) : '', stderr: '' } }))
  await $.command.run({ command: 'rabbit', args: 'place band' })
  await $.command.run({ command: 'rabbit', args: '' })
  expect([...open]).toEqual(['white-rabbit'])

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'white-rabbit-panel', surface, ...BAND })
    expect(await ui.find({ key: 'open' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▸ Relire ops!3/ })).toBeDefined()
    expect(await ui.find({ text: 'plan' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /1 to merge/ })).toBeDefined()
    await ui.unmount()
  }

  const band = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...BAND })
  await band.press({ key: 'open' })
  expect([...open]).toEqual([])
  open.add('ghost')
  await band.press({ key: 'open' })
  expect([...open].sort()).toEqual(['ghost', 'white-rabbit'])
  await band.unmount()
})

test('the button reopens a pane closed behind its back', async ($, on) => {
  const open = panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  await $.command.run({ command: 'rabbit', args: 'place band' })
  await $.command.run({ command: 'rabbit', args: '' })
  open.clear()
  const band = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...BAND })
  await band.press({ key: 'open' })
  expect([...open]).toEqual(['white-rabbit'])
  await band.unmount()
})

test('the pane lists the merge requests, notes and to-do, and a fresh merge is announced', async ($, on) => {
  panes(on)
  const toasts: string[] = []
  on('ui.toast', async (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  await $.command.run({ command: 'rabbit', args: '' })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'white-rabbit-panel', surface, component: 'Pane', requestId: 'white-rabbit', props: PANE_PROPS as never,
    })
    expect(await ui.find({ type: 'Text', text: /▸ Relire ops!3/ })).toBeDefined()
    expect((await ui.find({ key: 'done-Relire ops!3' }))?.props.label).toBe(' ☐ ')
    expect(await ui.find({ type: 'Text', text: /To-do 1/ })).toBeDefined()
    await ui.press({ key: 'tab-mr' })
    expect(kept.get('tab')).toBe('mr')
    expect((await ui.find({ type: 'Link', text: 'atlas-api!45' }))?.props.href).toBe(VIEW.mrs[0]?.url)
    expect(await ui.find({ type: 'Text', text: /Relire/ })).toBeUndefined()
    await ui.press({ key: 'tab-notes' })
    if (surface === 'terminal') {
      expect((await ui.find({ type: 'Link', text: 'plan' }))?.props.href).toBe(VIEW.notes[0]?.link)
    }
    expect(await ui.find({ key: 'fold-notes-modified' })).toBeDefined()
    await ui.press({ key: 'tab-todo' })
    await ui.unmount()
  }
  expect(toasts).toEqual(['🐇 atlas-api!45 merged'])
})

test('nothing is drawn above the prompt when the session left nothing', async ($, on) => {
  panes(on)
  on('process.run', async () => ({ value: {
    exitCode: 0, stdout: JSON.stringify({ mrs: [], counts: { merged: 0, to_merge: 0 }, notes: [], todos: [], then: null }), stderr: '',
  } }))
  on('ui.render', async ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine" />
  })
  await $.command.run({ command: 'rabbit', args: '' })
  const ui = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...BAND })
  expect(await ui.find({ key: 'engine' })).toBeDefined()
  expect(await ui.find({ key: 'open' })).toBeUndefined()
  await ui.unmount()
})

test('/rabbit place moves the button out of the band', async ($, on) => {
  const open = panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  on('ui.render', async ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine" />
  })
  await $.command.run({ command: 'rabbit', args: 'place nowhere' })
  await $.command.run({ command: 'rabbit', args: '' })
  await $.command.run({ command: 'rabbit', args: '' })

  const sites = {
    hint: { component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '? for shortcuts' } },
    mode: { component: 'SessionMode', props: { modes: ['focus'] } },
    turn: { component: 'TurnDuration', props: { word: 'Baked', durationMs: 64_000 } },
  } as const
  for (const [where, site] of Object.entries(sites)) {
    await $.command.run({ command: 'rabbit', args: `place ${where}` } as never)
    const band = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...BAND })
    expect(await band.find({ key: 'open' })).toBeUndefined()
    await band.unmount()
    const ui = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...site } as never)
    await ui.press({ key: 'open' })
    expect([...open]).toEqual(['white-rabbit'])
    await ui.press({ key: 'open' })
    expect([...open]).toEqual([])
    await ui.unmount()
  }
  const turn = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...sites.turn } as never)
  expect(await turn.find({ type: 'Text', text: /Baked for 1m 4s/ })).toBeDefined()
  await turn.unmount()
})

test('/rabbit place and /rabbit color cycle without an argument', async ($, on) => {
  panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  const said = async (args: string) => ((await $.command.run({ command: 'rabbit', args })) as { text: string }).text

  expect(await said('place')).toMatch(/\(turn\)/)
  expect(await said('place')).toMatch(/\(band\)/)
  expect(await said('place hint')).toMatch(/\(hint\)/)
  expect(await said('place')).toMatch(/\(mode\)/)
  expect(await said('place nowhere')).toMatch(/Unknown place/)

  expect(await said('color')).toBe('Rabbit pane painted matrix.')
  expect(await said('color')).toBe('Rabbit pane painted night.')
  await $.command.run({ command: 'rabbit', args: '' })
  const ui = await $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit',
    props: PANE_PROPS as never,
  })
  expect((await ui.find({ key: 'body' }))?.props.backgroundColor).toBe('#1e1e2e')
  expect((await ui.find({ type: 'Text', text: / ▸ To-do 1 / }))?.props.backgroundColor).toBe('#89b4fa')
  await ui.unmount()
  expect(await said('color ember')).toBe('Rabbit pane painted ember.')
  expect(await said('color')).toBe('Rabbit pane painted default.')
})

test('/rabbit display moves MR, notes and next between the statusline, the band and nowhere', async ($, on) => {
  panes(on)
  let shown = 'band'
  const calls: string[][] = []
  on('process.run', async (_, e) => {
    calls.push([...e.argv])
    if (e.argv[1] === 'config') shown = e.argv[4] ?? shown
    return { value: { exitCode: 0, stdout: JSON.stringify({ ...VIEW, display: shown }), stderr: '' } }
  })
  await $.command.run({ command: 'rabbit', args: 'place band' })
  await $.command.run({ command: 'rabbit', args: '' })
  await $.command.run({ command: 'rabbit', args: '' })
  const said = async (args: string) => ((await $.command.run({ command: 'rabbit', args })) as { text: string }).text

  expect(await said('display')).toMatch(/\(off\)/)
  expect(calls).toContainEqual(['white-rabbit', 'config', 'set', 'display.summary', 'off'])
  const band = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...BAND })
  expect(await band.find({ key: 'open' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: /Relire/ })).toBeUndefined()
  expect(await band.find({ type: 'Link', text: 'plan' })).toBeUndefined()
  await band.unmount()

  expect(await said('display')).toMatch(/\(statusline\)/)
  expect(await said('display band')).toMatch(/\(band\)/)
  const back = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...BAND })
  expect(await back.find({ type: 'Text', text: /▸ Relire ops!3/ })).toBeDefined()
  await back.unmount()
  expect(await said('display nowhere')).toMatch(/Unknown display/)
})

test('the button place and the palette are kept in the store', async ($, on) => {
  panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  await $.command.run({ command: 'rabbit', args: 'place mode' })
  await $.command.run({ command: 'rabbit', args: 'color matrix' })
  expect(kept.get('placement')).toBe('mode')
  expect(kept.get('palette')).toBe('matrix')
})

test('the footer holds the rabbit button by default and Nebuchadnezzar when matrix is installed', async ($, on) => {
  panes(on)
  const calls: string[][] = []
  on('process.run', async (_, e) => {
    calls.push([...e.argv])
    return { value: { exitCode: 0, stdout: e.argv[1] === 'view' ? JSON.stringify(VIEW) : '', stderr: '' } }
  })
  on('command.register', async () => ({ value: undefined }))
  on('clock.every', async () => ({ value: undefined }))
  on('session.start', async (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ source: 'startup', cwd: '/tmp' } as never)
  await $.command.run({ command: 'rabbit', args: 'color matrix' })
  const footer = { component: 'SessionMode', props: { modes: [] } } as const
  const ui = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...footer } as never)
  expect(await ui.find({ key: 'open' })).toBeDefined()
  await ui.press({ key: 'neb' })
  expect(calls).toContainEqual(['matrix', 'focus', 'neb', '--raise'])
  await ui.unmount()

  await $.command.run({ command: 'rabbit', args: 'place band' })
  const after = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...footer } as never)
  expect(await after.find({ key: 'open' })).toBeUndefined()
  expect(await after.find({ key: 'neb' })).toBeDefined()
  await after.unmount()
  const pane = await $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit',
    props: PANE_PROPS as never,
  })
  expect(await pane.find({ key: 'neb' })).toBeUndefined()
  await pane.unmount()
})

test('the MR tab splits open, merged this turn and merged earlier, each section folding on its header', async ($, on) => {
  panes(on)
  const old = { label: 'ops!1', url: 'https://gitlab.com/g/ops/-/merge_requests/1', state: 'merged', title: null, fresh: false }
  const older = { ...old, label: 'ops!0', url: 'https://gitlab.com/g/ops/-/merge_requests/0', merged_at: '2026-11-25T12:00:00Z' }
  Object.assign(old, { merged_at: '2026-11-24T09:30:00Z' })
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify({ ...VIEW, mrs: [older, ...VIEW.mrs, old] }), stderr: '' } }))
  await $.command.run({ command: 'rabbit', args: '' })
  const ui = await $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit', props: PANE_PROPS as never,
  })
  await ui.press({ key: 'tab-mr' })
  expect((await ui.find({ key: 'fold-mr-open' }))?.props.label).toBe(' ▾ ● OPEN 1 ')
  expect((await ui.find({ key: 'fold-mr-fresh' }))?.props.label).toBe(' ▾ ✓ MERGED THIS TURN 1 ')
  expect((await ui.find({ key: 'fold-mr-merged' }))?.props.label).toBe(' ▸ ✓ MERGED 2 ')
  expect(await ui.find({ key: 'fold-mr-closed' })).toBeUndefined()
  expect(await ui.find({ type: 'Link', text: 'ops!1' })).toBeUndefined()

  await ui.press({ key: 'fold-mr-merged' })
  const merged = await ui.findAll({ type: 'Link', text: /^ops!\d$/ })
  expect(merged.map(link => link.text)).toEqual(['ops!3', 'ops!0', 'ops!1'])
  expect(await ui.find({ type: 'Text', text: /✓ merged 2[45]\/11 \d\d:\d\d/ })).toBeDefined()
  await ui.press({ key: 'fold-mr-open' })
  expect(await ui.find({ type: 'Link', text: 'ops!3' })).toBeUndefined()
  expect(kept.get('folds')).toEqual({ 'mr-merged': false, 'mr-open': true })
  await ui.unmount()
})

test('the pane shows the context, git, merge request details, note ages and past actions', async ($, on) => {
  panes(on)
  const rich = {
    ...VIEW,
    cwd: '/repo',
    output_total: 2_900_000,
    mrs: [{ ...VIEW.mrs[1], pipeline: 'failed', merge_status: 'need_rebase', comments: 2 }],
    notes: [{ ...VIEW.notes[0], at: '2026-11-25T12:00:00' }],
    past: [{ text: 'Merger ops!2', at: '2026-11-25T14:30:00' }],
    todos: [...VIEW.todos, { text: 'Tester la page', next: false }, { text: 'Valider le plan', next: false }],
  }
  const asked: string[] = []
  on('prompt.submit', async (_, e) => {
    asked.push(e.text)
    return {} as never
  })
  let compacted = 0
  on('session.compact', async () => {
    compacted += 1
    return {}
  })
  on('process.run', async (_, e) => {
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '' } })
    if (e.argv[0] === 'git' && e.argv[1] === 'status') return out('## develop...origin/develop [ahead 2, behind 1]\n M src/a.py\n?? b.md\n')
    if (e.argv[0] === 'git' && e.argv[1] === 'log' && e.argv[3] === 'HEAD..@{u}') return out('fff0001\tfeat: remote\n')
    if (e.argv[0] === 'git' && e.argv[1] === 'log') return out('abc1234\tfeat: x\ndef5678\tfix: y\n')
    return out(JSON.stringify(rich))
  })
  await $.command.run({ command: 'rabbit', args: '' })
  const ui = await $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit', props: PANE_PROPS as never,
  })
  expect(await ui.find({ type: 'Text', text: 'Opus 5-5' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '2.9M' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '3.20$' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '13d' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '/repo ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'CTX 42% ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '84k / 200k tokens' })).toBeDefined()
  expect((await ui.find({ key: 'compact' }))?.props.label).toBe('⇊')
  expect(await ui.find({ type: 'Text', text: /5h/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /✎ 2 modified · ⇡ 2 unpushed/ })).toBeDefined()
  await ui.press({ key: 'compact' })
  expect(compacted).toBe(1)

  await ui.press({ key: 'fold-todo-past' })
  expect(await ui.find({ type: 'Text', text: /✓ Merger ops!2/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '30m' })).toBeDefined()

  await ui.press({ key: 'tab-mr' })
  expect(await ui.find({ type: 'Text', text: /✖ pipeline/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /need rebase/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 comments/ })).toBeDefined()
  await ui.press({ key: `rebase-${VIEW.mrs[1]?.url}` })
  await ui.press({ key: `pipeline-${VIEW.mrs[1]?.url}` })
  expect(asked).toHaveLength(2)
  expect(asked[0]).toMatch(/^\[WR-manual\] Rebase la MR ops!3 \(https:/)
  expect(asked[1]).toMatch(/pipeline de la MR ops!3 .* est en échec/)

  await ui.press({ key: 'tab-notes' })
  expect(await ui.find({ type: 'Text', text: '3h' })).toBeDefined()

  await ui.press({ key: 'tab-git' })
  expect(await ui.find({ type: 'Text', text: 'feat: x' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'src/a.py' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'feat: remote' })).toBeDefined()
  expect((await ui.find({ key: 'fold-git-pull' }))?.props.label).toBe(' ▾ ⇣ TO PULL 1 ')
  await ui.press({ key: 'git-pull' })
  await ui.press({ key: 'git-commit' })
  await ui.press({ key: 'git-push' })
  expect(asked[2]).toMatch(/a 1 commit de retard sur origin\/develop/)
  expect(asked.slice(3)).toEqual([
    `${MANUAL} Committe les 2 changements en cours de la branche develop, découpés en commits cohérents, aux conventions du repo.`,
    `${MANUAL} Pousse les 2 commits non poussés de la branche develop : je donne mon accord pour ce push.`,
  ])
  await ui.press({ key: 'tab-todo' })
  expect(await ui.find({ key: 'done-send' })).toBeUndefined()
  await ui.press({ key: 'done-Valider le plan' })
  await ui.press({ key: 'done-Relire ops!3' })
  await ui.press({ key: 'done-Tester la page' })
  await ui.press({ key: 'done-Tester la page' })
  expect(asked).toHaveLength(5)
  expect((await ui.find({ key: 'done-Relire ops!3' }))?.props.label).toBe(' ✔ ')
  expect((await ui.find({ type: 'Box', key: 'Relire ops!3' }))?.props.backgroundColor).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /○ Valider le plan/ }))?.props.bold).toBe(true)
  expect((await ui.find({ key: 'done-Tester la page' }))?.props.label).toBe(' ☐ ')
  expect((await ui.find({ key: 'done-send' }))?.props.label).toBe(' ⏎ Send 2 done ')
  await ui.press({ key: 'done-send' })
  expect(asked[5]).toBe(`${MANUAL} Fait :\n- Relire ops!3\n- Valider le plan`)
  expect(await ui.find({ key: 'done-send' })).toBeUndefined()
  expect((await ui.find({ key: 'done-Relire ops!3' }))?.props.label).toBe(' ☐ ')
  await ui.press({ key: 'done-Tester la page' })
  await ui.press({ key: 'done-send' })
  expect(asked[6]).toBe(`${MANUAL} Fait : Tester la page`)
  expect(asked.every(text => text.startsWith(`${MANUAL} `))).toBe(true)
  await ui.unmount()
})

test('the band headers open the pane on their tab', async ($, on) => {
  const open = panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  await $.command.run({ command: 'rabbit', args: 'place band' })
  await $.command.run({ command: 'rabbit', args: '' })
  await $.command.run({ command: 'rabbit', args: '' })
  const band = await $.ui.mount({ plugin: 'white-rabbit-panel', surface: 'terminal', ...BAND })
  await band.press({ key: 'band-notes-Notes:' })
  expect([...open]).toEqual(['white-rabbit'])
  expect(kept.get('tab')).toBe('notes')
  await band.press({ key: 'band-mr-MR:' })
  expect([...open]).toEqual(['white-rabbit'])
  expect(kept.get('tab')).toBe('mr')
  await band.unmount()
})

test('the head offers to install a newer white-rabbit', async ($, on) => {
  panes(on)
  const calls: string[][] = []
  on('process.run', async (_, e) => {
    calls.push([...e.argv])
    return { value: { exitCode: 0, stdout: JSON.stringify({ ...VIEW, update: 'v0.7.0' }), stderr: '' } }
  })
  await $.command.run({ command: 'rabbit', args: '' })
  const ui = await $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit', props: PANE_PROPS as never,
  })
  expect((await ui.find({ key: 'upgrade' }))?.props.label).toBe('⬆ 0.7.0')
  await ui.press({ key: 'upgrade' })
  expect(calls).toContainEqual(['white-rabbit', 'update'])
  await ui.unmount()
})

test('the help tab and /rabbit help explain, list the shortcuts, commands and update', async ($, on) => {
  panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify({ ...VIEW, version: '0.7.0', update: 'v0.8.0' }), stderr: '' } }))
  await $.command.run({ command: 'rabbit', args: '' })
  const said = ((await $.command.run({ command: 'rabbit', args: 'help' })) as { text: string }).text
  expect(said.split('\n').filter(line => /^[A-Z]+$/.test(line))).toEqual(['ABOUT', 'UPDATE', 'SHORTCUTS', 'COMMANDS'])
  expect(said).toMatch(/\nUPDATE\n  installed +0\.7\.0, 0\.8\.0 available\n\n/)
  expect(said).toMatch(/\nCOMMANDS\n[\s\S]*white-rabbit update +install the latest release/)
  expect(said).not.toMatch(/click MR|once a day/)
  expect(said).toMatch(/\nSHORTCUTS\n[\s\S]*alt\+1 +To-do tab/)
  expect(said).not.toMatch(/ctrl\+x|click a tab/)
  expect(said).toMatch(/\nCOMMANDS\n[\s\S]*\/rabbit display \[statusline\|band\|off\]/)

  const ui = await $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit', props: PANE_PROPS as never,
  })
  expect(await ui.find({ key: 'tab-help' })).toBeUndefined()
  await ui.press({ key: 'tab-mr' })
  await ui.press({ key: 'settings' })
  expect(await ui.find({ type: 'Text', text: ' SHORTCUTS ' })).toBeDefined()
  expect(await ui.find({ key: 'tab-mr' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: ' alt+5 ' })).toBeDefined()
  expect((await ui.find({ key: 'help-upgrade' }))?.props.label).toBe('⬆ install v0.8.0')
  expect(await ui.find({ type: 'Text', text: '0.7.0, 0.8.0 available' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' installed ' })).toBeDefined()
  await ui.press({ key: 'settings' })
  expect(await ui.find({ type: 'Text', text: ' SHORTCUTS ' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /⇗ MR/ })).toBeDefined()
  await ui.unmount()
})

test('each tab has a command that opens it, and hides the pane when it is already shown', async ($, on) => {
  const open = panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  await $.command.run({ command: 'rabbit-mr', args: '' })
  expect([...open]).toEqual(['white-rabbit'])
  expect(kept.get('tab')).toBe('mr')
  await $.command.run({ command: 'rabbit-git', args: '' })
  expect([...open]).toEqual(['white-rabbit'])
  expect(kept.get('tab')).toBe('git')
  await $.command.run({ command: 'rabbit-git', args: '' })
  expect([...open]).toEqual([])
})

test('the toggle and tab commands say nothing and their prompt row is hidden', async ($, on) => {
  panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  on('ui.render', async ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine" />
  })
  expect(await $.command.run({ command: 'rabbit-mr', args: '' })).toEqual({})
  expect(await $.command.run({ command: 'rabbit', args: '' })).toEqual({})
  const row = (text: string, isExpanded = false) => $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'UserMessage',
    props: { text, origin: { kind: 'prompt' }, isExpanded } as never,
  })
  const hidden = await row('/rabbit-todo')
  expect(await hidden.find({ key: 'silent-command' })).toBeDefined()
  await hidden.unmount()
  for (const shown of [await row('/rabbit help'), await row('/rabbit-todo', true), await row('hello')]) {
    expect(await shown.find({ key: 'engine' })).toBeDefined()
    await shown.unmount()
  }
})

test('a session opens the pane at start unless it was hidden last time', async ($, on) => {
  const open = panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  on('command.register', async () => ({ value: undefined }))
  on('clock.every', async () => ({ value: undefined }))
  on('session.start', async (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ source: 'startup', cwd: '/tmp' } as never)
  expect([...open]).toEqual(['white-rabbit'])

  await $.command.run({ command: 'rabbit', args: '' })
  expect(kept.get('open')).toBe(false)
  await $.session.start({ source: 'startup', cwd: '/tmp' } as never)
  expect([...open]).toEqual([])

  await $.command.run({ command: 'rabbit-mr', args: '' })
  expect(kept.get('open')).toBe(true)
})

test('a merge is told to the session at the next message, or wakes it with /rabbit wake', async ($, on) => {
  panes(on)
  on('ui.toast', async () => ({ value: undefined }))
  on('turn.complete', async (_, e) => ({ text: e.answer }))
  let current = { ...VIEW, mrs: [{ ...VIEW.mrs[0], fresh: false }, VIEW.mrs[1]] }
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(current), stderr: '' } }))
  const submitted: { text: string; context?: readonly string[] }[] = []
  on('prompt.submit', async (_, e) => {
    submitted.push({ text: e.text, context: e.context })
    return { text: e.text }
  })
  const ops3 = 'ops!3 (https://gitlab.com/g/ops/-/merge_requests/3)'
  await $.command.run({ command: 'rabbit', args: '' })
  await $.prompt.submit({ text: 'rien de neuf' })
  expect(submitted.pop()?.context ?? []).toEqual([])

  current = { ...current, mrs: [current.mrs[0], { ...VIEW.mrs[1], state: 'merged', fresh: true }] }
  await $.command.run({ command: 'rabbit', args: '' })
  await $.command.run({ command: 'rabbit', args: '' })
  expect(submitted).toEqual([])
  await $.prompt.submit({ text: 'et alors ?' })
  expect(submitted.pop()?.context).toEqual([`${AUTO} la MR ${ops3} a été mergée depuis ta dernière réponse.`])
  await $.prompt.submit({ text: 'encore ?' })
  expect(submitted.pop()?.context ?? []).toEqual([])

  const turn = () => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer', category: null, explanation: null } as never)
  const mr = (iid: number, state: string) => ({ label: `dm-api!${iid}`, url: `u${iid}`, state, title: null, fresh: state === 'merged' })
  const follow = 'Fais ce que ce merge appelle dans cette session (nettoyage, suite du travail).'
  expect((await $.command.run({ command: 'rabbit', args: 'wake' })).text).toMatch(/woken by each merge/)
  expect(kept.get('wake')).toBeUndefined()
  current = { ...current, mrs: [...current.mrs, mr(4, 'merged'), mr(5, 'opened')] }
  await $.command.run({ command: 'rabbit', args: '' })
  expect(submitted).toEqual([])
  await turn()
  expect(submitted.map(s => s.text)).toEqual([`${AUTO} la MR dm-api!4 (u4) a été mergée depuis ta dernière réponse. ${follow}`])
  expect(submitted.pop()?.context ?? []).toEqual([])

  expect((await $.command.run({ command: 'rabbit', args: 'wake all' })).text).toMatch(/once all its merge requests/)
  current = { ...current, mrs: [...current.mrs, mr(6, 'merged')] }
  await turn()
  expect(submitted).toEqual([])
  current = { ...current, mrs: current.mrs.map(m => m.url === 'u5' ? mr(5, 'closed') : m) }
  await turn()
  expect(submitted.map(s => s.text)).toEqual([
    `${AUTO} la MR dm-api!6 (u6) a été mergée depuis ta dernière réponse. `
      + `Toutes les MR de la session sont maintenant mergées ou closed. ${follow}`,
  ])
  expect((await $.command.run({ command: 'rabbit', args: 'wake off' })).text).toMatch(/at your next message/)
})

test('the MR tab cycles how this session is woken on merge, highlighted when on', async ($, on) => {
  panes(on)
  const toasts: string[] = []
  on('ui.toast', async (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify({ ...VIEW, mrs: [] }), stderr: '' } }))
  await $.command.run({ command: 'rabbit-mr', args: '' })
  const mount = () => $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit',
    props: PANE_PROPS as never,
  })
  const pane = await mount()
  expect(await pane.find({ text: /No merge request/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'off' })).toBeDefined()
  await pane.press({ key: 'wake' })
  await pane.unmount()
  expect(toasts.pop()).toMatch(/woken by each merge/)
  expect(kept.get('wake')).toBeUndefined()
  const each = await mount()
  expect(await each.find({ type: 'Text', text: ' EACH MERGE ' })).toBeDefined()
  await each.press({ key: 'wake' })
  await each.unmount()
  expect(toasts.pop()).toMatch(/once all its merge requests/)
  const all = await mount()
  expect(await all.find({ type: 'Text', text: ' ALL MERGED ' })).toBeDefined()
  await all.press({ key: 'wake' })
  await all.unmount()
  expect(toasts.pop()).toMatch(/told at your next message/)
})

test('/rabbit wake default sets what a new session starts with, apart from this session', async ($, on) => {
  panes(on)
  on('process.run', async () => ({ value: { exitCode: 0, stdout: JSON.stringify(VIEW), stderr: '' } }))
  on('command.register', async () => ({ value: undefined }))
  on('clock.every', async () => ({ value: undefined }))
  on('session.start', async (_, e) => ({ cwd: e.cwd }))
  expect((await $.command.run({ command: 'rabbit', args: 'wake default all' })).text).toMatch(/sessions started from now on/)
  expect(kept.get('wake')).toBe('all')
  expect((await $.command.run({ command: 'rabbit', args: 'wake' })).text).toMatch(/woken by each merge/)
  await $.session.start({ source: 'startup', cwd: '/tmp' } as never)
  expect((await $.command.run({ command: 'rabbit', args: 'wake' })).text).toMatch(/told at your next message/)
  expect((await $.command.run({ command: 'rabbit', args: 'wake default' })).text).toMatch(/started from now on are told/)
  expect(kept.get('wake')).toBe('off')
  expect((await $.command.run({ command: 'rabbit', args: 'wake maybe' })).text).toMatch(/Unknown wake/)
})

test('the settings tab sets every white-rabbit setting, the current choice highlighted', async ($, on) => {
  panes(on)
  on('ui.toast', async () => ({ value: undefined }))
  const calls: string[][] = []
  on('process.run', async (_, e) => {
    calls.push([...e.argv])
    return { value: { exitCode: 0, stdout: e.argv[1] === 'view' ? JSON.stringify({ ...VIEW, notes_link: 'obsidian' }) : '', stderr: '' } }
  })
  await $.command.run({ command: 'rabbit-help', args: '' })
  const mount = () => $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit',
    props: PANE_PROPS as never,
  })
  const pane = await mount()
  expect(await pane.find({ key: 'settings' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /SETTINGS/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: ' obsidian ' })).toBeDefined()
  expect(await pane.find({ key: 'set-notes-link-file' })).toBeDefined()
  await pane.press({ key: 'set-color-matrix' })
  await pane.press({ key: 'set-wake-default-all' })
  await pane.press({ key: 'set-display-off' })
  await pane.press({ key: 'set-notes-link-none' })
  await pane.unmount()
  expect(kept.get('palette')).toBe('matrix')
  expect(kept.get('wake')).toBe('all')
  expect(calls).toContainEqual(['white-rabbit', 'config', 'set', 'display.summary', 'off'])
  expect(calls).toContainEqual(['white-rabbit', 'config', 'set', 'notes.link', 'none'])
  const after = await mount()
  expect(await after.find({ type: 'Text', text: ' matrix ' })).toBeDefined()
  expect(await after.find({ key: 'set-color-default' })).toBeDefined()
  await after.unmount()
})

test('the pilot row above the tabs asks what comes next, goes on, and sets an awaiting session to done in neb', async ($, on) => {
  panes(on)
  on('ui.toast', async () => ({ value: undefined }))
  on('command.register', async () => ({ value: undefined }))
  on('clock.every', async () => ({ value: undefined }))
  on('session.start', async (_, e) => ({ cwd: e.cwd }))
  const calls: string[][] = []
  on('process.run', async (_, e) => {
    calls.push([...e.argv])
    return { value: { exitCode: 0, stdout: e.argv[1] === 'view' ? JSON.stringify(VIEW) : '', stderr: '' } }
  })
  const asked: string[] = []
  on('prompt.submit', async (_, e) => {
    asked.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ source: 'startup', cwd: '/tmp' } as never)
  const mount = () => $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit', props: PANE_PROPS as never,
  })
  const ui = await mount()
  await ui.press({ key: 'next' })
  await ui.press({ key: 'go' })
  expect(asked).toEqual([
    `${MANUAL} Quelle est la suite ? Propose la prochaine étape du travail en cours, sans agir.`,
    `${MANUAL} Passe à l'étape suivante du travail en cours.`,
  ])
  expect(calls.some(argv => argv[1] === 'dismiss')).toBe(false)

  await ui.press({ key: 'done' })
  expect(calls).toContainEqual(['matrix', 'dismiss', 'sid'])
  await ui.unmount()
  const after = await mount()
  expect(await after.find({ key: 'done' })).toBeUndefined()
  await after.unmount()

  await $.prompt.submit({ text: 'reprenons' })
  const again = await mount()
  expect(await again.find({ key: 'done' })).toBeDefined()
  expect((await again.find({ key: 'pilot-wake' }))?.props.label).toBe('○ Wake off')
  expect((await again.find({ key: 'pilot-wake-tip-card' }))?.text)
    .toBe('off: told at next message · click → each')
  expect((await again.find({ key: 'pilot-gap' }))?.props.height).toBe(1)
  await again.press({ key: 'pilot-wake' })
  expect((await again.find({ key: 'pilot-wake' }))?.props.label).toBe('◉ Wake each')
  expect((await again.find({ key: 'pilot-wake-tip-card' }))?.text)
    .toBe('each: woken by each merge · click → all')
  await again.press({ key: 'pilot-wake' })
  expect((await again.find({ key: 'pilot-wake' }))?.props.label).toBe('◉ Wake all')
  await again.press({ key: 'pilot-wake' })
  expect((await again.find({ key: 'pilot-wake' }))?.props.label).toBe('○ Wake off')
  expect(kept.get('wake')).toBeUndefined()
  await again.unmount()
})

test('the done button only shows when matrix is installed and the to-do waits on the person', async ($, on) => {
  panes(on)
  on('command.register', async () => ({ value: undefined }))
  on('clock.every', async () => ({ value: undefined }))
  on('session.start', async (_, e) => ({ cwd: e.cwd }))
  let todos = VIEW.todos
  let matrix = 1
  on('process.run', async (_, e) => ({
    value: { exitCode: e.argv[0] === 'which' ? matrix : 0, stdout: e.argv[1] === 'view' ? JSON.stringify({ ...VIEW, todos }) : '', stderr: '' },
  }))
  const mount = () => $.ui.mount({
    plugin: 'white-rabbit-panel', surface: 'terminal', component: 'Pane', requestId: 'white-rabbit', props: PANE_PROPS as never,
  })
  await $.session.start({ source: 'startup', cwd: '/tmp' } as never)
  const without = await mount()
  expect(await without.find({ key: 'next' })).toBeDefined()
  expect(await without.find({ key: 'done' })).toBeUndefined()
  await without.unmount()

  matrix = 0
  todos = [{ text: 'Plus tard', next: false }]
  await $.session.start({ source: 'startup', cwd: '/tmp' } as never)
  const idle = await mount()
  expect(await idle.find({ key: 'done' })).toBeUndefined()
  await idle.unmount()
})
