// src/jira/client.ts
// Jira Cloud REST API v3 istemcisi.
// NOT: Arama için YENİ endpoint /rest/api/3/search/jql kullanılır (eski /search kaldırıldı).
// Pagination nextPageToken iledir; fields açıkça verilmezse yanıt sadece id döner.

import type { JiraConfig, JiraIssue } from './types';
import { mapIssue, adfToText } from './mapper';

/** Çekilecek alanlar. Yeni search endpoint'i için ZORUNLU (yoksa sadece id döner). */
const ISSUE_FIELDS = [
  'summary', 'description', 'issuetype', 'priority', 'status',
  'assignee', 'reporter', 'project', 'parent', 'issuelinks',
  'comment', 'attachment', 'updated', 'labels',
  'customfield_10016',  // story points (çoğu Jira Cloud)
  'customfield_10028',  // story points (bazı instance'lar)
];

export class JiraApiError extends Error {
  constructor(message: string, public status: number, public body?: unknown) {
    super(message);
    this.name = 'JiraApiError';
  }
}

export class JiraClient {
  private readonly authHeader: string;

  constructor(private readonly cfg: JiraConfig) {
    // Basic auth: base64(email:token). Token loglanmaz.
    this.authHeader = 'Basic ' + Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString('base64');
  }

  private fieldList(): string[] {
    return this.cfg.sprintFieldId ? [...ISSUE_FIELDS, this.cfg.sprintFieldId] : ISSUE_FIELDS;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.cfg.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: this.authHeader,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });

    // 429 → Retry-After kadar bekleyip bir kez tekrar dene
    if (res.status === 429) {
      const retry = Number(res.headers.get('Retry-After') ?? '2');
      await new Promise((r) => setTimeout(r, retry * 1000));
      return this.request<T>(path, init);
    }

    if (!res.ok) {
      throw new JiraApiError(
        `Jira ${init.method ?? 'GET'} ${path} -> ${res.status}`,
        res.status,
        await safeJson(res),
      );
    }
    return res.json() as Promise<T>;
  }

  // ---- OKUMA ----

  /**
   * Bana atanmış taskları çeker (assignee = currentUser()).
   * Yeni endpoint /rest/api/3/search/jql, token tabanlı pagination ile tüm sayfaları gezer.
   */
  async searchAssignedIssues(extraJql = ''): Promise<JiraIssue[]> {
    const jql = `assignee = currentUser()${extraJql ? ` AND ${extraJql}` : ''} ORDER BY updated DESC`;
    const fields = this.fieldList();
    const out: JiraIssue[] = [];
    let nextPageToken: string | undefined;

    do {
      const page = await this.request<{ issues: any[]; nextPageToken?: string }>(
        '/rest/api/3/search/jql',
        {
          method: 'POST',
          body: JSON.stringify({ jql, fields, maxResults: 100, nextPageToken }),
        },
      );
      out.push(...(page.issues ?? []).map((i) => mapIssue(i, this.cfg)));
      nextPageToken = page.nextPageToken;
    } while (nextPageToken);

    return out;
  }

  async getIssue(key: string): Promise<JiraIssue> {
    const fields = this.fieldList().join(',');
    const raw = await this.request<any>(
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${encodeURIComponent(fields)}`,
    );
    return mapIssue(raw, this.cfg);
  }

  async getTransitions(key: string): Promise<{ id: string; name: string }[]> {
    const res = await this.request<{ transitions: { id: string; name: string }[] }>(
      `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
    );
    return res.transitions.map((t) => ({ id: t.id, name: t.name }));
  }

  // ---- YAZMA (yalnızca kullanıcı onayından sonra çağrılmalı) ----

  /** Status'u hedef transition adına göre değiştirir (ör. "UAT"). Onay kapısının arkasında. */
  async transitionIssueByName(key: string, targetStatusName: string): Promise<void> {
    const transitions = await this.getTransitions(key);
    const match = transitions.find(
      (t) => t.name.toLowerCase() === targetStatusName.toLowerCase(),
    );
    if (!match) {
      throw new JiraApiError(
        `'${targetStatusName}' transition'ı '${key}' için yok. Mevcut: ${transitions.map((t) => t.name).join(', ')}`,
        400,
      );
    }
    await this.request(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
      method: 'POST',
      body: JSON.stringify({ transition: { id: match.id } }),
    });
  }

  /** Jira'ya yorum ekler (ADF gövdesi). Mention'lar varsa ADF mention node'u kullanır. */
  async addComment(
    key: string,
    text: string,
    mentions: { accountId: string; displayName: string }[] = [],
  ): Promise<void> {
    const body = mentions.length > 0 ? buildAdfWithMentions(text, mentions) : textToAdf(text);
    await this.request(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
  }

  /** Jira issue yorumlarını çeker; mention node'ları @DisplayName olarak döner. */
  async getComments(key: string): Promise<{ id: string; author: string; body: string; createdAt: string }[]> {
    const res = await this.request<any>(
      `/rest/api/3/issue/${encodeURIComponent(key)}/comment?orderBy=created&maxResults=100`,
    );
    return (res.comments ?? []).map((c: any) => ({
      id: c.id,
      author: c.author?.displayName ?? 'Bilinmeyen',
      body: adfToText(c.body),
      createdAt: c.created ?? '',
    }));
  }

  /** Projeye atanabilir kullanıcıları çeker. @mention dropdown için kullanılır. */
  async getAssignableUsers(
    projectKey?: string,
  ): Promise<{ accountId: string; displayName: string }[]> {
    const path = projectKey
      ? `/rest/api/3/user/assignable/search?project=${encodeURIComponent(projectKey)}&maxResults=100`
      : `/rest/api/3/users/search?maxResults=100`;
    try {
      const users = await this.request<any[]>(path);
      return users
        .filter((u) => u.accountId && u.active !== false)
        .map((u) => ({
          accountId: u.accountId,
          displayName: u.displayName ?? u.emailAddress ?? u.accountId,
        }));
    } catch {
      return [];
    }
  }
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Düz metni minimal ADF dokümanına çevirir (v3 comment/description gövdesi ADF ister). */
export function textToAdf(text: string) {
  return {
    type: 'doc',
    version: 1,
    content: text.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  };
}

/**
 * Metni ADF'ye çevirir; @mention'ları Jira mention node'larına dönüştürür.
 * Örnek: "hey @Ali Veli bak" → text + mention{accountId} + text
 */
export function buildAdfWithMentions(
  text: string,
  mentions: { accountId: string; displayName: string }[],
) {
  const lines = text.split('\n');

  const buildInline = (line: string): object[] => {
    if (!line) return [];

    type Occ = { start: number; end: number; mention: { accountId: string; displayName: string } };
    const occurrences: Occ[] = [];

    for (const m of mentions) {
      const pattern = `@${m.displayName}`;
      let idx = line.indexOf(pattern);
      while (idx !== -1) {
        occurrences.push({ start: idx, end: idx + pattern.length, mention: m });
        idx = line.indexOf(pattern, idx + pattern.length);
      }
    }

    occurrences.sort((a, b) => a.start - b.start);

    const content: object[] = [];
    let cursor = 0;

    for (const occ of occurrences) {
      if (occ.start > cursor) {
        content.push({ type: 'text', text: line.slice(cursor, occ.start) });
      }
      content.push({
        type: 'mention',
        attrs: { id: occ.mention.accountId, text: `@${occ.mention.displayName}`, accessLevel: '' },
      });
      cursor = occ.end;
    }

    if (cursor < line.length) content.push({ type: 'text', text: line.slice(cursor) });

    return content.length > 0 ? content : [{ type: 'text', text: line }];
  };

  return {
    type: 'doc',
    version: 1,
    content: lines.map((line) => ({ type: 'paragraph', content: buildInline(line) })),
  };
}
