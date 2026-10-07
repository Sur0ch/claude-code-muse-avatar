import { describe, expect, test } from 'claude-code/testing'

import { metersSvg, parseConnectors, parseRoutine, parseSessions, portraitSvg, vibeOf } from './register'

const TAB = String.fromCharCode(9)
const EOL = String.fromCharCode(13, 10)

describe('portrait', () => {
  test('loops a clip and plays level up once', () => {
    const idle = portraitSvg('AAAA', 'idle', false)
    const up = portraitSvg('AAAA', 'levelup', false)
    expect(idle.includes('base64,AAAA')).toBe(true)
    expect(idle.includes('repeatCount="indefinite"')).toBe(true)
    expect(up.includes('repeatCount="1"')).toBe(true)
    expect(portraitSvg('', 'idle', false).includes('<image')).toBe(false)
  })
})

describe('sessions', () => {
  test('keeps the order, the time, and one row a title', () => {
    const rows = parseSessions(
      ['F--proj' + TAB + 'One' + TAB + 'Oct 6, 9:04 PM', 'F--proj' + TAB + 'One' + TAB + 'Oct 5, 1:00 PM', 'F--other' + TAB + 'Two'].join(EOL),
    )
    expect(rows).toEqual([
      { group: 'proj', title: 'One', when: 'Oct 6, 9:04 PM' },
      { group: 'other', title: 'Two', when: '' },
    ])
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
    expect((await m.findAll({ type: 'Button' })).length).toBe(4)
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
