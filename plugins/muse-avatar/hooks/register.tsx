import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Character, Clip, Connector, Routine, SessionRow, Tab, Tokens, Usage } from '../types'

const PANE = 'muse-avatar'
const MAX_SESSIONS = 18
// The tab body's height in lines, the same on every tab: one two-line row a session.
// It keeps the meters at one place and the pane short enough not to scroll.
const BODY_ROWS = MAX_SESSIONS * 2
const activity = atom({ plugin: 'muse-avatar', key: 'activity' } as const, null)
// The clip on show. It changes a few times a turn; the frames themselves play
// inside the Svg, so no site is redrawn at the frame rate and Buttons keep still.
const mood = atom({ plugin: 'muse-avatar', key: 'mood' } as const, 'idle')
// The clip that just left, drawn under the new one while that fades in.
const fromMood = atom({ plugin: 'muse-avatar', key: 'fromMood' } as const, null)
// The least time a clip stays, and how long the one that left stays under.
const HOLD_MS = 2500
const FADE_MS = 400
const FADE_KEEP_MS = 2500
const isPaneUp = atom({ plugin: 'muse-avatar', key: 'isPaneUp' } as const, false)
// The large view: the avatar as wide as the pane, the tabs put away. A session
// starts in the view the settings name; the button switches it for the session.
const isLarge = atom({ plugin: 'muse-avatar', key: 'isLarge' } as const, false)
// The avatar on show: a folder's name under assets/, '' while there is none.
const avatar = atom({ plugin: 'muse-avatar', key: 'avatar' } as const, '')
// The size the large view's markup states; the pane draws it at its own width.
const LARGE_PX = 480
const tab = atom({ plugin: 'muse-avatar', key: 'tab' } as const, 'activity')
const sessions = atom({ plugin: 'muse-avatar', key: 'sessions' } as const, [])
const connectors = atom({ plugin: 'muse-avatar', key: 'connectors' } as const, null)
const routines = atom({ plugin: 'muse-avatar', key: 'routines' } as const, [])
const character = atom({ plugin: 'muse-avatar', key: 'character' } as const, { vibe: '', files: [] })
const usage = atom({ plugin: 'muse-avatar', key: 'usage' } as const, {})
// The tokens this session's turns spent, summed as each turn ends: input
// (cache reads and writes included) and output. `startedAt` names the session
// they count for, so a reload keeps the sum and a new session starts over.
const tokens = atom({ plugin: 'muse-avatar', key: 'tokens' } as const, { startedAt: 0, input: 0, output: 0 })

// The avatar's name and whether the sessions tab shows: the settings' values
// (userConfig), set in `register`. A change there reloads the module.
let NAME = 'Po'
let SHOW_SESSIONS = false
let START_LARGE = true

const TABS: { id: Tab; icon: string; title: string }[] = [
  { id: 'activity', icon: '☰', title: 'セッション' },
  { id: 'connectors', icon: '⌁', title: 'コネクタ' },
  { id: 'routines', icon: '◷', title: 'ルーチン' },
  { id: 'character', icon: '◉', title: 'キャラクター' },
]

// How much of a session file's end is read first for its title. The app writes
// the title again every few lines, so the end almost always holds it.
const TAIL_BYTES = 512 * 1024
// One read's limit in the mod API is 4 MiB; further back the reads go in steps.
const STEP_BYTES = 4 * 1024 * 1024
// A file with no title in its last 8 MiB is taken as having none.
const MAX_BACK_BYTES = 8 * 1024 * 1024
// Steps overlap, so a line cut at a step's edge is read whole by the next.
const OVERLAP_BYTES = 64 * 1024
// Ctrl+B to the focused window: the desktop app's shortcut for its left sidebar.
const TOGGLE_SIDEBAR = "(New-Object -ComObject WScript.Shell).SendKeys('^b')"

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// The last title and the last working folder in a piece of a session file
// (JSON Lines). A line cut at the piece's edge does not parse and is skipped.
export const lastFields = (text: string): { title: string; cwd: string } => {
  let title = ''
  let cwd = ''
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0 && (title === '' || cwd === ''); i--) {
    const line = lines[i] ?? ''
    const wantsTitle = title === '' && line.includes('"customTitle"')
    const wantsCwd = cwd === '' && line.includes('"cwd"')
    if (!wantsTitle && !wantsCwd) {
      continue
    }
    try {
      const value = JSON.parse(line) as { customTitle?: unknown; cwd?: unknown }
      if (wantsTitle && typeof value.customTitle === 'string') {
        title = value.customTitle
      }
      if (wantsCwd && typeof value.cwd === 'string') {
        cwd = value.cwd
      }
    } catch {
      // A cut or broken line: look further up.
    }
  }

  return { title, cwd }
}

