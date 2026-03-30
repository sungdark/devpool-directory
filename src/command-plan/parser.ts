/**
 * Parses a spec body into structured task items.
 * Format:
 * - Title: descriptive title
 * - Labels: apply exactly one time label + one priority label
 * - Body: first paragraph + Acceptance: + Files: sections
 */
import type { GitHubLabel } from "./types.js";

export interface ParsedTask {
  title: string;
  timeLabel: string;
  priorityLabel: string;
  description: string;
  acceptance: string[];
  files: string[];
  blockedBy?: number[];
}

export interface ParsedSpec {
  tasks: ParsedTask[];
  parentBody: string;
}

// Time labels in order of increasing duration
export const TIME_LABELS = [
  "Time: <15 Minutes",
  "Time: <30 Minutes",
  "Time: <1 Hour",
  "Time: <2 Hours",
  "Time: <4 Hours",
  "Time: <1 Day",
  "Time: <2 Days",
  "Time: <3 Days",
  "Time: <1 Week",
];

// Priority labels
export const PRIORITY_LABELS = [
  "Priority: 0 (Critical)",
  "Priority: 1 (High)",
  "Priority: 2 (Medium)",
  "Priority: 3 (Low)",
  "Priority: 4 (Minimal)",
];

function parseTimeEstimate(line: string): string | null {
  const timeMarkers: Array<{ pattern: RegExp; label: string }> = [
    { pattern: /<15\s*min/i, label: "Time: <15 Minutes" },
    { pattern: /<30\s*min/i, label: "Time: <30 Minutes" },
    { pattern: /<1?\s*hour/i, label: "Time: <1 Hour" },
    { pattern: /<2\s*hours?/i, label: "Time: <2 Hours" },
    { pattern: /<4\s*hours?/i, label: "Time: <4 Hours" },
    { pattern: /<1\s*day/i, label: "Time: <1 Day" },
    { pattern: /<2\s*days?/i, label: "Time: <2 Days" },
    { pattern: /<3\s*days?/i, label: "Time: <3 Days" },
    { pattern: /<1\s*week/i, label: "Time: <1 Week" },
  ];

  for (const { pattern, label } of timeMarkers) {
    if (pattern.test(line)) return label;
  }
  return null;
}

function parsePriority(line: string): string | null {
  for (const label of PRIORITY_LABELS) {
    if (line.includes(label)) return label;
  }
  // Fallback patterns
  const priorityPatterns: Array<{ pattern: RegExp; label: string }> = [
    { pattern: /priority:\s*0|critical/i, label: "Priority: 0 (Critical)" },
    { pattern: /priority:\s*1|high/i, label: "Priority: 1 (High)" },
    { pattern: /priority:\s*2|medium/i, label: "Priority: 2 (Medium)" },
    { pattern: /priority:\s*3|low/i, label: "Priority: 3 (Low)" },
    { pattern: /priority:\s*4|minimal/i, label: "Priority: 4 (Minimal)" },
  ];

  for (const { pattern, label } of priorityPatterns) {
    if (pattern.test(line)) return label;
  }
  return null;
}

function extractSection(body: string, sectionName: string): string[] {
  const lines: string[] = [];
  let inSection = false;
  const sectionPattern = new RegExp(`^${sectionName}:?\\s*$`, "i");

  for (const line of body.split("\n")) {
    if (sectionPattern.test(line.trim())) {
      inSection = true;
      continue;
    }
    if (inSection) {
      // Check for next section header
      if (/^[A-Z][A-Za-z]+:\s*$/.test(line.trim()) && !line.trim().startsWith(sectionName)) {
        break;
      }
      const trimmed = line.replace(/^[\s\-*]+/, "").trim();
      if (trimmed) lines.push(trimmed);
    }
  }
  return lines;
}

