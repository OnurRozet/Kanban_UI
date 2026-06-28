// src/jira/config.ts
import type { JiraConfig } from './types';

/**
 * Jira config'ini environment variable'lardan yükler. Token ASLA loglanmaz.
 *
 * Gerekli:  JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN
 * Opsiyonel: JIRA_SPRINT_FIELD  (instance'a göre, ör. customfield_10020)
 *
 * API token: https://id.atlassian.com/manage-profile/security/api-tokens
 */
export function loadJiraConfig(env: NodeJS.ProcessEnv = process.env): JiraConfig {
  const baseUrl = env.JIRA_BASE_URL;
  const email = env.JIRA_EMAIL;
  const apiToken = env.JIRA_API_TOKEN;

  if (!baseUrl || !email || !apiToken) {
    throw new Error(
      'Eksik Jira ortam değişkeni. Gerekli: JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN',
    );
  }

  return {
    baseUrl: baseUrl.replace(/\/$/, ''),
    email,
    apiToken,
    sprintFieldId: env.JIRA_SPRINT_FIELD,
  };
}
