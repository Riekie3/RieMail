<p align="center">
  <img src="assets/icon.png" alt="RieMail" width="160" height="160" />
</p>

<h1 align="center">RieMail</h1>

<p align="center">A keyboard-first desktop email client for Windows. Your mail stays on your computer.</p>

<p align="center"><a href="https://rie-sources.com">rie-sources.com</a></p>

---

> RieMail is in early development. There is no public release yet.

## Features

- Gmail (API) and IMAP/SMTP accounts
- Threaded conversations and full-text search with Gmail-style operators
- Rich text composer with undo send, scheduled send, signatures and templates
- Snooze, filters, smart folders, quick steps and follow-up reminders
- Google Calendar and CalDAV calendars
- Tasks
- Optional AI features using your own API key or a local model
- Remote image blocking and sanitized, sandboxed email rendering

## Planned

- POP accounts
- Backup and restore to move mail to another PC, including Outlook PST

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