function extractBlockedBy(body: string): number[] {
  const blockedBy: number[] = [];
  const patterns = [
    /blocked\s*by[\s:#]+#?(\d+)/gi,
    /#(\d+)/g,
  ];

  const acceptance = extractSection(body, "Acceptance").join("\n");
  const files = extractSection(body, "Files").join("\n");
  const combined = acceptance + "\n" + files;

  const match = combined.match(/#(\d+)/g);
  if (match) {
    for (const m of match) {
      const num = parseInt(m.replace("#", ""), 10);
      if (!isNaN(num) && !blockedBy.includes(num)) {
        blockedBy.push(num);
      }
    }
  }

  return blockedBy;
}

export function parseSpecBody(body: string): ParsedSpec | null {
  const lines = body.split("\n");
  const tasks: ParsedTask[] = [];

  // Check if this looks like a sprint/plan spec
  let currentTitle = "";
  let currentDescription = "";
  let currentTimeLabel = "Time: <1 Hour"; // Default
  let currentPriorityLabel = "Priority: 2 (Medium)"; // Default
  let currentAcceptance: string[] = [];
  let currentFiles: string[] = [];
  let currentBlockedBy: number[] = [];
  let inAcceptance = false;
  let inFiles = false;
  let descriptionLines: string[] = [];

  const flushTask = () => {
    if (currentTitle) {
      tasks.push({
        title: currentTitle.trim(),
        timeLabel: currentTimeLabel,
        priorityLabel: currentPriorityLabel,
        description: descriptionLines.join("\n").trim(),
        acceptance: currentAcceptance,
        files: currentFiles,
        blockedBy: currentBlockedBy.length > 0 ? currentBlockedBy : undefined,
      });
    }
    currentTitle = "";
    currentDescription = "";
    descriptionLines = [];
    currentAcceptance = [];
    currentFiles = [];
    currentBlockedBy = [];
    currentTimeLabel = "Time: <1 Hour";
    currentPriorityLabel = "Priority: 2 (Medium)";
    inAcceptance = false;
    inFiles = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Title line (starts with ## or - or number.)
    if (trimmed.startsWith("## ")) {
      flushTask();
      currentTitle = trimmed.replace(/^##\s*/, "");
    } else if (/^[-*]\s/.test(trimmed) && !trimmed.includes(":")) {
      // Bullet item without colon might be a title
      const potentialTitle = trimmed.replace(/^[-*]\s*/, "").trim();
      if (potentialTitle && potentialTitle.length < 100 && !potentialTitle.includes(":")) {
        flushTask();
        currentTitle = potentialTitle;
      }
    } else if (/^\d+[.)]\s/.test(trimmed) && !trimmed.includes(":")) {
      // Numbered item
      const potentialTitle = trimmed.replace(/^\d+[.)]\s*/, "").trim();
      if (potentialTitle && potentialTitle.length < 100) {
        flushTask();
        currentTitle = potentialTitle;
      }
    }

    // Labels
    const timeLabel = parseTimeEstimate(trimmed);
    if (timeLabel) currentTimeLabel = timeLabel;

    const priorityLabel = parsePriority(trimmed);
    if (priorityLabel) currentPriorityLabel = priorityLabel;

    // Sections
    if (/^Acceptance:\s*$/i.test(trimmed)) {
      inAcceptance = true;
      inFiles = false;
      continue;
    }
    if (/^Files:\s*$/i.test(trimmed)) {
      inFiles = true;
      inAcceptance = false;
      continue;
    }

    // Content
    if (inAcceptance) {
      const item = trimmed.replace(/^[-*]\s*/, "").trim();
      if (item) currentAcceptance.push(item);
    } else if (inFiles) {
      const item = trimmed.replace(/^[-*]\s*/, "").trim();
      if (item) currentFiles.push(item);
    } else if (currentTitle && trimmed && !trimmed.startsWith("#")) {
      // Description content
      descriptionLines.push(trimmed);
    }
  }

  flushTask();

  if (tasks.length === 0) {
    return null;
  }

  return { tasks, parentBody: body };
}

export function buildChildIssueBody(task: ParsedTask): string {
  const parts: string[] = [];

  if (task.description) {
    parts.push(task.description);
  }

  if (task.acceptance.length > 0) {
    parts.push("\n## Acceptance\n");
    for (const item of task.acceptance) {
      parts.push(`- ${item}`);
    }
  }

  if (task.files.length > 0) {
    parts.push("\n## Files\n");
    for (const file of task.files) {
      parts.push(`- ${file}`);
    }
  }

  return parts.join("\n");
}
