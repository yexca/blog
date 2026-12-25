# Build Deploy Verify

## Local Preview

Hugo is not installed on the workstation, so build through Docker using the image from `.devcontainer/Dockerfile` (`docker build -f .devcontainer/Dockerfile -t blog-hugo:0.166.0 .devcontainer`, pinned to the CI Hugo version). Keep drafts and future content behavior
explicit when testing.

```powershell
docker run --rm -it -p 1313:1313 -v "${PWD}:/src" -w /src blog-hugo:0.166.0 hugo server --bind 0.0.0.0 --buildDrafts --buildFuture --poll 700ms
```

`--poll` is needed because Windows bind mounts do not deliver file-change events to the container.

## Production Build

```powershell
docker run --rm -v "${PWD}:/src" -w /src blog-hugo:0.166.0 hugo --gc --minify
```

## Automatic Deployment

A push to `main` runs up to two workflows in `.github/workflows/`:

- `translate.yml` runs when translation inputs change (mainly
  `content/zh-cn/posts/`). It pushes every finished translation, then fails the
  run if any language failed. Re-run it to retry only the missing ones.
- `deploy.yml` builds and publishes the site. When translation inputs changed it
  waits for `translate.yml` to finish, and it deploys even if a translation
  failed. It does not deploy after a cancelled translation run.

If an article does not show up on the site, open the latest deploy run: its
summary lists every file that still has `draft: true`.

## Performance Report

```powershell
& "C:\Users\yexca\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" scripts\check-performance.mjs
```

## Verification Checklist

After theme changes, check:

- Home page: page 1 featured card (with and without a cover), page 2 plain list, and the sidebar overview panel.
- One article page with code blocks.
- One article page with Mermaid enabled and one with Mermaid disabled.
- One article page with images.
- Archives page.
- Category page.
- Tag page.
- Search page (snippet mode and full-text mode).
- Home page language redirect with a non-matching browser language (and no redirect for crawler user agents).
- After picking a language from the header menu, a fresh visit to `/` follows that choice (`localStorage` key `stack-language-preference`).
- About page.
- Mobile layout.
- Dark and light color schemes.
- Soft navigation between same-origin pages.
- Mermaid diagrams after soft navigation and after a color-scheme switch.

After translation changes, check:

- One source post.
- One translated post per target language.
- Language switcher.
- Translation manifest diff.

After performance-sensitive changes, check:

- `public/` size.
- Largest CSS and JS files.
- Search index size.
- New files under `static/`.
