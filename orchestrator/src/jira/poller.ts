// src/jira/poller.ts
// Bana atanmış taskları periyodik tarar, status geçişlerini tespit eder ve event yayar.
// MVP'de polling kullanılır; ileride webhook'a geçilebilir.

import type { JiraClient } from './client';
import type { JiraIssue } from './types';

export interface JiraPollerOptions {
  /** Bu status'a GEÇİŞ orchestrator'ı başlatır. Varsayılan: "In Progress". */
  triggerStatus?: string;
  /** Polling aralığı (ms). Varsayılan: 60.000. */
  intervalMs?: number;
  /** Ek JQL filtresi (ör. 'sprint in openSprints()'). */
  extraJql?: string;
  /**
   * İlk tarama bir "baseline"dır ve tetikleme yapmaz (başlangıçta zaten In Progress olan
   * taskları yeniden başlatmamak için). true verilirse ilk taramada da tetiklenir.
   */
  triggerOnExisting?: boolean;
}

export interface JiraPollerHandlers {
  /** status → triggerStatus geçişi: orchestrator START. */
  onTaskStarted?: (issue: JiraIssue) => void;
  /** İlk kez görülen task. */
  onNewTask?: (issue: JiraIssue) => void;
  /** updated alanı değişti (herhangi bir güncelleme). */
  onTaskUpdated?: (issue: JiraIssue) => void;
  onError?: (err: unknown) => void;
}

export class JiraPoller {
  private timer?: ReturnType<typeof setInterval>;
  private lastStatus = new Map<string, string>();
  private lastUpdated = new Map<string, string>();
  private primed = false;

  constructor(
    private readonly client: JiraClient,
    private readonly handlers: JiraPollerHandlers,
    private readonly opts: JiraPollerOptions = {},
  ) {}

  start(): void {
    void this.tick();                                   // hemen bir tarama
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs ?? 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    const trigger = (this.opts.triggerStatus ?? 'In Progress').toLowerCase();
    const allowTrigger = this.primed || this.opts.triggerOnExisting === true;

    try {
      const issues = await this.client.searchAssignedIssues(this.opts.extraJql);

      for (const issue of issues) {
        const prevStatus = this.lastStatus.get(issue.key);
        const prevUpdated = this.lastUpdated.get(issue.key);
        const isNew = prevStatus === undefined;

        if (isNew && allowTrigger) this.handlers.onNewTask?.(issue);

        const enteredTrigger =
          issue.status.toLowerCase() === trigger && prevStatus?.toLowerCase() !== trigger;
        if (enteredTrigger && allowTrigger) this.handlers.onTaskStarted?.(issue);

        if (!isNew && prevUpdated !== issue.updatedAt) this.handlers.onTaskUpdated?.(issue);

        this.lastStatus.set(issue.key, issue.status);
        this.lastUpdated.set(issue.key, issue.updatedAt);
      }

      this.primed = true;                               // ilk tarama baseline tamamlandı
    } catch (err) {
      this.handlers.onError?.(err);
    }
  }
}
