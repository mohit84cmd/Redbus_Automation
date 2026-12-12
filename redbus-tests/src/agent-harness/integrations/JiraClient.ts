export interface JiraConfig {
  baseUrl?: string;
  email?: string;
  apiToken?: string;
}

/** Recursively extract plain text from Atlassian Document Format (ADF) or strings. */
export function extractJiraText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  const obj = node as Record<string, unknown>;
  if (typeof obj.text === 'string') return obj.text;
  if (Array.isArray(obj.content)) {
    const joined = obj.content.map((child) => extractJiraText(child)).filter(Boolean);
    return obj.type === 'paragraph' || obj.type === 'listItem' || obj.type === 'heading'
      ? joined.join('') + '\n'
      : joined.join('\n');
  }
  return '';
}

/** Format a JIRA REST API issue JSON payload into clean Markdown acceptance criteria. */
export function formatJiraIssueMarkdown(issue: Record<string, any>): string {
  const key = String(issue.key ?? 'JIRA-ISSUE');
  const fields = (issue.fields ?? {}) as Record<string, any>;
  const summary = String(fields.summary ?? 'Untitled Ticket');
  const description = extractJiraText(fields.description).trim();

  const lines = [`# Ticket ${key}: ${summary}`];
  if (description) {
    lines.push('', '## Description & Acceptance Criteria', description);
  }
  return lines.join('\n');
}

export async function fetchJiraTicket(
  issueKey: string,
  config: JiraConfig = {},
): Promise<string> {
  const baseUrl = (config.baseUrl ?? process.env.JIRA_BASE_URL ?? '').replace(/\/$/, '');
  const email = config.email ?? process.env.JIRA_EMAIL ?? '';
  const apiToken = config.apiToken ?? process.env.JIRA_API_TOKEN ?? '';

  if (!baseUrl || !email || !apiToken) {
    throw new Error(
      'JIRA_BASE_URL, JIRA_EMAIL, and JIRA_API_TOKEN must be set to fetch live JIRA issues.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid JIRA_BASE_URL: "${baseUrl}"`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('JIRA_BASE_URL must use http:// or https://.');
  }

  const safeKey = issueKey.trim();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/i.test(safeKey)) {
    throw new Error(`Invalid JIRA issue key: "${issueKey}"`);
  }

  const authHeader = `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`;
  const res = await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(safeKey)}`, {
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    throw new Error(`JIRA API request failed (${res.status} ${res.statusText}) for ${safeKey}`);
  }

  const payload = (await res.json()) as Record<string, any>;
  return formatJiraIssueMarkdown(payload);
}
