# Browser regression suites

Set `CHROME_BIN` to a Chromium executable and run from the repository root:

```sh
npm run build
node tests/smoke-startup.mjs
node tests/smoke-ui-regressions.mjs --expanded
node tests/smoke-phone-widget-persistence.mjs
node tests/smoke-phone-widget-realtime.mjs
node tests/smoke-phone-widget-styles.mjs
```

- **Core**: production build startup and a seeded chat/widget roundtrip, then the curated browser UI fixtures, pixel-level theme icon matrix, and settings header checks.
- **Expanded**: all other self-reporting fixtures in `tests/browser/`. The image transport fixture runs separately for OpenAI Chat Completions, Responses, Anthropic and Gemini. Pass an individual fixture's filename stem after `--expanded` to rerun just that fixture.
- **Dedicated widget drivers**: the three commands above exercise trusted browser clicks inside sandboxed iframes, reload, and pixel/style checks at more than one screen width. These pages do not use the ordinary `PASS` fixture protocol and are not skipped silently by treating their readiness signal as a pass.

The fixtures use local or mocked services. They do not establish live provider or Android device compatibility. None of these commands builds an APK.
