---
title: Contributing
description: How to propose code changes, bug fixes, and documentation updates to Neuron Runner.
keywords: contributing, pull request, agpl, license, docs, tests
---

Contributions are welcome, from typo fixes and translations to new features.

## Workflow

1. Fork the repository and create a branch from `main`.
2. Set up [Local Development](./07-local-development.md).
3. Make a focused change with tests.
4. Run the checks below and open a pull request.

```bash tab="Backend"
cd backend && python manage.py check && python manage.py test
```

```bash tab="Frontend"
cd frontend && npm run typecheck && npm test && npm run build
```

## Pull request guidelines

- Keep each pull request focused on one feature, fix, or refactor.
- Add tests for new behavior and bug fixes.
- Do not commit secrets, `.env` files, or `dist/` build output.
- Update the docs when you change behavior or configuration.

## Improving the docs

These pages live in the `docs/` folder of the repository as Markdown files. Each page has an **Edit this page on GitHub** link in the right sidebar. See `docs/README.md` for folder conventions, front matter, tabbed code blocks, and translations.

## License

By contributing, you agree that your contributions are licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
