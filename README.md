# MoviesWrapped progress

A public page that answers one question: is MoviesWrapped 2026 ready for the December 31 drop?

## How it works

- **Tasks are GitHub issues in this repo** with the `tracker` label. Only collaborators can add labels, so issues opened by strangers never count.
- Each task has one milestone label (`m:groundwork`, `m:request-page`, `m:pilot`, `m:worker`, `m:delivery`, `m:announce`, `m:launch`) and one or two owner labels (`owner:berdan`, `owner:semih`).
- Open = not started. Add the `doing` label = half done. Close it = done. Close as "not planned" = dropped, doesn't count.
- The **Build and publish tracker** workflow runs every 10 minutes and whenever an issue changes. It writes `tracker.json`, pushes it to the `tracker-data` branch, and deploys the page to GitHub Pages. The page reads whichever copy is newer, because Pages skips redeploys of an unchanged commit.
- The "What changed" feed also reads merged pull requests and recent commits from `SemihMutlu07/movieswrapped`. It never writes there.

## First-time setup

1. Settings → Pages → Source: **GitHub Actions**.
2. Settings → Collaborators → add Semih.
3. Actions → **Set up tracker** → Run workflow. Creates the labels and the starting tasks.
4. Actions → **Build and publish tracker** → Run workflow. The page goes live.

## Changing things

- Milestones, weights, launch time, goals and key dates: `config/tracker.json`.
- Goal numbers (signups, delivered, followers) are typed into `config/tracker.json` under `goals[].current` until the request page exists. Then the build can read them from Supabase.
- Preview locally with sample data: `node scripts/build-tracker.mjs --sample && cp index.html site/ && npx serve site`.
