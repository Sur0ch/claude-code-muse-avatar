# claude-code-muse-avatar
<img width="280" height="232" alt="Recording 2026-10-06 223211" src="https://github.com/user-attachments/assets/d6ed6cd5-cbc2-4eb1-8b24-2229b93fb7cc" />

A [Claude Code](https://claude.com/claude-code) mod that adds a Muse-style side pane to the desktop app: an animated avatar that reacts to what Claude does, with your sessions, connectors, routines, character files and usage bars under it.

## What you get

- **An animated avatar** that plays a different clip for each state:

  | State | Clip | When |
  | --- | --- | --- |
  | Idle | `idle` | Claude waits for you |
  | Working | `working` | You sent a prompt and Claude thinks |
  | Making | `making` | Claude runs a tool |
  | Level up | `levelup` | A turn ends; plays once, then idle |

- **Four tabs** under the avatar:
  - **Sessions:** your recent sessions across all projects, newest first.
  - **Connectors:** each MCP server and whether it is connected, needs sign-in or failed.
  - **Routines:** your scheduled tasks, with their descriptions.
  - **Character:** a one-line "vibe" from your global `CLAUDE.md`, and buttons that open your global `CLAUDE.md`, the project `CLAUDE.md` and each memory file.
- **Usage bars** at the bottom: context window, 5-hour limit and weekly limit, plus the session cost.
- **A mini avatar** above the prompt when the pane is closed. Its button opens the pane and hides the left sidebar (Ctrl+B).
- **An "Edit local CLAUDE.md" button** above the prompt.

## Install

```bash
claude plugin marketplace add arjkul/claude-code-muse-avatar
claude plugin install muse-avatar@muse-avatar
```

Start a new session. Run `/avatar` to open the pane again after you close it. Turn the mod off with `claude plugin disable muse-avatar@muse-avatar`.

## Add your own avatar

The repository has no avatar clips. Without them the mod draws a plain mark in the circle and everything else works.

To add an avatar, make four short square clips (about 8 seconds each) and run:

```bash
scripts/build-frames.sh idle.mp4 working.mp4 making.mp4 levelup.mp4
```

This needs `ffmpeg`. It writes four frame files to `plugins/muse-avatar/assets/`. Use clips you have the right to use.

To change the name under the avatar, edit the `Po` strings in `plugins/muse-avatar/hooks/register.tsx`.

## How it works

It is a Claude Code *mod*: a plugin of function hooks.

- `ui.render` on `Pane` draws the side pane; `ui.render` on `AbovePrompt` draws the band with the mini avatar.
- Each clip is one JPEG strip of 77 frames inside an SVG. An SVG `<animate>` steps through the strip, so the pane is not redrawn for each frame. A redraw at the frame rate makes the buttons in the same pane lose clicks.
- `prompt.submit`, `tool.call` and `turn.complete` pick the clip. `session.measure` feeds the usage bars.
- The session list reads the titles from the session files in `~/.claude/projects`. The connector list comes from `claude mcp list`. The routines come from `~/.claude/scheduled-tasks`.

## Limits

- **Windows only for now.** The session list, the file buttons and the sidebar shortcut use PowerShell, `cmd` and VS Code (or Notepad).
- **Desktop app only.** In the terminal the pane shows the name and the status as text.
- The pane docks on the right. A mod cannot draw at the top of the window or beside the prompt box.
- The connector list is read-only. The mod API cannot turn a connector on or off.
- The routine list has no run times. The desktop app holds them and a mod cannot read them.
- The session titles are text. A mod cannot open a session from a click.
- The mod API is early access and may change between Claude Code releases. Built and tested on Claude Code 2.1.289.

## Develop

```bash
claude plugin validate plugins/muse-avatar
claude plugin test plugins/muse-avatar
```

## Disclaimer

Unofficial project. The layout is inspired by the Muse assistant panel. This project is not affiliated with, endorsed by or sponsored by Muse or Anthropic. The MIT license covers the code only; it does not cover any avatar clips you add.
