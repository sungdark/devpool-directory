export interface GitHubLabel {
  id: string;
  name: string;
  color: string;
}

export interface GitHubIssue {
  id: number;
  number: number;
  title: string;
  body: string | null;
  state: string;
  labels: GitHubLabel[];
  assignee: string | null;
  assignees: string[];
}

export interface GitHubComment {
  id: number;
  body: string;
  user: {
    login: string;
  };
}

export interface CreateIssueParams {
  owner: string;
  repo: string;
  title: string;
  body: string;
  labels?: string[];
  assignees?: string[];
}

export interface AddSubIssueParams {
  owner: string;
  repo: string;
  parentIssueNumber: number;
  childIssueNumber: number;
}

export interface AddBlockedByParams {
  owner: string;
  repo: string;
  issueNumber: number;
  blockedByIssueNumber: number;
}

export interface CommandPlanConfig {
  /** GitHub App installation ID */
  installationId?: number;
  /** Default owner for issues */
  defaultOwner?: string;
  /** Default repo for issues */
  defaultRepo?: string;
  /** Whether to auto-assign to the command issuer */
  autoAssign?: boolean;
}
