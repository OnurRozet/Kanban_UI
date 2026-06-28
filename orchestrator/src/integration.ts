// src/integration.ts
// Jira Connector + Orchestrator'ı birbirine bağlar.
//  - Poller: task "In Progress" olunca ilgili task için orchestrator'ı başlatır.
//  - AgentServices: gerçek Jira yazma işlemleri SADECE onay eventinden sonra çağrılır
//    (orchestrator bunu yapısal olarak garanti eder — bkz. readyForUat / awaitingJiraUpdate).

import { createActor, type Actor } from 'xstate';
import { JiraClient } from './jira/client';
import { JiraPoller } from './jira/poller';
import { loadJiraConfig } from './jira/config';
import { createOrchestratorMachine } from './machine';
import type { AgentServices } from './agents';
import type { KanbanColumn } from './types';

// LocalTaskStore + dashboard push. Gerçek implementasyon senin (ör. DB write + WebSocket).
declare function persistColumn(issueKey: string, column: KanbanColumn): void;

const cfg = loadJiraConfig();
const jira = new JiraClient(cfg);

// Jira yazma işlemleri yalnızca onay kapısının arkasından çağrılır.
const services: AgentServices = {
  runPo: async () => {
    throw new Error('TODO: PO ajanını bağla (Agent SDK + agent-definitions + project-memory)');
  },
  runDeveloper: async () => {
    throw new Error('TODO: Developer ajanını bağla');
  },
  runReviewer: async () => {
    throw new Error('TODO: Code Reviewer ajanını bağla');
  },
  applyJiraUat: async (issueKey) => {
    await jira.transitionIssueByName(issueKey, 'UAT');   // onay sonrası
    return { jiraStatus: 'UAT' };
  },
  postJiraComment: async (issueKey, body) => {
    await jira.addComment(issueKey, body);               // onay sonrası
  },
};

const machine = createOrchestratorMachine({ services });

// Her issue için tek bir orchestrator actor'ı.
const actors = new Map<string, Actor<typeof machine>>();

function ensureActor(issueKey: string, projectId: string, jiraStatus: string): Actor<typeof machine> {
  const existing = actors.get(issueKey);
  if (existing) return existing;

  const actor = createActor(machine, { input: { issueKey, projectId, jiraStatus } });
  actor.subscribe((snapshot) => persistColumn(issueKey, snapshot.value as KanbanColumn));
  actor.start();
  actors.set(issueKey, actor);
  return actor;
}

// Poller: tetikleme + lokal sisteme aktarma.
const poller = new JiraPoller(
  jira,
  {
    onNewTask: (issue) => persistColumn(issue.key, 'jiraBacklog'),
    onTaskStarted: (issue) => {
      const actor = ensureActor(issue.key, issue.projectKey, issue.status);
      actor.send({ type: 'START' });
    },
    onTaskUpdated: (issue) => {
      // Jira tarafında değişiklik oldu — istersen ilgili task'ı re-sync et veya REANALYZE öner.
      // actor?.send({ type: 'REANALYZE' });  // dikkat: çalışan ajanı iptal eder
    },
    onError: (err) => console.error('[jira-poller]', err),
  },
  { triggerStatus: 'In Progress', intervalMs: 60_000 },
);

export function startBoard(): void {
  poller.start();
}

export function stopBoard(): void {
  poller.stop();
  for (const actor of actors.values()) actor.stop();
}

// Dashboard event'lerini ilgili actor'a iletmek için:
export function sendToTask(issueKey: string, event: Parameters<Actor<typeof machine>['send']>[0]): void {
  actors.get(issueKey)?.send(event);
}
