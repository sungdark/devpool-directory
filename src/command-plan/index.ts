/**
 * Command-Plan Plugin for Ubiquity OS
 *
 * Responds to `/plan` commands in issue comments to create child issues
 * from a sprint specification. Supports:
 * - Parsing specs with time/priority labels
 * - Creating child issues with proper labels
 * - Linking parent↔child using REST sub_issues
 * - Setting up dependencies using GraphQL blocked_by
 */

import { Octokit } from "@octokit/rest";
import { parseSpecBody, buildChildIssueBody, type ParsedTask } from "./parser.js";

export interface GitHubLabel {
  id: string;
  name: string;
  color: string;
}

export interface CommandPlanOptions {
  /** Octokit instance with write access */
  octokit: Octokit;
  /** Owner of the repository */
  owner: string;
  /** Repository name */
  repo: string;
  /** The issue number where the command was posted */
  issueNumber: number;
  /** The comment body containing the command */
  commentBody: string;
  /** Login of the user who posted the command */
  issuerLogin: string;
  /** Existing labels in the repository for validation */
  availableLabels?: Array<{ name: string }>;
  /** Dry run mode - don't actually create issues */
  dryRun?: boolean;
}

export interface CommandPlanResult {
  success: boolean;
  message: string;
  parentIssue?: number;
  childIssues?: number[];
  errors?: string[];
}

/**
 * Parse the /plan command from a comment body
 */