// The project's name: the last part of its folder, or the session folder's
// name without the drive when the file has no folder in it.
export const groupOf = (cwd: string, folder: string): string =>
  cwd.split(/[\\/]/).filter(part => part !== '').pop() ?? folder.replace(/^[A-Za-z]--/, '')

// Last use as `12/12 14:05`, in local time.
export const whenOf = (ms: number): string => {
  const at = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')

  return `${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}:${two(at.getMinutes())}`
}

// `claude mcp list` as rows: `<name>: <target> - <mark> <state>` a server.
export const parseConnectors = (stdout: string): Connector[] => {
  const rows: Connector[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const at = line.indexOf(': ')
    const dash = line.lastIndexOf(' - ')
    if (at < 1 || dash < at) {
      continue
    }
    const state = line.slice(dash + 3)
    const status = /Failed|error/i.test(state) ? 'down' : /Connected/i.test(state) ? 'ok' : 'auth'
    rows.push({ name: line.slice(0, at).replace(/^claude\.ai /, ''), status })
  }

  return rows
}

// The `name` and `description` of a routine's SKILL.md front matter.
export const parseRoutine = (folder: string, text: string): Routine => {
  const field = (key: string): string => new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(text)?.[1]?.trim() ?? ''

  return { name: field('name') || folder, description: field('description') }
}

// The first line of prose in a CLAUDE.md, in any language: not blank, not a
// heading, list item, quote, table, code fence or comment.
export const vibeOf = (text: string): string =>
  clip(
    text
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => line !== '' && !/^(#|[-*+]\s|\d+[.)]\s|>|\||```|<!--|---)/.test(line)) ?? '',
    150,
  )

// A clip's frames as scripts/build-avatar.py writes them: JPEG frames in
// base64, cut into segments that each fit one Svg (131072 characters at most).
export type Frames = { fps: number; px: number; count: number; loop: boolean; segments: string[][] }

const svgOpen = (px: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 4 112 112" width="${px}" height="${px}">`

// The bottom layer: the white disc the frames sit on.
// With a still, the clips' common pose (idle's first frame), so a moment no
// frame shows (a segment late, a new clip still loading) shows her, not white.
export const discSvg = (px: number, still?: string): string =>
  `${svgOpen(px)}<defs><clipPath id="d"><circle cx="60" cy="60" r="52"/></clipPath></defs><circle cx="60" cy="60" r="52" fill="#ffffff"/>${
    still === undefined ? '' : `<image x="6" y="6" width="108" height="108" clip-path="url(#d)" href="data:image/jpeg;base64,${still}"/>`
  }</svg>`

// The top layer: the ring, green while Claude works.
export const ringSvg = (isBusy: boolean, px: number): string =>
  `${svgOpen(px)}<circle cx="60" cy="60" r="55" fill="none" stroke="${isBusy ? '#7bd88f' : '#3a3a3c'}" stroke-width="2.5"/></svg>`

// No frame files (see scripts/build-avatar.py): the name's first letter.
export const markSvg = (name: string, isBusy: boolean, px: number): string => `${svgOpen(px)}
<circle cx="60" cy="60" r="52" fill="#2c2c2e"/>
<text x="60" y="74" text-anchor="middle" fill="#e5e5ea" font-family="Yu Gothic UI, Segoe UI, sans-serif" font-weight="700" font-size="40">${[...name][0] ?? '?'}</text>
<circle cx="60" cy="60" r="55" fill="none" stroke="${isBusy ? '#7bd88f' : '#3a3a3c'}" stroke-width="2.5"/>
</svg>`

// One segment's frames, cropped to the disc. Each frame is shown for its own
// slice of the clip's time (SMIL, which plays in the Svg drawn as an image), so
// the stacked segments together play the clip: level up once, the rest in a
// loop. A segment's last frame stays one frame longer, so a segment that starts
// a moment late shows the frame before it, never a gap.
export const segmentSvg = (frames: Frames, index: number, px: number): string => {
  const total = frames.count
  const start = frames.segments.slice(0, index).reduce((sum, one) => sum + one.length, 0)
  const own = frames.segments[index] ?? []
  const isLastSegment = index === frames.segments.length - 1
  const repeat = frames.loop ? 'repeatCount="indefinite"' : 'repeatCount="1" fill="freeze"'
  const dur = `${(total / frames.fps).toFixed(3)}s`
  const images = own.map((data, j) => {
    const from = (start + j) / total
    const to = (start + j + 1 + (j === own.length - 1 && !isLastSegment ? 1 : 0)) / total
    const keys: number[] = []
    const values: string[] = []
    // A loop's last frame also stays into the next round's first frame, over
    // it: the first segment may start that round a moment late.
    const isWrap = frames.loop && isLastSegment && j === own.length - 1 && from > 1 / total
    if (isWrap) {
      keys.push(0, 1 / total)
      values.push('visible', 'hidden')
    } else if (from > 0) {
      keys.push(0)
      values.push('hidden')
    }
    keys.push(from)
    values.push('visible')
    if (to < 1) {
      keys.push(to)
      values.push('hidden')
    }

    return `<image x="6" y="6" width="108" height="108" visibility="hidden" href="data:image/jpeg;base64,${data}"><animate attributeName="visibility" calcMode="discrete" values="${values.join(';')}" keyTimes="${keys.map(k => +k.toFixed(5)).join(';')}" dur="${dur}" ${repeat}/></image>`
  })

  // It fades in over the clip before it, which stays drawn beneath meanwhile.
  return `${svgOpen(px)}<defs><clipPath id="c"><circle cx="60" cy="60" r="52"/></clipPath></defs><g clip-path="url(#c)" opacity="0"><animate attributeName="opacity" from="0" to="1" dur="${FADE_MS}ms" fill="freeze"/>${images.join('')}</g></svg>`
}

// A token count, short: 950, 45.2K, 3.1M.
export const shortCount = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n))

