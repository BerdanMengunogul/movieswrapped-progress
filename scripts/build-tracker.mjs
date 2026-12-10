// Builds site/tracker.json from GitHub issues (tasks) and the product repo's activity.
//
//   node scripts/build-tracker.mjs            -> reads GitHub (needs GITHUB_TOKEN)
//   node scripts/build-tracker.mjs --sample   -> seed tasks, all open; feed from SAMPLE_FEED file if set
//
// Tasks are issues in the tracker repo that carry the `tracker` label.
// Only collaborators can add labels, so issues opened by strangers never count.

import { readFile, writeFile, mkdir } from "node:fs/promises";

const SAMPLE = process.argv.includes("--sample");
const OUT_DIR = process.env.OUT_DIR || "site";
const config = JSON.parse(await readFile("config/tracker.json", "utf8"));
const API = "https://api.github.com";

// GitHub sometimes answers 5xx ("No server is currently available") for a few seconds.
// Retry those and dropped connections a few times before failing the build.
const RETRY_DELAYS_MS = [2000, 5000, 10000];

async function gh(path) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(`${API}${path}`, {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
        },
      });
    } catch (err) {
      if (attempt < RETRY_DELAYS_MS.length) {
        console.warn(`GitHub request failed on ${path} (${err.message}), retrying`);
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
        continue;
      }
      throw err;
    }
    if (res.ok) return res.json();
    const body = await res.text();
    if (res.status >= 500 && attempt < RETRY_DELAYS_MS.length) {
      console.warn(`GitHub ${res.status} on ${path}, retrying`);
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
      continue;
    }
    throw new Error(`GitHub ${res.status} on ${path}: ${body}`);
  }
}