export function extractPlanCommand(body: string): { spec: string; options: Record<string, string> } | null {
  // Look for /plan command
  const planMatch = body.match(/^\/plan\s*(.*)$/is);
  if (!planMatch) return null;

  const rest = planMatch[1].trim();

  // Extract inline spec or use parent issue body
  // Format: /plan [options]
  // If no spec provided, the parent issue body is used as the spec
  const options: Record<string, string> = {};

  // Parse key=value options
  const optionMatches = rest.matchAll(/(\w+)=("[^"]*"|'[^']*'|\S+)/g);
  for (const match of optionMatches) {
    const key = match[1];
    let value = match[2];
    // Remove quotes
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    options[key] = value;
  }

  return { spec: rest, options };
}

/**
 * Get existing labels from repository
 */
export async function getRepoLabels(octokit: Octokit, owner: string, repo: string): Promise<GitHubLabel[]> {
  try {
    const response = await octokit.issues.listLabelsForRepo({ owner, repo, per_page: 100 });
    return response.data.map((l) => ({
      id: String(l.id),
      name: l.name,
      color: l.color,
    }));
  } catch {
    return [];
  }
}

/**
 * Create a child issue from a parsed task
 */
async function createChildIssue(
  octokit: Octokit,
  owner: string,
  repo: string,
  task: ParsedTask,
  parentNumber: number,
  options: { dryRun?: boolean; autoAssign?: boolean; assignees?: string[] }
): Promise<{ number: number; id: string }> {
  const body = buildChildIssueBody(task);

  const params = {
    owner,
    repo,
    title: task.title,
    body,
    labels: [task.timeLabel, task.priorityLabel],
    ...(options.autoAssign && options.assignees ? { assignees: options.assignees } : {}),
  };

  if (options.dryRun) {
    console.error(`[dry-run] Would create issue: ${task.title}`);
    return { number: 999999, id: "dry-run-id" };
  }

  const response = await octokit.issues.create(params);
  return { number: response.data.number, id: String(response.data.id) };
}

/**
 * Add a child issue to a parent issue using REST sub_issues API
 */
async function addSubIssue(
  octokit: Octokit,
  owner: string,
  repo: string,
  parentNumber: number,
  childNumber: number,
  options: { dryRun?: boolean }
): Promise<void> {
  if (options.dryRun) {
    console.error(`[dry-run] Would link sub-issue #${childNumber} to #${parentNumber}`);
    return;
  }

  try {
    // Get the REST ID of the child issue
    const issueResponse = await octokit.issues.get({ owner, repo, issue_number: childNumber });
    const childId = issueResponse.data.id;

    // Link using sub_issues endpoint
    await octokit.request(`POST /repos/${owner}/${repo}/issues/${parentNumber}/sub_issues`, {
      sub_issue_id: childId,
      headers: {
        Accept: "application/vnd.github+json",
      },
    });
  } catch (error: unknown) {
    // Sub-issues API might not be available on all repos
    console.error(`Failed to link sub-issue #${childNumber} to #${parentNumber}: ${error}`);
  }
}

/**
 * Add blocked_by relationship using GraphQL
 */
async function addBlockedBy(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  blockedByNumber: number,
  options: { dryRun?: boolean }
): Promise<void> {
  if (options.dryRun) {
    console.error(`[dry-run] Would set #${issueNumber} blocked by #${blockedByNumber}`);
    return;
  }

  try {
    const query = `
      mutation AddBlockedBy($issueId: ID!, $blockingIssueId: ID!) {
        addBlockedBy(input: { issueId: $issueId, blockingIssueId: $blockingIssueId }) {
          issue {
            number
            title
          }
          blockingIssue {
            number
            title
          }
        }
      }
    `;

    // Get node IDs
    const issueResponse = await octokit.issues.get({ owner, repo, issue_number: issueNumber });
    const blockedByResponse = await octokit.issues.get({ owner, repo, issue_number: blockedByNumber });

    await octokit.graphql(query, {
      issueId: issueResponse.data.node_id,
      blockingIssueId: blockedByResponse.data.node_id,
    });
  } catch (error: unknown) {
    console.error(`Failed to set blocked_by relationship: ${error}`);
  }
}

/**
 * Main command-plan handler
 */
export async function handleCommandPlan(options: CommandPlanOptions): Promise<CommandPlanResult> {
  const { octokit, owner, repo, issueNumber, commentBody, issuerLogin, dryRun = false } = options;

  const errors: string[] = [];
  const childIssueNumbers: number[] = [];

  // Extract command
  const command = extractPlanCommand(commentBody);
  if (!command) {
    return { success: false, message: "No /plan command found in comment" };
  }

  // Get the parent issue to read the spec
  let parentBody = "";
  try {
    const issueResponse = await octokit.issues.get({ owner, repo, issue_number: issueNumber });
    parentBody = issueResponse.data.body || "";
  } catch (error: unknown) {
    return {
      success: false,
      message: `Failed to fetch parent issue: ${error}`,
    };
  }

  if (!parentBody) {
    return { success: false, message: "Parent issue body is empty" };
  }

  // Parse the spec
  const spec = parseSpecBody(parentBody);
  if (!spec || spec.tasks.length === 0) {
    return {
      success: false,
      message: "Could not parse any tasks from the issue body. Expected format:\n- Task title\n- Labels: Time: <X, Priority: Y\n- Description\n- Acceptance:\n- Files:",
    };
  }

  // Get available labels for validation
  const availableLabels = await getRepoLabels(octokit, owner, repo);
  const labelNames = new Set(availableLabels.map((l) => l.name));

  // Create child issues
  for (const task of spec.tasks) {
    // Validate labels exist
    if (!labelNames.has(task.timeLabel)) {
      console.warn(`Label "${task.timeLabel}" not found in repo, skipping label`);
    }
    if (!labelNames.has(task.priorityLabel)) {
      console.warn(`Label "${task.priorityLabel}" not found in repo, skipping label`);
    }

    try {
      const child = await createChildIssue(octokit, owner, repo, task, issueNumber, {
        dryRun,
        autoAssign: true,
        assignees: [issuerLogin],
      });

      childIssueNumbers.push(child.number);

      // Link as sub-issue
      await addSubIssue(octokit, owner, repo, issueNumber, child.number, { dryRun });

      // Handle dependencies
      if (task.blockedBy && task.blockedBy.length > 0) {
        for (const blockedByNum of task.blockedBy) {
          // Only add blocked_by for issues created in this batch
          // or existing issues - for new issues, the blockedBy numbers
          // refer to existing issues in the repo
          if (!childIssueNumbers.includes(blockedByNum)) {
            await addBlockedBy(octokit, owner, repo, child.number, blockedByNum, { dryRun });
          }
        }
      }
    } catch (error: unknown) {
      errors.push(`Failed to create issue "${task.title}": ${error}`);
    }
  }

  if (errors.length > 0 && childIssueNumbers.length === 0) {
    return {
      success: false,
      message: `Failed to create child issues:\n${errors.join("\n")}`,
      errors,
    };
  }

  const message =
    childIssueNumbers.length > 0
      ? `Successfully created ${childIssueNumbers.length} child issue(s): ${childIssueNumbers.map((n) => `#${n}`).join(", ")}`
      : "No child issues created.";

  return {
    success: errors.length === 0,
    message,
    parentIssue: issueNumber,
    childIssues: childIssueNumbers,
    errors: errors.length > 0 ? errors : undefined,
  };
}
