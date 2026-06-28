// src/types.ts
// Orchestrator domain tipleri.
// Jira connector tipleri için bkz. src/jira/types.ts

// ─── Shared ───────────────────────────────────────────────────────────────────

export type RiskLevel = 'low' | 'medium' | 'high';

export type AgentStatus = 'completed' | 'needs_input' | 'changes_requested' | 'blocked';

export type KanbanColumn =
  | 'jiraBacklog'
  | 'analysis'
  | 'waitingForUser'
  | 'analysisCompleted'
  | 'inDevelopment'
  | 'developmentCompleted'
  | 'inReview'
  | 'changesRequested'
  | 'reviewCompleted'
  | 'readyForUat'
  | 'awaitingJiraUpdate'
  | 'localDone'
  | 'failed';

export type FailedStage =
  | 'analysis'
  | 'inDevelopment'
  | 'inReview'
  | 'awaitingJiraUpdate';

// ─── Agent ────────────────────────────────────────────────────────────────────

export interface AgentReport {
  /** Ham markdown metin (SKILL.md çıktı formatı). */
  markdown: string;
  /** Audit amaçlı run ID (AgentRun tablosuna bağlanır). Bağlı değilken boş string. */
  runId: string;
}

/**
 * Her ajan çalışmasının standart çıktısı.
 * global-rules.md içindeki YAML durum bloğundan parse edilir.
 */
export interface AgentResult {
  status: AgentStatus;
  report: AgentReport;
  riskLevel?: RiskLevel | null;
  effortEstimate?: string;
  openQuestions?: string[];
  blockers?: string[];
  suggestedNextColumn?: KanbanColumn;
  /** Proje hafızasına yazılmak üzere önerilen güncellemeler. */
  memoryUpdates?: string[];
}

// ─── Orchestrator Context & Events ───────────────────────────────────────────

export interface OrchestratorContext {
  issueKey: string;
  projectId: string;
  jiraStatus: string;

  // Ajan raporları (sırayla birikir)
  poReport?: AgentReport;
  devReport?: AgentReport;
  reviewReport?: AgentReport;

  // Ajan meta
  riskLevel?: RiskLevel | null;
  effortEstimate?: string;
  openQuestions: string[];
  userAnswers: string[];
  blockers: string[];

  // Hafıza & audit
  memoryUpdates: string[];
  agentRunIds: string[];

  // Hata takibi
  error?: string;
  failedStage?: FailedStage;
}

export type OrchestratorEvent =
  | { type: 'START' }
  | { type: 'PROCEED' }
  | { type: 'USER_RESPONDED'; answers: string[] }
  | { type: 'APPROVE_JIRA_COMMENT'; body: string }
  | { type: 'APPROVE_JIRA_UAT' }
  | { type: 'MOVE_TO_DONE' }
  | { type: 'REANALYZE' }
  | { type: 'CANCEL' }
  | { type: 'RETRY' };

export interface MachineInput {
  issueKey: string;
  projectId: string;
  jiraStatus: string;
}
