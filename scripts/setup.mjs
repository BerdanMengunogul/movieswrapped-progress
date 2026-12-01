// One-time setup: creates the labels and the starting tasks as issues.
// Safe to run again: existing labels are left alone and tasks with the same title are skipped.
// Run from the "Set up tracker" workflow (Actions tab -> Run workflow).

import { readFile } from "node:fs/promises";

const config = JSON.parse(await readFile("config/tracker.json", "utf8"));
const seed = JSON.parse(await readFile("config/seed-tasks.json", "utf8"));
const repo = process.env.GITHUB_REPOSITORY || config.trackerRepo;
const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error("GITHUB_TOKEN is required");

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 422 && method === "POST" && path.endsWith("/labels")) return null; // already exists
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const labels = [
  { name: "tracker", color: "e8b04b", description: "Counts on the progress page" },
  { name: "doing", color: "f2d49b", description: "In progress, counts as half done" },
  ...config.owners.map((o, i) => ({ name: `owner:${o.id}`, color: ["e8b04b", "5fb3a8"][i % 2], description: `${o.name}'s task` })),
  ...config.milestones.map((m) => ({ name: `m:${m.id}`, color: "3a3757", description: m.name })),
];

for (const label of labels) {
  await gh("POST", `/repos/${repo}/labels`, label);
  console.log(`label ${label.name}`);
}

const existing = new Set();
for (let page = 1; page <= 10; page++) {
  const batch = await gh("GET", `/repos/${repo}/issues?state=all&labels=tracker&per_page=100&page=${page}`);
  batch.forEach((i) => existing.add(i.title.trim().toLowerCase()));
  if (batch.length < 100) break;
}

for (const task of seed) {
  if (existing.has(task.title.trim().toLowerCase())) {
    console.log(`skip  ${task.title}`);
    continue;
  }
  await gh("POST", `/repos/${repo}/issues`, {
    title: task.title,
    labels: ["tracker", `m:${task.milestone}`, ...task.owners.map((o) => `owner:${o}`)],
  });
  console.log(`task  ${task.title}`);
}