async function ghAll(path) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const batch = await gh(`${path}${sep}per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

const ownerByLogin = Object.fromEntries(config.owners.map((o) => [o.github.toLowerCase(), o.id]));
const milestoneIds = new Set(config.milestones.map((m) => m.id));

function taskFromIssue(issue) {
  const labels = issue.labels.map((l) => (typeof l === "string" ? l : l.name).toLowerCase());
  const milestone = labels.find((l) => l.startsWith("m:"))?.slice(2) ?? null;
  let owners = labels.filter((l) => l.startsWith("owner:")).map((l) => l.slice(6));
  if (!owners.length) {
    owners = (issue.assignees || []).map((a) => ownerByLogin[a.login.toLowerCase()]).filter(Boolean);
  }
  const status = issue.state === "closed"
    ? (issue.state_reason === "not_planned" ? "dropped" : "done")
    : labels.includes("doing") ? "doing" : "todo";
  return {
    number: issue.number,
    title: issue.title,
    url: issue.html_url,
    milestone: milestoneIds.has(milestone) ? milestone : null,
    owners,
    status,
    updatedAt: issue.updated_at,
    closedAt: issue.closed_at,
    closedBy: issue.closed_by?.login ?? null,
  };
}

async function loadTasks() {
  if (SAMPLE) {
    const seed = JSON.parse(await readFile("config/seed-tasks.json", "utf8"));
    return seed.map((t, i) => ({
      number: i + 1, title: t.title, url: null, milestone: t.milestone, owners: t.owners,
      status: process.env.SAMPLE_DEMO ? (["done", "done", "doing", "doing"][i] ?? "todo") : "todo", updatedAt: null, closedAt: null, closedBy: null,
    }));
  }
  const [owner, repo] = config.trackerRepo.split("/");
  const issues = await ghAll(`/repos/${owner}/${repo}/issues?state=all&labels=tracker`);
  return issues.filter((i) => !i.pull_request).map(taskFromIssue);
}

async function loadProductActivity() {
  if (SAMPLE) {
    if (!process.env.SAMPLE_FEED) return [];
    return JSON.parse(await readFile(process.env.SAMPLE_FEED, "utf8"));
  }
  const [owner, repo] = config.sourceRepo.split("/");
  const items = [];
  try {
    const pulls = await gh(`/repos/${owner}/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=30`);
    for (const pr of pulls) {
      if (pr.merged_at) items.push({ kind: "merged", title: pr.title, who: pr.user?.login, at: pr.merged_at, url: pr.html_url });
      else if (pr.state === "open") items.push({ kind: "opened", title: pr.title, who: pr.user?.login, at: pr.created_at, url: pr.html_url });
    }
    const commits = await gh(`/repos/${owner}/${repo}/commits?per_page=20`);
    for (const c of commits) {
      items.push({
        kind: "commit",
        title: c.commit.message.split("\n")[0],
        who: c.author?.login ?? c.commit.author?.name,
        at: c.commit.committer?.date ?? c.commit.author?.date,
        url: c.html_url,
      });
    }
  } catch (err) {
    console.warn(`Product activity skipped: ${err.message}`);
  }
  return items;
}

function credit(status) {
  return status === "done" ? 1 : status === "doing" ? 0.5 : 0;
}

function summarize(tasks) {
  const live = tasks.filter((t) => t.status !== "dropped");
  const milestones = config.milestones.map((m) => {
    const mine = live.filter((t) => t.milestone === m.id);
    const earned = mine.reduce((s, t) => s + credit(t.status), 0);
    const progress = mine.length ? earned / mine.length : 0;
    return {
      ...m,
      progress,
      done: mine.filter((t) => t.status === "done").length,
      doing: mine.filter((t) => t.status === "doing").length,
      total: mine.length,
      tasks: mine.sort((a, b) => ["doing", "todo", "done"].indexOf(a.status) - ["doing", "todo", "done"].indexOf(b.status)),
    };
  });
  const totalWeight = milestones.reduce((s, m) => s + m.weight, 0) || 1;
  const overall = milestones.reduce((s, m) => s + m.weight * m.progress, 0) / totalWeight;
  const current = milestones.find((m) => m.progress < 1) ?? null;
  const owners = config.owners.map((o) => {
    const mine = live.filter((t) => t.owners.includes(o.id));
    return {
      ...o,
      done: mine.filter((t) => t.status === "done").length,
      doing: mine.filter((t) => t.status === "doing").length,
      total: mine.length,
    };
  });
  return {
    overall,
    milestones,
    owners,
    currentMilestone: current?.id ?? null,
    unsorted: live.filter((t) => !t.milestone),
    counts: {
      done: live.filter((t) => t.status === "done").length,
      doing: live.filter((t) => t.status === "doing").length,
      total: live.length,
    },
  };
}

// Signup total = people who got the waitlist confirmation email in Resend (one per new signup).
// Needs RESEND_API_KEY (full access, so it can list emails). Only the count leaves this script.
async function loadSignups() {
  const key = process.env.RESEND_API_KEY;
  const subjects = new Set((config.signupEmailSubjects || []).map((x) => x.trim().toLowerCase()));
  if (SAMPLE || !key || !subjects.size) return null;
  try {
    const people = new Set();
    let after = null;
    for (let page = 0; page < 100; page++) {
      const url = `https://api.resend.com/emails?limit=100${after ? `&after=${after}` : ""}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
      if (res.status === 429) { await new Promise((r) => setTimeout(r, 1500)); page--; continue; }
      if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
      const body = await res.json();
      for (const e of body.data || []) {
        if (!subjects.has((e.subject || "").trim().toLowerCase())) continue;
        if (["bounced", "failed", "canceled"].includes(e.last_event)) continue;
        for (const to of [].concat(e.to || [])) people.add(String(to).toLowerCase());
      }
      if (!body.has_more || !body.data?.length) break;
      after = body.data[body.data.length - 1].id;
      await new Promise((r) => setTimeout(r, 300));
    }
    return people.size;
  } catch (err) {
    console.warn(`Signup count skipped: ${err.message}`);
    return null;
  }
}

const signups = await loadSignups();
if (signups != null) {
  const goal = config.goals.find((g) => g.id === "signups");
  if (goal) goal.current = signups;
}
const tasks = await loadTasks();
const activity = await loadProductActivity();
const taskEvents = tasks
  .filter((t) => t.status === "done" && t.closedAt)
  .map((t) => ({ kind: "task", title: t.title, who: t.closedBy, at: t.closedAt, url: t.url }));
const feed = [...activity, ...taskEvents]
  .filter((e) => e.at)
  .sort((a, b) => b.at.localeCompare(a.at))
  .filter((e, i, arr) => arr.findIndex((x) => (x.url || x.title) === (e.url || e.title) && x.kind === e.kind) === i)
  .slice(0, 25);

const out = {
  generatedAt: new Date().toISOString(),
  sample: SAMPLE,
  ...config,
  ...summarize(tasks),
  feed,
};

await mkdir(OUT_DIR, { recursive: true });
await writeFile(`${OUT_DIR}/tracker.json`, JSON.stringify(out, null, 2));
console.log(`signups: ${signups ?? "n/a"}`);
console.log(`tracker.json: ${out.counts.done}/${out.counts.total} tasks done, overall ${(out.overall * 100).toFixed(1)}%, ${feed.length} feed items`);
