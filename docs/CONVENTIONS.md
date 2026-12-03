# Working conventions

- Use short-lived feature branches based on `main`; merge promptly after review.
- Open a pull request for every change into `main`. Keep PRs focused, explain user-visible/schema impacts, and require review plus passing checks before merge.
- Keep secrets in local `.env` files only. `.env` is ignored; commit variable names and safe placeholders only in `.env.example`.
- Changes to data contracts require a corresponding `SCHEMA.md` update and explicit review before merging. Keep the schema version aligned with breaking contract changes.
- Hindi display/content columns use the `_hi` suffix. Application logic must use stable enum codes, never translated labels.