// The context map: one bar a meter, green to amber to red as it fills.
export const metersSvg = (now: Usage): string => {
  const meters: [string, number | undefined][] = [
    ['コンテキスト', now.context],
    ['5時間枠', now.fiveHour],
    ['週の枠', now.week],
  ]
  const rows = meters
    .map(([label, value], i) => {
      const y = i * 16
      const pct = Math.max(0, Math.min(100, value ?? 0))
      const color = pct >= 85 ? '#ef5350' : pct >= 60 ? '#f5b041' : '#7bd88f'
      const text = value === undefined ? '–' : `${Math.round(value)}%`

      return `<text x="0" y="${y + 9}" fill="#9a9a9e" font-family="Yu Gothic UI, Meiryo, Segoe UI, sans-serif" font-size="10.5">${label}</text>
<rect x="70" y="${y + 2}" width="150" height="6" rx="3" fill="#8a8a8e" fill-opacity="0.25"/>
<rect x="70" y="${y + 2}" width="${(150 * pct) / 100}" height="6" rx="3" fill="${color}"/>
<text x="260" y="${y + 9}" text-anchor="end" fill="#9a9a9e" font-family="Consolas, monospace" font-size="10.5">${text}</text>`
    })
    .join('\n')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 44" width="260" height="44">${rows}</svg>`
}

// Each clip's frames once read, by `<avatar>/<set>/<clip>`; null where none.
const clips: Partial<Record<string, Frames | null>> = {}
// The avatars there are frames for: the folders under assets/, by name. The
// one on show is the `avatar` value; the pane's ⇄ button steps through them.
let avatars: string[] = []
let current = ''
let home: string | null = null
// Each session file's title as last read, kept while its size and time stay.
// The module's variables start over on a reload: the files are read again then.
const scanned = new Map<string, { size: number; mtimeMs: number; title: string; cwd: string }>()

async function framesOf($: any, set: 'small' | 'large', clip: Clip, who = current): Promise<Frames | null> {
  if (who === '') {
    return null
  }
  const key = `${who}/${set}/${clip}`
  if (!(key in clips)) {
    const file = `${$.plugin.root}/assets/${key}.json`
    let found: Frames | null = null
    try {
      if (await $.fs.exists(file)) {
        const value = JSON.parse(await $.fs.read(file)) as Frames
        found = Array.isArray(value.segments) && value.count > 0 ? value : null
      }
    } catch {
      found = null
    }
    clips[key] = found
  }

  return clips[key] ?? null
}

