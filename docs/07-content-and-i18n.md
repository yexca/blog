# Content And I18n

## Content Layout

Content is organized by language under `content/`:

```text
content/
  zh-cn/
  zh-tw/
  en-us/
  ja-jp/
```

The default language is `zh-cn`. Generated URLs for the default language do not
use a language prefix.

## Front Matter

Keep front matter stable across translations when possible:

- `title`
- `description`
- `date`
- `slug` or path-derived URL behavior
- `categories`
- `tags`
- `image`
- language or translation metadata when present

## Translation Workflow

Translation automation lives in:

- `translation/translate.config.json`
- `translation/translation-manifest.json`
- `scripts/translate/translate.mjs`

The manifest tracks source hashes and translation state. Do not hand-edit it
unless you are repairing known bad state.

Only the front matter keys in `translatableFrontMatterKeys` are taken from the
LLM output. Every other key and comment is copied from the source article.

Articles with `draft: true` are not translated. Turning a published article back
into a draft also sets `draft: true` on its translations; removing the flag
publishes them again.

To keep a manually edited translation from being replaced when the source
article changes, add this custom field to that translated article's front
matter:

```yaml
translationLocked: true
```

The translation runner records the target as `protected` and skips both the
translation request and file write. Remove the field or set it to `false` to
allow synchronization again; the next run refreshes the translation once so
changes made while it was locked are not missed. The field belongs in the
target file (`content/en-us`, `content/ja-jp`, or `content/zh-tw`), and uses the
locale identifiers from `translation/translate.config.json` only for reporting.

## Taxonomy Titles

`content/<lang>/categories/_index.md` and `content/<lang>/tags/_index.md` hold the
localized page titles for the taxonomy overview pages. Without them Hugo falls
back to the English taxonomy name. They are not part of the translation
workflow (`sourceGlobs` only covers `posts/**`), so edit each language by hand.

A tag that lands in the wrong row of the `/tags/` directory (or in `#`) can get a
`reading` in its own term page, `content/<lang>/tags/<tag>/_index.md`: kana for
Japanese (`reading: ぷろせか`) or Latin letters for other languages
(`reading: purosekai`). Only its first character is used.

## Theme I18n

Theme UI strings live in `themes/hugo-theme-stack/i18n/`. Add or update theme
strings there rather than hard-coding language-specific labels in templates.

## Site Identity

`params.author.name` in `hugo.yml` controls the author name shown in the sidebar
profile. The site title remains language-aware and is displayed in the Header.

## Maintenance Checks

When content structure or language rules change:

- Build the site.
- Check default-language URLs.
- Check one translated post in each language.
- Check menus, taxonomy pages, archives, and search.
- Update translation config if source/target paths changed.
