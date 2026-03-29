# Mesaq

Mesaq is a desktop AI workspace built with `Tauri 2`, `Vite`, `React`, `TypeScript`, and `SCSS`.

It brings multiple providers into one native-feeling chat app:

- OpenAI
- Gemini
- Anthropic
- DeepSeek
- OpenRouter

## Features

- multi-provider chat with per-chat model selection
- desktop UI with custom titlebar and compact chat layout
- local chat history
- local provider settings and API keys
- file attachments up to `25 MB`
- document parsing for `pdf`, `docx`, `xlsx`, and `csv`
- image previews in chat
- provider-specific image input support for `OpenAI`, `Gemini`, and `Anthropic`

## Stack

- `Tauri 2`
- `React 19`
- `TypeScript`
- `Vite`
- `SCSS`
- `framer-motion`

## Development

Install dependencies:

```bash
npm install
```

Run the frontend:

```bash
npm run dev
```

Run the desktop app:

```bash
npm run tauri dev
```

Build the frontend:

```bash
npm run build
```

Build desktop release artifacts:

```bash
npm run tauri:build
```

## Release

Current release target: `v1.0.0`

Suggested Git flow:

1. Commit the release preparation changes.
2. Create and push tag `v1.0.0`.
3. Run `npm run tauri:build`.
4. Upload generated artifacts from `src-tauri/target/release/bundle`.
5. Use `CHANGELOG.md` as the basis for GitHub release notes.

## Notes

- API keys are stored locally on the device.
- Large document parsers are lazy-loaded to keep the initial app bundle smaller.