// The avatar: the disc, the clip's segments stacked over it, the ring on top.
// `px` absent: as wide as the pane, up to LARGE_PX. A segment's key names the
// clip, so a new clip mounts afresh and starts from its first frame.
async function portrait($: any, ui: any, set: 'small' | 'large', now: Clip, from: Clip | null, isBusy: boolean, px?: number) {
  const { Box, Svg } = ui
  // Read while drawing, so a switch of avatar redraws every portrait.
  const who = await read($, avatar)
  const frames = await framesOf($, set, now, who)
  const before = from === null || from === now ? null : await framesOf($, set, from, who)
  const size = px ?? LARGE_PX
  if (frames === null) {
    return <Svg key="mark" source={markSvg(NAME, isBusy, size)} alt={`${NAME}, ${now}`} width={px} height={px} />
  }
  const layer = (key: string, source: string) => (
    <Box key={key} position="absolute" top={0} left={0} right={px === undefined ? 0 : undefined}>
      <Svg source={source} alt=" " width={px} height={px} />
    </Box>
  )

  return (
    <Box key="avatar" position="relative" flexDirection="column" width={px === undefined ? '100%' : undefined}>
      <Svg key={`disc:${who}`} source={discSvg(size, (await framesOf($, set, 'idle', who))?.segments[0]?.[0])} alt={`${NAME}, ${now}`} width={px} height={px} />
      {before !== null && from !== null && before.segments.map((_, i) => layer(`${who}:${set}:${from}:${i}`, segmentSvg(before, i, size)))}
      {frames.segments.map((_, i) => layer(`${who}:${set}:${now}:${i}`, segmentSvg(frames, i, size)))}
      {layer('ring', ringSvg(isBusy, size))}
    </Box>
  )
}

// The home folder from the environment and the session's project folder from
// the engine: no command, so no code page to garble a Japanese path.
async function dirs($: any) {
  home ??= ((await $.env.get('USERPROFILE')) as string | undefined) ?? ''
  const cwd = (await $.session.root()) as string

  return { home: home as string, cwd }
}

// The folder Claude Code keeps a project's sessions and memory in: every
// character but a letter or a digit becomes `-` (C:\作業フォルダ → C--------).
export const projectFolderOf = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

// A session file's last title and folder, read from its end: 512 KB first,
// then back in 4 MB steps, 8 MB at most.
async function fieldsOf($: any, path: string, size: number) {
  let title = ''
  let cwd = ''
  let end = size
  let want = TAIL_BYTES
  while (end > 0 && size - end < MAX_BACK_BYTES) {
    const offset = Math.max(0, end - want)
    const found = lastFields(await $.fs.read(path, { offset, length: end - offset }))
    title ||= found.title
    cwd ||= found.cwd
    if ((title !== '' && cwd !== '') || offset === 0) {
      break
    }
    end = offset + OVERLAP_BYTES
    want = STEP_BYTES
  }

  return { title, cwd }
}

// The clip asked for last, the one on show and when it came on. A clip stays
// at least HOLD_MS: a run of quick tool calls asks for making and working by
// turns, and each change would start a clip over. What was asked meanwhile
// shows once the time is up, if it is still what is asked.
let wanted: Clip = 'idle'
let shown: Clip = 'idle'
let shownAt = 0
let isWaiting = false

// Starts over from idle, at once: the session's start and a reload.
async function resetClip($: any) {
  wanted = 'idle'
  shown = 'idle'
  shownAt = Date.now()
  isWaiting = false
  await update($, fromMood, () => null)
  await update($, mood, () => 'idle')
}

async function show($: any, next: Clip) {
  wanted = next
  if (isWaiting || wanted === shown) {
    return
  }
  const wait = shownAt + HOLD_MS - Date.now()
  if (wait > 0) {
    isWaiting = true
    $.clock.after(wait, () => {
      isWaiting = false
      void show($, wanted)
    })
    return
  }
  // The clip that leaves stays drawn under the new one while it fades in.
  const from = shown
  shown = wanted
  shownAt = Date.now()
  await update($, fromMood, () => from)
  await update($, mood, () => shown)
  $.clock.after(FADE_KEEP_MS, () => void update($, fromMood, (f: Clip | null) => (f === from ? null : f)))
  if (shown === 'levelup') {
    void settle($)
  }
}

// How long level up plays: its frames over its frame rate, 8 s without frames.
async function levelUpMs($: any): Promise<number> {
  const frames = await framesOf($, 'small', 'levelup')

  return frames === null ? 8000 : Math.round((frames.count / frames.fps) * 1000)
}

// Level up plays once: when the clip is over the avatar goes back to idle,
// unless another clip was asked for meanwhile.
async function settle($: any) {
  const ms = await levelUpMs($)
  $.clock.after(ms, () => {
    if (wanted === 'levelup') {
      void show($, 'idle')
    }
  })
}

