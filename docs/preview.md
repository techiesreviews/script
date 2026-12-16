# Preview and release

[The preview](https://preview-script.techies.tools/) shows the newest tested commit of `dev`. Its top bar says "Preview" and the first eight characters of that commit; hover for the full ID. It is its own Worker, `script-editor-preview`, with its own relay and rooms, and the browser keeps its scripts apart because the address differs. An agent connected to it gets its own MCP entry, `script-editor-preview`. Anyone with the link can open it; search engines are told not to list it (`X-Robots-Tag: noindex`).

## Update the preview

A push to `dev` runs `.github/workflows/checks.yml`: first the unit tests, then the preview job, which uploads that same commit with `--env preview` and opens the page to confirm the new version answers. When the tests fail, or a newer commit is already on `dev`, the old preview stays. When only the last check fails, the new version may already be up: look at the page before you retry.

The job needs two GitHub Actions secrets, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Without them it fails with "Preview unchanged. Missing GitHub Actions secrets" and changes nothing. Use a Cloudflare token made for this, never one copied from a computer. Then rerun the failed job.

By hand, from a clean checkout of the tested commit, on a computer with the Cloudflare login:

```sh
(
set -e
sha=$(git rev-parse HEAD)
npx wrangler@4.173.1 deploy --env preview --message "$sha"
node scripts/preview.mjs check "$sha"
)
```

## Go live, by hand and only after Lex's go

1. When Lex approves, take the short ID he tried from the preview's label and record the full one: `git rev-parse --verify "SHORT^{commit}"`.
2. Run `git fetch origin`. If `origin/dev` is no longer that commit, stop: the newer version must be tried first. Otherwise run `scripts/agents/kit pr --release --base main`.
3. In a clean checkout of the new `origin/main`, run `scripts/agents/kit deploy FULL_ID`. It refuses when `main` holds anything other than that commit's files, prints the live version first, and uploads a clean copy of the commit. Keep the printed version ID: it is the way back.
4. Open https://script.techies.tools, open a script and check the change.

## Go back to the version before

A [rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) switches the code and the page at once and leaves stored data as it is. If the new version added a Durable Object migration, Cloudflare may refuse the rollback: plan the way back before that release.

Live, after Lex's go, with the version ID from step 3:

```sh
npx wrangler@4.173.1 rollback VERSION_ID --env "" --name script-editor
```

Practise on the preview only. `npx wrangler@4.173.1 deployments list --env preview` shows each version ID with its commit. Then go back, check, and return to the newest:

```sh
npx wrangler@4.173.1 rollback OLD_VERSION_ID --env preview
node scripts/preview.mjs check OLD_COMMIT
npx wrangler@4.173.1 rollback NEWEST_VERSION_ID --env preview
node scripts/preview.mjs check NEWEST_COMMIT
```
