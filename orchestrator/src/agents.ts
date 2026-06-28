// src/agents.ts
// Ajan actor'ları (XState invoke kaynakları) ve servis sözleşmesi.
//
// Gerçek implementasyonda her ajan servisi şunu yapar:
//   1) agent-definitions/shared/global-rules.md
//      + <rol>/SKILL.md + <rol>/rules.md dosyalarını oku (system prompt'u bu üçten kur)
//   2) project-memory/<projectId>/ çekirdek dosyalarını yükle:
//         profile.md, standards.md, decisions.md, pitfalls.md
//      + ilgili task özetlerini (tasks/<KEY>.md) ekle
//   3) Claude Agent SDK ile ajanı çalıştır
//      (Developer/Reviewer için repo grep/glob/read araçlarıyla — RAG değil, agentic search)
//   4) Çıktının sonundaki YAML "durum bloğu"nu parse edip AgentResult'a çevir
//   5) AgentRun + AgentReport kaydet (audit)
//
// Buradakiler sözleşmeyi gösteren ince sarmalayıcılardır.

import { fromPromise } from 'xstate';
import type { AgentResult } from './types';

export interface AgentActorInput {
  issueKey: string;
  projectId: string;
  /** Developer ve Reviewer PO raporunu alır. */
  poReport?: string;
  /** Reviewer developer raporunu alır. */
  devReport?: string;
  userAnswers?: string[];
}

/** Bu servisleri uygulama katmanı sağlar (Jira Connector, ProjectMemory, Agent SDK). */
export interface AgentServices {
  runPo: (input: AgentActorInput) => Promise<AgentResult>;
  runDeveloper: (input: AgentActorInput) => Promise<AgentResult>;
  runReviewer: (input: AgentActorInput) => Promise<AgentResult>;
  /** SADECE kullanıcı onayından sonra çağrılır (onay kapısı). */
  applyJiraUat: (issueKey: string) => Promise<{ jiraStatus: string }>;
  /** SADECE APPROVE_JIRA_COMMENT eventiyle çağrılır. */
  postJiraComment: (issueKey: string, body: string) => Promise<void>;
}

/** fromPromise'a output tipini veriyoruz; böylece onDone event.output = AgentResult tipli olur. */
export const makeActors = (svc: AgentServices) => ({
  runPoAgent:       fromPromise<AgentResult, AgentActorInput>(({ input }) => svc.runPo(input)),
  runDeveloperAgent: fromPromise<AgentResult, AgentActorInput>(({ input }) => svc.runDeveloper(input)),
  runReviewerAgent:  fromPromise<AgentResult, AgentActorInput>(({ input }) => svc.runReviewer(input)),
  applyJiraUpdate:  fromPromise<{ jiraStatus: string }, { issueKey: string }>(
    ({ input }) => svc.applyJiraUat(input.issueKey),
  ),
});
