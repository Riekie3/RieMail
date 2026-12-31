<p align="center">
  <img src="assets/icon.png" alt="RieMail" width="160" height="160" />
</p>

<h1 align="center">RieMail</h1>

<p align="center">A keyboard-first desktop email client for Windows. Your mail stays on your computer.</p>

<p align="center"><a href="https://rie-sources.com">rie-sources.com</a></p>

---

> **[Download for Windows](https://github.com/Riekie3/RieMail/releases/latest)**. RieMail is an early version: keep a copy of important mail elsewhere. The installer is not code signed, so Windows shows a warning.

![The RieMail inbox](docs/screenshots/inbox.png)

*Screenshots use made-up mail.*

### Liquid glass

An optional frosted look, switched on in Settings > General.

| Light | Dark |
| --- | --- |
| ![Liquid glass, light theme](docs/screenshots/liquid-glass-light.png) | ![Liquid glass, dark theme](docs/screenshots/liquid-glass-dark.png) |

### Rules from a right-click

![The Create Rule box](docs/screenshots/create-rule.png)

## Features

- Gmail (API), IMAP/SMTP and POP accounts
- Mail data files you can keep where you like and open on another PC (passwords are not saved in them)
- Import from Outlook (.pst) and Windows Live Mail
- Mail rules, also created by right-clicking a message
- Choose how often new mail is checked
- Light and dark themes, accent colors and an optional liquid glass look
- Threaded conversations and full-text search with Gmail-style operators
- Rich text composer with undo send, scheduled send, signatures and templates
- Snooze, smart folders, quick steps and follow-up reminders
- Google Calendar and CalDAV calendars
- Tasks
- Optional AI features using your own API key or a local model
- Remote image blocking and sanitized, sandboxed email rendering

## Building from source

Requirements: Windows 10 or 11, [Node.js](https://nodejs.org/), [Rust](https://www.rust-lang.org/tools/install) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
git clone https://github.com/Riekie3/RieMail.git
cd RieMail
npm install
npm run tauri dev
```

See [development](docs/development.md), [architecture](docs/architecture.md) and [releasing](docs/releasing.md).

## Credits and license

RieMail is based on [Velo](https://github.com/avihaymenahem/velo) by its authors, used under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
