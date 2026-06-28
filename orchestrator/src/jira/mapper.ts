// src/jira/mapper.ts
// Ham Jira API yanıtını JiraIssue domain tipine çevirir.

import type {
  JiraConfig, JiraIssue, JiraComment, JiraAttachment, JiraLinkedIssue,
} from './types';

/** ADF (Atlassian Document Format) içinden düz metni çıkarır. v3 alanları ADF döner. */
export function adfToText(adf: unknown): string {
  if (!adf) return '';
  if (typeof adf === 'string') return adf;
  const walk = (node: any): string => {
    if (!node) return '';
    if (node.type === 'text') return node.text ?? '';
    if (node.type === 'mention') return node.attrs?.text ?? node.attrs?.id ?? '';
    if (node.type === 'hardBreak') return '\n';
    const children = (node.content ?? []).map(walk).join('');
    return ['paragraph', 'heading', 'listItem', 'blockquote'].includes(node.type)
      ? children + '\n'
      : children;
  };
  return walk(adf).trim();
}

export function mapIssue(raw: any, cfg: JiraConfig): JiraIssue {
  const f = raw.fields ?? {};
  return {
    key: raw.key,
    summary: f.summary ?? '',
    description: adfToText(f.description),
    issueType: f.issuetype?.name ?? '',
    priority: f.priority?.name ?? null,
    status: f.status?.name ?? '',
    assignee: f.assignee?.displayName ?? null,
    reporter: f.reporter?.displayName ?? null,
    projectKey: f.project?.key ?? '',
    projectName: f.project?.name ?? '',
    epicKey: f.parent?.key ?? null,
    epicName: f.parent?.fields?.summary ?? null,
    sprint: extractSprint(cfg.sprintFieldId ? f[cfg.sprintFieldId] : undefined),
    storyPoints: f.customfield_10016 ?? f.customfield_10028 ?? null,
    labels: Array.isArray(f.labels) ? f.labels : [],
    linkedIssues: (f.issuelinks ?? []).map(mapLink).filter(Boolean) as JiraLinkedIssue[],
    comments: (f.comment?.comments ?? []).map(mapComment),
    attachments: (f.attachment ?? []).map(mapAttachment),
    updatedAt: f.updated ?? '',
  };
}

function mapComment(c: any): JiraComment {
  return {
    id: c.id,
    author: c.author?.displayName ?? '',
    body: adfToText(c.body),
    createdAt: c.created ?? '',
  };
}

function mapAttachment(a: any): JiraAttachment {
  return {
    id: a.id,
    filename: a.filename,
    mimeType: a.mimeType ?? '',
    size: a.size ?? 0,
    url: a.content ?? '',
  };
}

function mapLink(l: any): JiraLinkedIssue | null {
  const issue = l.outwardIssue ?? l.inwardIssue;
  if (!issue) return null;
  const type = l.outwardIssue ? l.type?.outward : l.type?.inward;
  return { key: issue.key, type: type ?? l.type?.name ?? '' };
}

/** Sprint custom field genelde dizi/obje/string döner; en günceli alınır. */
function extractSprint(field: any): string | null {
  if (!field) return null;
  const arr = Array.isArray(field) ? field : [field];
  const last = arr[arr.length - 1];
  if (!last) return null;
  if (typeof last === 'string') {
    const m = last.match(/name=([^,]+)/);      // eski "...name=Sprint 5,..." formatı
    return m ? m[1] : last;
  }
  return last.name ?? null;
}
