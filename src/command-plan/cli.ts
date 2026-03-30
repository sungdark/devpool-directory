#!/usr/bin/env -S node --enable-source-maps
/**
 * Command-Plan CLI
 *
 * CLI tool to manage DevPool tasks via /plan command.
 * Can also be run standalone to create child issues from a spec.
 *
 * Usage:
 *   command-plan --owner owner --repo repo --parent-issue 123 --spec "body text"
 *   command-plan --owner owner --repo repo --issue-issue 123  # Read spec from issue
 *   command-plan --dry-run ...
 */

import { getOctokitWrite } from "../github/client.js";
import { parseSpecBody, buildChildIssueBody } from "./parser.js";
import fs from "node:fs";
import process from "node:process";

interface CLIOptions {
  owner?: string;
  repo?: string;
  parentIssue?: number;
  spec?: string;
  dryRun?: boolean;
  format?: "text" | "json";
}

function getRepoFromEnv(): { owner: string; repo: string } | null {
  const ctx = process.env.GITHUB_REPOSITORY;
  if (!ctx) return null;
  const [owner, repo] = ctx.split("/");
  if (!owner || !repo) return null;
  return { owner, repo };
}

async function createChildIssuesFromSpec(
  octokit: ReturnType<typeof getOctokitWrite>,
  owner: string,
  repo: string,
  parentNumber: number,
  specText: string,
  options: { dryRun?: boolean }
): Promise<{ success: boolean; numbers: number[]; errors: string[] }> {
  const parsed = parseSpecBody(specText);
  if (!parsed) {
    return { success: false, numbers: [], errors: ["Could not parse spec"] };
  }

  const errors: string[] = [];
  const numbers: number[] = [];

  // Get available labels
  const labelsResponse = await octokit.issues.listLabelsForRepo({ owner, repo, per_page: 100 });
  const labelNames = new Set(labelsResponse.data.map((l) => l.name));

  for (const task of parsed.tasks) {
    if (!labelNames.has(task.timeLabel)) {
      console.warn(`Label "${task.timeLabel}" not found`);
    }
    if (!labelNames.has(task.priorityLabel)) {
      console.warn(`Label "${task.priorityLabel}" not found`);
    }

    if (options.dryRun) {
      console.error(`[dry-run] Would create: ${task.title}`);
      numbers.push(999999);
      continue;
    }

    try {
      const response = await octokit.issues.create({
        owner,
        repo,
        title: task.title,
        body: buildChildIssueBody(task),
        labels: [task.timeLabel, task.priorityLabel],
      });

      const childNumber = response.data.number;
      numbers.push(childNumber);

      // Link as sub-issue
      try {
        const childIssue = await octokit.issues.get({ owner, repo, issue_number: childNumber });
        await octokit.request(`POST /repos/${owner}/${repo}/issues/${parentNumber}/sub_issues`, {
          sub_issue_id: childIssue.data.id,
          headers: { Accept: "application/vnd.github+json" },
        });
      } catch (e) {
        console.warn(`Could not link sub-issue #${childNumber}: ${e}`);
      }
    } catch (e: unknown) {
      errors.push(`Failed to create "${task.title}": ${e}`);
    }
  }

  return { success: errors.length === 0, numbers, errors };
}

async function main() {
  const args = process.argv.slice(2);

  const options: CLIOptions = {
    format: "text",
    dryRun: false,
  };

  // Parse arguments
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.format = "json";
    } else if (arg === "--owner" && i + 1 < args.length) {
      options.owner = args[++i];
    } else if (arg === "--repo" && i + 1 < args.length) {
      options.repo = args[++i];
    } else if (arg === "--parent-issue" && i + 1 < args.length) {
      options.parentIssue = parseInt(args[++i], 10);
    } else if (arg === "--spec" && i + 1 < args.length) {
      options.spec = args[++i];
    } else if (arg === "--spec-file" && i + 1 < args.length) {
      const filePath = args[++i];
      if (fs.existsSync(filePath)) {
        options.spec = fs.readFileSync(filePath, "utf8");
      }
    }
  }

  // Validate required options
  const repoContext = getRepoFromEnv();
  const owner = options.owner || repoContext?.owner;
  const repo = options.repo || repoContext?.repo;

  if (!owner || !repo) {
    const error = { success: false, error: "Missing --owner and --repo (or GITHUB_REPOSITORY env)" };
    console.error(JSON.stringify(error, null, 2));
    process.exit(1);
  }

  if (!options.parentIssue && !options.spec) {
    const error = { success: false, error: "Missing --parent-issue or --spec" };
    console.error(JSON.stringify(error, null, 2));
    process.exit(1);
  }

  const octokit = getOctokitWrite();

  let specText = options.spec || "";
  const parentNumber = options.parentIssue!;

  // If parent issue specified, read spec from it
  if (!specText) {
    try {
      const response = await octokit.issues.get({ owner, repo, issue_number: parentNumber });
      specText = response.data.body || "";
      if (!specText) {
        const error = { success: false, error: `Issue #${parentNumber} has no body` };
        console.error(JSON.stringify(error, null, 2));
        process.exit(1);
      }
    } catch (e: unknown) {
      const error = { success: false, error: `Failed to fetch issue #${parentNumber}: ${e}` };
      console.error(JSON.stringify(error, null, 2));
      process.exit(1);
    }
  }

  // Create issues
  const result = await createChildIssuesFromSpec(octokit, owner, repo, parentNumber, specText, {
    dryRun: options.dryRun,
  });

  if (options.format === "json") {
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (result.success) {
      console.log(`Created ${result.numbers.length} child issue(s):`);
      for (const num of result.numbers) {
        console.log(`  #${num} -> ${owner}/${repo}/issues/${num}`);
      }
    } else {
      console.error("Errors:");
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
    }
  }

  process.exit(result.success ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