// Opens the pane and records whether a surface shows it: the mini avatar is
// drawn only while the pane is not up.
async function openPane($: any) {
  try {
    const opened = await $.ui.open({ id: PANE, title: NAME })
    await update($, isPaneUp, () => opened.isPlaced)
    // `no-surface`: the app's window has not attached yet, as at a session's
    // start. The pane stays open and shows once it does: nothing to say.
    if (!opened.isPlaced && !String(opened.reason).startsWith('no-surface')) {
      $.ui.toast(`${NAME} のパネルを表示できません: ${opened.reason}`)
    }
  } catch (error) {
    $.ui.toast(`${NAME} のパネルを開けませんでした: ${String(error)}`)
  }
}

// The mini avatar's press: the pane opens and the left sidebar toggles.
async function summon($: any) {
  await openPane($)
  try {
    await $.process.run(['powershell', '-NoProfile', '-Command', TOGGLE_SIDEBAR])
  } catch (error) {
    $.ui.toast(`サイドバーを切り替えられませんでした: ${String(error)}`)
  }
}

// Newest first, a title once per project (a routine writes one session file per
// run). Only the files needed for the list are read, and of those only the ones
// that changed since the last look, and of each only its end.
async function loadSessions($: any) {
  try {
    const root = `${(await dirs($)).home}\\.claude\\projects`
    const files: { path: string; folder: string; size: number; mtimeMs: number }[] = []
    for (const dir of (await $.fs.exists(root)) ? await $.fs.list(root) : []) {
      if (dir.kind !== 'dir') {
        continue
      }
      for (const entry of await $.fs.list(`${root}\\${dir.name}`)) {
        if (entry.kind === 'file' && entry.name.endsWith('.jsonl')) {
          files.push({ path: `${root}\\${dir.name}\\${entry.name}`, folder: dir.name, size: entry.size, mtimeMs: entry.mtimeMs })
        }
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs)

    const rows: SessionRow[] = []
    const seen = new Set<string>()
    for (const file of files) {
      if (rows.length >= MAX_SESSIONS) {
        break
      }
      let known = scanned.get(file.path)
      if (known === undefined || known.size !== file.size || known.mtimeMs !== file.mtimeMs) {
        known = { size: file.size, mtimeMs: file.mtimeMs, ...(await fieldsOf($, file.path, file.size)) }
        scanned.set(file.path, known)
      }
      if (known.title === '') {
        continue
      }
      const group = groupOf(known.cwd, file.folder)
      if (seen.has(`${group}\t${known.title}`)) {
        continue
      }
      seen.add(`${group}\t${known.title}`)
      rows.push({ group, title: known.title, when: whenOf(file.mtimeMs) })
    }
    await update($, sessions, () => rows)
  } catch (error) {
    $.ui.toast(`セッション一覧を読めませんでした: ${String(error)}`)
  }
}

async function loadConnectors($: any) {
  try {
    const ran = await $.process.run(['cmd', '/c', 'claude', 'mcp', 'list'], { timeoutMs: 90000 })
    const rows = parseConnectors(ran.stdout)
    await update($, connectors, () => rows)
  } catch (error) {
    await update($, connectors, () => [])
    $.ui.toast(`コネクタ一覧を読めませんでした: ${String(error)}`)
  }
}

async function loadRoutines($: any) {
  try {
    const root = `${(await dirs($)).home}\\.claude\\scheduled-tasks`
    const rows: Routine[] = []
    for (const entry of (await $.fs.exists(root)) ? await $.fs.list(root) : []) {
      const file = `${root}\\${entry.name}\\SKILL.md`
      if (entry.kind === 'dir' && (await $.fs.exists(file))) {
        rows.push(parseRoutine(entry.name, await $.fs.read(file)))
      }
    }
    await update($, routines, () => rows)
  } catch (error) {
    $.ui.toast(`ルーチン一覧を読めませんでした: ${String(error)}`)
  }
}

async function loadCharacter($: any) {
  try {
    const d = await dirs($)
    const soul = `${d.home}\\.claude\\CLAUDE.md`
    const local = `${d.cwd}\\CLAUDE.md`
    const memory = `${d.home}\\.claude\\projects\\${projectFolderOf(d.cwd)}\\memory`
    const files = [{ label: '全体の CLAUDE.md', path: soul }]
    files.push({ label: 'このフォルダの CLAUDE.md', path: local })
    for (const entry of (await $.fs.exists(memory)) ? await $.fs.list(memory) : []) {
      if (entry.kind === 'file' && entry.name.endsWith('.md')) {
        files.push({ label: `メモリー · ${entry.name}`, path: `${memory}\\${entry.name}` })
      }
    }
    const vibe = (await $.fs.exists(soul)) ? vibeOf(await $.fs.read(soul)) : ''
    const now: Character = { vibe, files }
    await update($, character, () => now)
  } catch (error) {
    $.ui.toast(`キャラクターのファイルを読めませんでした: ${String(error)}`)
  }
}

async function measure($: any, e: any) {
  const window = (kind: string): number | undefined =>
    e.rateLimits.find((one: { kind: string }) => one.kind === kind)?.percentUsed
  const now: Usage = {
    context: e.context.percent,
    fiveHour: window('five_hour'),
    week: window('seven_day'),
    usd: e.cost?.usd,
  }
  await update($, usage, () => now)
}

// The connectors are left out: `claude mcp list` starts every MCP server to
// check it, so it runs only when the connectors tab is opened.
async function loadAll($: any) {
  await Promise.all([SHOW_SESSIONS ? loadSessions($) : undefined, loadRoutines($), loadCharacter($)])
  try {
    await measure($, await $.session.usage())
  } catch {
    // No usage yet: the meters wait for the next `session.measure`.
  }
}

// Adds a turn's tokens: a subagent's turns too, as each ends on its own.
async function countTurn($: any, used: any) {
  if (used === undefined || used === null) {
    return
  }
  const input = (used.input_tokens ?? 0) + (used.cache_read_input_tokens ?? 0) + (used.cache_creation_input_tokens ?? 0)
  const output = used.output_tokens ?? 0
  await update($, tokens, (t: Tokens) => ({ ...t, input: t.input + input, output: t.output + output }))
}

// Keeps the sum through a reload of the mod; a new session starts it over.
async function startCount($: any) {
  try {
    const started = (await $.session.usage()).startedAt as number
    await update($, tokens, (t: Tokens) => (t.startedAt === started ? t : { startedAt: started, input: 0, output: 0 }))
  } catch {
    // No usage to read: the sum goes on from where it stands.
  }
}

// The avatars there are frames for, and the one to show: the one chosen last
// (kept in the store across sessions) while it is still there, else the first.
async function loadAvatars($: any) {
  const root = `${$.plugin.root}/assets`
  const found: string[] = []
  try {
    for (const entry of (await $.fs.exists(root)) ? await $.fs.list(root) : []) {
      if (entry.kind === 'dir' && (await $.fs.exists(`${root}/${entry.name}/small/idle.json`))) {
        found.push(entry.name)
      }
    }
  } catch {
    // No list: no avatars, the mark shows.
  }
  avatars = found.sort()
  let chosen = ''
  try {
    chosen = String((await $.store.get('avatar')) ?? '')
  } catch {
    chosen = ''
  }
  current = avatars.includes(chosen) ? chosen : (avatars[0] ?? '')
  await update($, avatar, () => current)
}

// The ⇄ button: the next avatar, kept for the next session too.
async function nextAvatar($: any) {
  if (avatars.length < 2) {
    return
  }
  current = avatars[(avatars.indexOf(current) + 1) % avatars.length] ?? current
  await update($, avatar, () => current)
  try {
    await $.store.set('avatar', current)
  } catch {
    // Not kept: the next session starts from the stored one.
  }
}

async function toggleLarge($: any) {
  await update($, isLarge, (was: boolean) => !was)
}

async function pick($: any, next: Tab) {
  await update($, tab, () => next)
  if (next === 'connectors') {
    await loadConnectors($)
  }
}

// VS Code when it is installed, otherwise the app Windows opens .md files with.
// Both hand the file over and return, so the call does not wait for the editor
// to close (Notepad, run directly, held it for the 30 s timeout).
async function openFile($: any, path: string) {
  try {
    const code = await $.process.run(['where.exe', 'code.cmd'])
    await $.process.run(code.exitCode === 0 ? ['cmd', '/c', 'code', path] : ['explorer.exe', path])
  } catch (error) {
    $.ui.toast(`開けませんでした: ${String(error)}`)
  }
}

async function editLocal($: any) {
  await openFile($, `${(await dirs($)).cwd}\\CLAUDE.md`)
}

export const register: Register = (on, options) => {
  NAME = typeof options.avatarName === 'string' && options.avatarName.trim() !== '' ? options.avatarName.trim() : 'Po'
  SHOW_SESSIONS = options.showSessions === true
  START_LARGE = options.startLarge !== false

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'avatar', description: `${NAME} のアバターパネルを開く` })
    // A reload ends the module's timers, the one that ends level up included,
    // while the state stays: start from idle, not from a clip left frozen.
    await update($, activity, () => null)
    await resetClip($)
    await startCount($)
    await update($, isLarge, () => START_LARGE)
    await loadAvatars($)
    void openPane($)
    void loadAll($)

    return next(e)
  })

  on('command.run', { command: 'avatar' }, async $ => {
    await openPane($)
    void loadAll($)

    return { text: `${NAME} のパネルを開きました。` }
  })

  on('prompt.submit', async ($, e, next) => {
    await update($, activity, () => '考え中')
    await show($, 'working')

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    await update($, activity, () => `${e.tool} を実行中`)
    await show($, 'making')
    const ran = await next(e)
    await update($, activity, () => '考え中')
    await show($, 'working')

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    await countTurn($, e.usage)
    if (e.agentId !== undefined) {
      return next(e)
    }
    await update($, activity, () => null)
    await show($, e.isAborted ? 'idle' : 'levelup')
    if (SHOW_SESSIONS) {
      void loadSessions($)
    }

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await measure($, e)

    return next(e)
  })

  // The pane closed, by the person's mark or by a call: the mini avatar returns.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    await update($, isPaneUp, () => false)

    return closed
  })

  // A window attached: a pane that waited for one is drawn now. The write
  // redraws the band, which then hides the mini avatar.
  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    try {
      const isUp = (await $.ui.panes()).some((pane: { id: string; isPlaced: boolean }) => pane.id === PANE && pane.isPlaced)
      await update($, isPaneUp, () => isUp)
    } catch {
      // The band asks again when it draws.
    }

    return attached
  })

  // The pane opened, by this mod or by the person (its tab, `/avatar`): the
  // mini avatar goes. The write redraws the band.
  on('ui.open', { id: PANE }, async ($, e, next) => {
    const opened = await next(e)
    await update($, isPaneUp, () => opened.value?.isPlaced === true)

    return opened
  })

  // The band: the edit button, and the mini avatar while the pane is not up. It
  // is redrawn only when the clip changes, so its Buttons keep still.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.surface === 'terminal') {
      return next(e)
    }
    const ui = $.ui.resolve(e) as any
    const { Box, Button } = ui
    const now = await read($, mood)
    const from = await read($, fromMood)
    const isBusy = (await read($, activity)) !== null
    // The flag redraws the band when it changes; whether the pane is drawn is
    // the engine's to say, so a pane opened any way at all hides the mini avatar.
    const flag = await read($, isPaneUp)
    let isUp = flag
    try {
      isUp = (await $.ui.panes()).some((pane: { id: string; isPlaced: boolean }) => pane.id === PANE && pane.isPlaced)
    } catch {
      isUp = flag
    }

    return (
      <Box flexDirection="row" justifyContent="flex-end" alignItems="flex-end" gap={2} width="100%">
        <Button key="local" label="✎ このフォルダの CLAUDE.md" onPress={() => editLocal($)} />
        {!isUp && (
          <Box flexDirection="column" alignItems="center">
            {await portrait($, ui, 'small', now, from, isBusy, 48)}
            <Button key="open-po" label={NAME} onPress={() => summon($)} />
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e) as any
    const { Box, Text, Svg, Button } = ui
    const doing = await read($, activity)
    const isBusy = doing !== null

    if (e.surface === 'terminal') {
      return (
        <Box flexDirection="column" alignItems="center">
          <Text bold>{NAME}</Text>
          <Text dimColor>{doing ?? '待機中'}</Text>
        </Box>
      )
    }

    const now = await read($, mood)
    const from = await read($, fromMood)
    const picked = await read($, tab)
    // With the sessions tab hidden, the pane opens on the character tab.
    const shown: Tab = picked === 'activity' && !SHOW_SESSIONS ? 'character' : picked
    const tabs = TABS.filter(one => one.id !== 'activity' || SHOW_SESSIONS)
    const meters = await read($, usage)
    const spent = await read($, tokens)
    // The lines left for the tab's body, so the pane never has to scroll.
    const room = BODY_ROWS
    const heading = TABS.find(one => one.id === shown)?.title ?? ''

    if (await read($, isLarge)) {
      // The large view: no width given, so the avatar takes the pane's width.
      return (
        <Box flexDirection="column" alignItems="center" overflow="hidden" height="100%" gap={1}>
          {await portrait($, ui, 'large', now, from, isBusy)}
          <Text>
            <Text bold>{NAME} </Text>
            <Text color={isBusy ? 'yellow' : 'green'}>● </Text>
            <Text dimColor={!isBusy}>{isBusy ? doing : '待機中'}</Text>
          </Text>
          <Box flexDirection="row" gap={1}>
            <Button key="size" label="⤡ 小さく" variant="secondary" onPress={() => toggleLarge($)} />
            {avatars.length > 1 && <Button key="switch" label="⇄ 着替え" variant="secondary" onPress={() => nextAvatar($)} />}
          </Box>
          {spent.input + spent.output > 0 && <Text dimColor>今回 入力 {shortCount(spent.input)}・出力 {shortCount(spent.output)}</Text>}
          <Svg key="meters" source={metersSvg(meters)} alt="コンテキストと使用量" width={260} height={44} />
        </Box>
      )
    }

    let body
    if (shown === 'activity') {
      const rows = (await read($, sessions)).slice(0, MAX_SESSIONS)
      body = (
        <Box flexDirection="column">
          {rows.length === 0 && <Text dimColor>セッションはまだありません。</Text>}
          {rows.map(row => (
            <Box flexDirection="column">
              <Text bold wrap="truncate-end">
                {row.title}
              </Text>
              <Text dimColor wrap="truncate-end">
                {row.group}
                {row.when === '' ? '' : ` · ${row.when}`}
              </Text>
            </Box>
          ))}
        </Box>
      )
    } else if (shown === 'connectors') {
      const list = await read($, connectors)
      const dot = { ok: 'green', auth: 'yellow', down: 'red' } as const
      const word = { ok: '接続済み', auth: 'サインインが必要', down: '接続失敗' } as const
      body = (
        <Box flexDirection="column">
          {list === null && <Text dimColor>コネクタを確認中…（数十秒かかります）</Text>}
          {list !== null && list.length === 0 && <Text dimColor>コネクタはありません。</Text>}
          {(list ?? []).slice(0, room).map(one => (
            <Text wrap="truncate-end">
              <Text color={dot[one.status]}>● </Text>
              {one.name}
              <Text dimColor> · {word[one.status]}</Text>
            </Text>
          ))}
        </Box>
      )
    } else if (shown === 'routines') {
      const list = await read($, routines)
      body = (
        <Box flexDirection="column">
          {list.length === 0 && <Text dimColor>ルーチンはありません。</Text>}
          {list.slice(0, Math.floor(room / 2)).map(one => (
            <Box flexDirection="column">
              <Text wrap="truncate-end">
                <Text dimColor>◷ </Text>
                {one.name}
              </Text>
              <Text dimColor wrap="truncate-end">
                {'  '}
                {one.description}
              </Text>
            </Box>
          ))}
        </Box>
      )
    } else {
      const who = await read($, character)
      body = (
        <Box flexDirection="column">
          <Text dimColor>ひとこと</Text>
          <Text wrap="wrap">{who.vibe || '全体の CLAUDE.md が見つかりません。'}</Text>
          {who.files.slice(0, Math.max(2, Math.floor((room - 6) / 2))).map((file, i) => (
            <Button key={`file:${i}`} label={`✎ ${file.label}`} onPress={() => openFile($, file.path)} />
          ))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" alignItems="center" overflow="hidden" height="100%">
        {await portrait($, ui, 'small', now, from, isBusy, 112)}
        <Text>
          <Text bold>{NAME} </Text>
          <Text color={isBusy ? 'yellow' : 'green'}>● </Text>
          <Text dimColor={!isBusy}>{isBusy ? doing : '待機中'}</Text>
        </Text>

        <Box flexDirection="row" justifyContent="space-between" width="100%" paddingX={1}>
          {tabs.map(one => (
            <Button
              key={`tab:${one.id}`}
              label={` ${one.icon} `}
              variant={one.id === shown ? 'primary' : 'secondary'}
              onPress={() => pick($, one.id)}
            />
          ))}
          <Button key="size" label=" ⤢ " variant="secondary" onPress={() => toggleLarge($)} />
          {avatars.length > 1 && <Button key="switch" label=" ⇄ " variant="secondary" onPress={() => nextAvatar($)} />}
        </Box>

        <Box flexDirection="column" width="100%" paddingX={1} overflow="hidden" flexGrow={1} flexShrink={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold>{heading}</Text>
            {spent.input + spent.output > 0 && <Text dimColor>今回 入力 {shortCount(spent.input)}・出力 {shortCount(spent.output)}</Text>}
          </Box>
          <Box flexDirection="column" minHeight={BODY_ROWS} height={BODY_ROWS} overflow="hidden">
            {body}
          </Box>
        </Box>

        <Svg key="meters" source={metersSvg(meters)} alt="コンテキストと使用量" width={260} height={44} />
      </Box>
    )
  })
}
