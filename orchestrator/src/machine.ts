// src/machine.ts
// Task lifecycle orchestrator (XState v5).
// State değeri = Kanban kolonu. Ajanlar invoke ile koşar, kritik işlemler kullanıcı eventine bağlı.

import { setup, assign, type ActorRefFrom } from 'xstate';
import { OrchestratorContext, OrchestratorEvent, MachineInput } from './types';
import { makeActors, type AgentServices } from './agents';

export interface CreateMachineDeps {
  services: AgentServices;
}

export const createOrchestratorMachine = ({ services }: CreateMachineDeps) =>
  setup({
    types: {
      context: {} as OrchestratorContext,
      events: {} as OrchestratorEvent,
      input: {} as MachineInput,
    },
    actors: makeActors(services),
    actions: {
      applyAnswers: assign({
        userAnswers: ({ context, event }) =>
          event.type === 'USER_RESPONDED'
            ? [...context.userAnswers, ...event.answers]
            : context.userAnswers,
      }),
      clearReports: assign({
        poReport: undefined,
        devReport: undefined,
        reviewReport: undefined,
        openQuestions: () => [],
        blockers: () => [],
        error: undefined,
        failedStage: undefined,
      }),
      // Onaylı Jira yorumu — yan etki, state değiştirmez. Hata yönetimi servis tarafında.
      postJiraComment: ({ context, event }) => {
        if (event.type === 'APPROVE_JIRA_COMMENT') {
          void services.postJiraComment(context.issueKey, event.body);
        }
      },
    },
    guards: {
      retryAnalysis: ({ context }) => context.failedStage === 'analysis',
      retryDevelopment: ({ context }) => context.failedStage === 'inDevelopment',
      retryReview: ({ context }) => context.failedStage === 'inReview',
      retryJira: ({ context }) => context.failedStage === 'awaitingJiraUpdate',
    },
  }).createMachine({
    id: 'taskOrchestrator',
    initial: 'jiraBacklog',
    context: ({ input }) => ({
      issueKey: input.issueKey,
      projectId: input.projectId,
      jiraStatus: input.jiraStatus,
      openQuestions: [],
      userAnswers: [],
      blockers: [],
      riskLevel: null,
      memoryUpdates: [],
      agentRunIds: [],
    }),

    // Her state'te geçerli kullanıcı kontrolleri (çalışan ajan varsa exit'te otomatik iptal olur).
    on: {
      REANALYZE: { target: '.analysis', actions: 'clearReports' },
      APPROVE_JIRA_COMMENT: { actions: 'postJiraComment' },
      CANCEL: { target: '.jiraBacklog', actions: 'clearReports' },
    },

    states: {
      jiraBacklog: {
        on: { START: 'analysis' },
      },

      // --- PO / Analist ---
      analysis: {
        invoke: {
          src: 'runPoAgent',
          input: ({ context }) => ({
            issueKey: context.issueKey,
            projectId: context.projectId,
            userAnswers: context.userAnswers,
          }),
          onDone: [
            {
              // Eksik bilgi → kullanıcıya sor
              guard: ({ event }) => event.output.status === 'needs_input',
              target: 'waitingForUser',
              actions: assign({
                poReport: ({ event }) => event.output.report,
                openQuestions: ({ event }) => event.output.openQuestions ?? [],
                riskLevel: ({ event }) => event.output.riskLevel ?? null,
                memoryUpdates: ({ context, event }) => [
                  ...context.memoryUpdates,
                  ...(event.output.memoryUpdates ?? []),
                ],
                agentRunIds: ({ context, event }) => [...context.agentRunIds, event.output.report.runId],
              }),
            },
            {
              // Analiz tamam
              target: 'analysisCompleted',
              actions: assign({
                poReport: ({ event }) => event.output.report,
                openQuestions: () => [],
                riskLevel: ({ event }) => event.output.riskLevel ?? null,
                effortEstimate: ({ event }) => event.output.effortEstimate,
                memoryUpdates: ({ context, event }) => [
                  ...context.memoryUpdates,
                  ...(event.output.memoryUpdates ?? []),
                ],
                agentRunIds: ({ context, event }) => [...context.agentRunIds, event.output.report.runId],
              }),
            },
          ],
          onError: {
            target: 'failed',
            actions: assign({ failedStage: () => 'analysis', error: ({ event }) => String(event.error) }),
          },
        },
      },

      waitingForUser: {
        on: { USER_RESPONDED: { target: 'analysis', actions: 'applyAnswers' } },
      },

      // PO çıktısı incelenir, kullanıcı geliştirmeyi başlatır.
      analysisCompleted: {
        on: { PROCEED: 'inDevelopment' },
      },

      // --- Developer ---
      inDevelopment: {
        invoke: {
          src: 'runDeveloperAgent',
          input: ({ context }) => ({
            issueKey: context.issueKey,
            projectId: context.projectId,
            poReport: context.poReport?.markdown,
            userAnswers: context.userAnswers,
          }),
          onDone: {
            target: 'developmentCompleted',
            actions: assign({
              devReport: ({ event }) => event.output.report,
              riskLevel: ({ event }) => event.output.riskLevel ?? null,
              memoryUpdates: ({ context, event }) => [
                ...context.memoryUpdates,
                ...(event.output.memoryUpdates ?? []),
              ],
              agentRunIds: ({ context, event }) => [...context.agentRunIds, event.output.report.runId],
            }),
          },
          onError: {
            target: 'failed',
            actions: assign({ failedStage: () => 'inDevelopment', error: ({ event }) => String(event.error) }),
          },
        },
      },

      developmentCompleted: {
        on: { PROCEED: 'inReview' },
      },

      // --- Code Reviewer ---
      inReview: {
        invoke: {
          src: 'runReviewerAgent',
          input: ({ context }) => ({
            issueKey: context.issueKey,
            projectId: context.projectId,
            poReport: context.poReport?.markdown,
            devReport: context.devReport?.markdown,
          }),
          onDone: [
            {
              // Bloker/major bulgu → developer'a geri döngü
              guard: ({ event }) => event.output.status === 'changes_requested',
              target: 'changesRequested',
              actions: assign({
                reviewReport: ({ event }) => event.output.report,
                blockers: ({ event }) => event.output.blockers ?? [],
                agentRunIds: ({ context, event }) => [...context.agentRunIds, event.output.report.runId],
              }),
            },
            {
              // Temiz → UAT'ye hazır
              target: 'reviewCompleted',
              actions: assign({
                reviewReport: ({ event }) => event.output.report,
                blockers: () => [],
                agentRunIds: ({ context, event }) => [...context.agentRunIds, event.output.report.runId],
              }),
            },
          ],
          onError: {
            target: 'failed',
            actions: assign({ failedStage: () => 'inReview', error: ({ event }) => String(event.error) }),
          },
        },
      },

      // Reviewer değişiklik istedi → PROCEED ile tekrar developer'a
      changesRequested: {
        on: { PROCEED: 'inDevelopment' },
      },

      reviewCompleted: {
        on: { PROCEED: 'readyForUat' },
      },

      // --- Onay kapısı ---
      // Gerçek Jira'ya yazma SADECE buradan geçer. APPROVE_JIRA_UAT olmadan awaitingJiraUpdate'e girilemez.
      readyForUat: {
        on: {
          APPROVE_JIRA_UAT: 'awaitingJiraUpdate',
          MOVE_TO_DONE: 'localDone',
        },
      },

      awaitingJiraUpdate: {
        invoke: {
          src: 'applyJiraUpdate',
          input: ({ context }) => ({ issueKey: context.issueKey }),
          onDone: {
            target: 'readyForUat',
            actions: assign({ jiraStatus: ({ event }) => event.output.jiraStatus }),
          },
          onError: {
            target: 'failed',
            actions: assign({ failedStage: () => 'awaitingJiraUpdate', error: ({ event }) => String(event.error) }),
          },
        },
      },

      localDone: {
        // Kullanıcı lokal olarak kapattı. Gerekirse REANALYZE (top-level) ile yeniden açılabilir.
      },

      failed: {
        on: {
          RETRY: [
            { guard: 'retryAnalysis', target: 'analysis' },
            { guard: 'retryDevelopment', target: 'inDevelopment' },
            { guard: 'retryReview', target: 'inReview' },
            { guard: 'retryJira', target: 'awaitingJiraUpdate' },
          ],
        },
      },
    },
  });

export type OrchestratorActor = ActorRefFrom<ReturnType<typeof createOrchestratorMachine>>;
