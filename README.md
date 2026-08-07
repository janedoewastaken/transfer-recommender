# Whiteout Survival — Transfer Planner

Static single-page planner (`index.html`) for multi-jump state transfers. Hosts on **GitHub Pages** with no backend or build step.

## GitHub Pages

1. Push this repo to GitHub
2. **Settings → Pages** → Deploy from branch → `main` → `/ (root)`
3. Open `https://YOUR_USER.github.io/YOUR_REPO/`

## Local

```bash
npx --yes serve .
```

Or open `index.html` in a browser (a local server is more reliable than `file://`).

## Tests

```bash
# Offline math battery (uses embedded fallback; fetch is mocked)
node tests/calculations.mjs

# Live Google Sheet only (wipes fallback; needs network)
node tests/live-sheet.mjs
```
