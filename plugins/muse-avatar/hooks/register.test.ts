import { describe, expect, test } from 'claude-code/testing'

import {
  discSvg,
  groupOf,
  lastFields,
  markSvg,
  metersSvg,
  parseConnectors,
  parseRoutine,
  projectFolderOf,
  segmentSvg,
  shortCount,
  vibeOf,
  whenOf,
} from './register'
import type { Frames } from './register'

const EOL = String.fromCharCode(13, 10)

// Four frames at 2 a second in two segments: a 2 s clip.
const FOUR: Frames = { fps: 2, px: 8, count: 4, loop: true, segments: [['A0', 'A1'], ['B2', 'B3']] }
const keyTimes = (svg: string): string[] => [...svg.matchAll(/keyTimes="([^"]*)"/g)].map(m => m[1] ?? '')

describe('portrait', () => {
  test('each frame shows in its own slice of the clip, over the segments', () => {
    const first = segmentSvg(FOUR, 0, 112)
    const second = segmentSvg(FOUR, 1, 112)
    // The first segment's last frame stays one frame longer than its slice.
    expect(keyTimes(first)).toEqual(['0;0.25', '0;0.25;0.75'])
    // The loop's last frame also stays into the next round's first frame.
    expect(keyTimes(second)).toEqual(['0;0.5;0.75', '0;0.25;0.75'])
    expect(second.includes('values="visible;hidden;visible"')).toBe(true)
    expect(first.includes('dur="2.000s"')).toBe(true)
    expect(first.includes('repeatCount="indefinite"')).toBe(true)
    expect(second.includes('base64,B3')).toBe(true)
  })

  test('level up plays once and keeps its last frame', () => {
    const once = segmentSvg({ ...FOUR, loop: false }, 1, 112)
    expect(once.includes('repeatCount="1" fill="freeze"')).toBe(true)
    // Played once, it does not run into a next round.
    expect(keyTimes(once)).toEqual(['0;0.5;0.75', '0;0.75'])
  })

  test('the disc shows the common pose under the frames', () => {
    expect(discSvg(112, 'IDLE0').includes('base64,IDLE0')).toBe(true)
    expect(discSvg(112).includes('<image')).toBe(false)
  })

  test('without frames the mark shows the name\'s first letter', () => {
    expect(markSvg('ミオ', false, 112).includes('>ミ</text>')).toBe(true)
  })

  // A session with two avatars, `a` and `b`, each with FOUR for every clip.
  const withAvatars = async ($: any, on: any, stored: string | undefined) => {
    const kept: unknown[] = []
    on('command.register', () => ({ value: { command: 'avatar' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.toast', () => ({ value: undefined }))
    on('fs.exists', () => ({ value: true }))
    on('fs.list', () => ({ value: [{ name: 'b', kind: 'dir' }, { name: 'a', kind: 'dir' }, { name: 'x.md', kind: 'file' }] }))
    on('fs.read', () => ({ value: JSON.stringify(FOUR) }))
    on('store.get', () => ({ value: stored }))
    on('store.set', (_: unknown, e: unknown) => {
      kept.push(e)
      return { value: undefined }
    })
    on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    return kept
  }
  const PANE = {
    plugin: 'muse-avatar',
    surface: 'desktop',
    component: 'Pane',
    requestId: 'muse-avatar',
    props: { title: 'Po', isFocused: false, bodyColumns: 40, placement: 'dock' },
  } as never

  test('the pane stacks the disc, the segments and the ring', async ($, on) => {
    await withAvatars($, on, undefined)
    const m = await $.ui.mount(PANE)
    // disc, two segments, ring, meters
    expect((await m.findAll({ type: 'Svg' })).length).toBe(5)
  })

  test('the switch button steps to the next avatar and keeps it', async ($, on) => {
    const kept = await withAvatars($, on, 'a')
    const m = await $.ui.mount(PANE)
    await m.press({ key: 'switch' })
    expect(JSON.stringify(kept).includes('"b"')).toBe(true)
  })
})

describe('sessions', () => {
  test('takes the last title and folder, skipping a line cut at the edge', () => {
    const text = [
      'pe":"user","cwd":"D:\\\\cut',
      JSON.stringify({ type: 'user', cwd: 'C:\\作業フォルダ' }),
      JSON.stringify({ type: 'custom-title', customTitle: '古いタイトル' }),
      JSON.stringify({ type: 'custom-title', customTitle: 'バグの "原因" 調べ' }),
      JSON.stringify({ type: 'assistant', message: 'x' }),
      '{"type":"custom-title","customTitle":"途中で切',
    ].join('\n')
    expect(lastFields(text)).toEqual({ title: 'バグの "原因" 調べ', cwd: 'C:\\作業フォルダ' })
    expect(lastFields('{"type":"user"}')).toEqual({ title: '', cwd: '' })
  })

  test('names the project by its folder, or the session folder without the drive', () => {
    expect(groupOf('C:\\作業フォルダ', 'C--------')).toBe('作業フォルダ')
    expect(groupOf('', 'F--proj')).toBe('proj')
  })

  test('finds the folder Claude Code keeps a project in', () => {
    expect(projectFolderOf('C:\\作業フォルダ')).toBe('C--------')
  })

  test('writes the last use as month/day hour:minute', () => {
    expect(whenOf(new Date(2026, 11, 2, 9, 5).getTime())).toBe('12/2 09:05')
  })
})

describe('tabs', () => {
  test('reads the connector listing', () => {
    const rows = parseConnectors(
      [
        'Checking MCP server health',
        'claude.ai Gmail: https://gmailmcp.googleapis.com/mcp/v1 - OK Connected',
        'claude.ai Ligo: https://ligosocial.com/mcp - ! Needs authentication',
        'plugin:telegram:telegram: bun run start - X Failed to connect',
      ].join(EOL),
    )
    expect(rows).toEqual([
      { name: 'Gmail', status: 'ok' },
      { name: 'Ligo', status: 'auth' },
      { name: 'plugin:telegram:telegram', status: 'down' },
    ])
  })

  test('reads a routine and a vibe', () => {
    const skill = ['---', 'name: daily-job-search', 'description: Search Gmail for alerts', '---', 'Body'].join(EOL)
    expect(parseRoutine('folder', skill)).toEqual({ name: 'daily-job-search', description: 'Search Gmail for alerts' })
    expect(vibeOf(['# Output style', '', 'Write short sentences.', '- one'].join(EOL))).toBe('Write short sentences.')
    expect(vibeOf(['# 方針', '- 箇条書き', '', '返事は日本語で短く。'].join(EOL))).toBe('返事は日本語で短く。')
  })

  test('draws a bar for each meter', () => {
    const svg = metersSvg({ context: 42, fiveHour: 90 })
    expect(svg.includes('42%')).toBe(true)
    expect(svg.includes('#ef5350')).toBe(true)
  })
})

describe('pane', () => {
  test('desktop pane draws the avatar, the tabs and the meters', async ($, on) => {
    on('fs.exists', () => ({ value: true }) as never)
    on('fs.read', () => ({ value: 'AAAA' }) as never)
    const m = await $.ui.mount({
      plugin: 'muse-avatar',
      surface: 'desktop',
      component: 'Pane',
      requestId: 'muse-avatar',
      props: { title: 'Po', isFocused: false, bodyColumns: 40, placement: 'dock' } as never,
    })
    expect((await m.findAll({ type: 'Svg' })).length).toBe(2)
    // The sessions tab is off by default: three tabs and the size button.
    expect((await m.findAll({ type: 'Button' })).length).toBe(4)
  })

  test('the size button switches to the large view and back', async ($, on) => {
    on('fs.exists', () => ({ value: false }) as never)
    on('store.set', () => ({ value: undefined }) as never)
    const m = await $.ui.mount({
      plugin: 'muse-avatar',
      surface: 'desktop',
      component: 'Pane',
      requestId: 'muse-avatar',
      props: { title: 'Po', isFocused: false, bodyColumns: 40, placement: 'dock' } as never,
    })
    await m.press({ key: 'size' })
    const large = await m.findAll({ type: 'Svg' })
    expect(large.length).toBe(2)
    expect(String(large[0]?.props?.source ?? '').includes('width="480"')).toBe(true)
    expect((await m.findAll({ type: 'Button' })).length).toBe(1)
    await m.press({ key: 'size' })
    expect((await m.findAll({ type: 'Button' })).length).toBe(4)
  })

  test('the settings turn the sessions tab on', { options: { showSessions: true } }, async ($, on) => {
    on('fs.exists', () => ({ value: true }) as never)
    on('fs.read', () => ({ value: 'AAAA' }) as never)
    const m = await $.ui.mount({
      plugin: 'muse-avatar',
      surface: 'desktop',
      component: 'Pane',
      requestId: 'muse-avatar',
      props: { title: 'Po', isFocused: false, bodyColumns: 40, placement: 'dock' } as never,
    })
    expect((await m.findAll({ type: 'Button' })).length).toBe(5)
  })

  test('desktop band draws the mini avatar and its buttons', async ($, on) => {
    on('fs.exists', () => ({ value: true }) as never)
    on('fs.read', () => ({ value: 'AAAA' }) as never)
    const m = await $.ui.mount({
      plugin: 'muse-avatar',
      surface: 'desktop',
      component: 'AbovePrompt',
      props: { hasSurvey: false } as never,
    })
    expect((await m.findAll({ type: 'Svg' })).length).toBe(1)
    expect((await m.findAll({ type: 'Button', key: 'open-po' })).length).toBe(1)
    expect((await m.findAll({ type: 'Button', key: 'local' })).length).toBe(1)
  })
})

describe('start', () => {
  const PANE = {
    plugin: 'muse-avatar',
    surface: 'desktop',
    component: 'Pane',
    requestId: 'muse-avatar',
    props: { title: 'Po', isFocused: false, bodyColumns: 40, placement: 'dock' },
  } as never

  const start = async ($: any, on: any) => {
    on('command.register', () => ({ value: { command: 'avatar' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.toast', () => ({ value: undefined }))
    on('fs.exists', () => ({ value: false }))
    on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  }

  test('a session starts in the large view by default', async ($, on) => {
    await start($, on)
    const m = await $.ui.mount(PANE)
    expect((await m.findAll({ type: 'Button' })).length).toBe(1)
  })

  test('the settings can start it in the normal view', { options: { startLarge: false } }, async ($, on) => {
    await start($, on)
    const m = await $.ui.mount(PANE)
    expect((await m.findAll({ type: 'Button' })).length).toBe(4)
  })
})

describe('tokens', () => {
  test('writes a count short', () => {
    expect(shortCount(950)).toBe('950')
    expect(shortCount(45210)).toBe('45.2K')
    expect(shortCount(3_140_000)).toBe('3.1M')
  })
})

describe('band', () => {
  const BAND = { plugin: 'muse-avatar', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false } } as never

  test('the mini avatar hides while the engine says the pane is drawn', async ($, on) => {
    on('fs.exists', () => ({ value: false }) as never)
    on('ui.panes', () => ({ value: [{ id: 'muse-avatar', title: 'Po', isShown: true, isFocused: false, isPlaced: true }] }) as never)
    const m = await $.ui.mount(BAND)
    expect((await m.findAll({ type: 'Button', key: 'open-po' })).length).toBe(0)
    expect((await m.findAll({ type: 'Button', key: 'local' })).length).toBe(1)
  })

  test('the mini avatar shows while no pane is drawn', async ($, on) => {
    on('fs.exists', () => ({ value: false }) as never)
    on('ui.panes', () => ({ value: [] }) as never)
    const m = await $.ui.mount(BAND)
    expect((await m.findAll({ type: 'Button', key: 'open-po' })).length).toBe(1)
  })
})

describe('opening', () => {
  const opening = async ($: any, on: any, reason: string) => {
    const toasts: string[] = []
    on('command.register', () => ({ value: { command: 'avatar' } }))
    on('ui.open', () => ({ value: { isPlaced: false, reason } }))
    on('ui.toast', (_: unknown, e: { text?: string }) => {
      toasts.push(String(e.text ?? ''))
      return { value: undefined }
    })
    on('fs.exists', () => ({ value: false }))
    on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    // /avatar waits for the open, where the session's start leaves it running.
    await $.command.run({ command: 'avatar', args: '' })
    return toasts
  }

  test('no toast while the window has not attached yet', async ($, on) => {
    const toasts = await opening($, on, 'no-surface: no surface is attached ($.session.surfaces() is empty)')
    expect(toasts.some(t => t.includes('パネル'))).toBe(false)
  })

  test('a toast when the pane cannot show for another reason', async ($, on) => {
    const toasts = await opening($, on, 'under 144 columns (100 now)')
    expect(toasts.some(t => t.includes('パネルを表示できません'))).toBe(true)
  })
})
