# Contributing

Thanks for helping. Hermes UI is a personal open-source project; issues and pull requests are welcome.

- **Setup:** `scripts/bootstrap.sh` (add `--mobile` for the app), see [docs/development.md](docs/development.md).
- **Before a PR:** `npm run verify` and `npm run test:ui` (the app's web build in Chromium and WebKit),
  and try the change in the demo mode (`/demo` in the browser, "Try the demo" in the app).
- **One app, every platform:** a change to `app/` reaches iOS, Android, the browser and the desktop app.
  Platform differences go into `*.web.ts(x)` files next to the native ones; touch sizes must not change
  the desktop with a mouse. For visual changes, compare screenshots before and after
  ([docs/design.md](docs/design.md#checking-a-design-change)).
- **Style:** match the surrounding code; English in code, comments and docs; UI texts in German as keys
  with the English translation in `shared/i18n-en.ts`. Conventional commits (`feat(app): …`, `fix(server): …`).
- **No private data:** fixtures, tests, screenshots and logs use made-up names (`acme-site`, `/home/dev`,
  `example.com`). Never commit `.env`, `data/`, keystores or store keys ([docs/secrets-and-state.md](docs/secrets-and-state.md)).
- **Boundaries of the backend:** it reads Hermes' state read-only, writes nothing under `$HERMES_HOME`,
  never restarts the Hermes gateway and sends no commands to Paseo except a user's permission answer.
  Keep it that way ([docs/architecture.md](docs/architecture.md)).
- **Security issues:** please report privately ([SECURITY.md](SECURITY.md)), not as an issue.

By contributing you agree that your contribution is licensed under the MIT license of this repository.
