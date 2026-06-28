// src/example.ts
// Orchestrator'ın nasıl kurulup sürüleceğini gösteren örnek.

import { createActor } from 'xstate';
import { createOrchestratorMachine } from './machine';
import type { AgentServices } from './agents';
import type { KanbanColumn } from './types';

// LocalTaskStore + dashboard push (ör. WebSocket). Gerçek implementasyon senin.
declare function persistColumn(issueKey: string, column: KanbanColumn): void;

// 1) Servisleri sağla. Gerçekte: Claude Agent SDK + agent-definitions + project-memory + Jira Connector.
const services: AgentServices = {
  runPo: async () => {
    throw new Error('TODO: PO ajanını Agent SDK ile bağla');
  },
  runDeveloper: async () => {
    throw new Error('TODO: Developer ajanını bağla');
  },
  runReviewer: async () => {
    throw new Error('TODO: Code Reviewer ajanını bağla');
  },
  applyJiraUat: async (_issueKey) => ({ jiraStatus: 'UAT' }),
  postJiraComment: async (_issueKey, _body) => {},
};

const machine = createOrchestratorMachine({ services });

const actor = createActor(machine, {
  input: { issueKey: 'PROJ-123', projectId: 'my-project', jiraStatus: 'In Progress' },
});

// 2) State = Kanban kolonu. Her değişimde dashboard + LocalTaskStore senkronu.
actor.subscribe((snapshot) => {
  const column = snapshot.value as KanbanColumn;
  persistColumn('PROJ-123', column);

  // Onay gereken durumda kullanıcıya öneri göster:
  if (column === 'readyForUat') {
    // dashboard: "Bu task UAT'ye alınmaya hazır — Jira'ya taşımak için onayla"
  }
});

actor.start();

// 3) Akış (eventler dashboard/Jira-connector tarafından tetiklenir):
actor.send({ type: 'START' });                       // backlog → analysis (PO otomatik koşar)

// PO eksik bilgi bulursa state otomatik 'waitingForUser' olur:
actor.send({ type: 'USER_RESPONDED', answers: ['Şu alan zorunlu olacak'] });

// Resting checkpoint'lerde kullanıcı raporu görüp ilerletir:
actor.send({ type: 'PROCEED' });                     // analysisCompleted → inDevelopment
actor.send({ type: 'PROCEED' });                     // developmentCompleted → inReview

// Reviewer 'changes_requested' dönerse state 'changesRequested' olur:
actor.send({ type: 'PROCEED' });                     // changesRequested → inDevelopment (döngü)
// ...temiz geçtiğinde:
actor.send({ type: 'PROCEED' });                     // reviewCompleted → readyForUat

// Onay kapıları:
actor.send({ type: 'APPROVE_JIRA_COMMENT', body: 'Analiz tamamlandı, geliştirmeye başlıyoruz.' });
actor.send({ type: 'APPROVE_JIRA_UAT' });            // gerçek Jira → UAT (applyJiraUat çağrılır)
actor.send({ type: 'MOVE_TO_DONE' });                // localDone
