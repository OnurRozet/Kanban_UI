// src/jira/types.ts
// Jira Connector için domain tipleri (ham Jira API yanıtından sadeleştirilmiş).

export interface JiraConfig {
  baseUrl: string;            // https://<site>.atlassian.net
  email: string;
  apiToken: string;           // env'den gelir, ASLA loglanmaz
  /** Sprint custom field id'si instance'a göre değişir (ör. customfield_10020). Opsiyonel. */
  sprintFieldId?: string;
}

export interface JiraComment {
  id: string;
  author: string;
  body: string;               // ADF'den çıkarılmış düz metin
  createdAt: string;
}

export interface JiraAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  url: string;                // content url
}

export interface JiraLinkedIssue {
  key: string;
  type: string;               // ör. "blocks", "is blocked by"
}

export interface JiraIssue {
  key: string;
  summary: string;
  description: string;        // ADF'den çıkarılmış düz metin
  issueType: string;
  priority: string | null;
  status: string;
  assignee: string | null;
  reporter: string | null;
  projectKey: string;
  projectName: string;
  epicKey: string | null;     // yeni Jira'da epic = parent
  epicName: string | null;    // parent issue summary
  sprint: string | null;
  storyPoints: number | null;
  labels: string[];
  linkedIssues: JiraLinkedIssue[];
  comments: JiraComment[];
  attachments: JiraAttachment[];
  updatedAt: string;
}
