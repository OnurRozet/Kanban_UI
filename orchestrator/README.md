# Task Orchestrator (XState v5)

Task lifecycle'ını yöneten state machine. **State değeri = Kanban kolonu.** Ajanlar (PO,
Developer, Code Reviewer) `In X` state'lerinde invoke edilir; kritik işlemler (gerçek Jira'ya
yazma) yalnızca kullanıcı eventiyle tetiklenir.

## Dosyalar

| Dosya | İçerik |
|-------|--------|
| `src/types.ts` | Kolonlar, AgentResult (durum bloğunun TS karşılığı), context, eventler |
| `src/agents.ts` | Ajan actor'ları + `AgentServices` sözleşmesi (Agent SDK buraya bağlanır) |
| `src/machine.ts` | XState makinesi — asıl mantık |
| `src/example.ts` | Kurulum + subscription + event akışı örneği |
| `src/jira/` | **Jira Connector** — client (`/search/jql`), mapper (ADF→metin), poller (status tetikleme), config |
| `src/integration.ts` | Jira poller ↔ orchestrator bağlantısı + onay kapılı Jira yazma |
| `.env.example` | Jira kimlik bilgileri (kopyala → `.env`) |
| `orchestrator-flow.mermaid` | State diyagramı |

## Jira Connector

`src/jira/` Jira Cloud REST API v3 ile konuşur. Önemli: arama için **yeni** `/rest/api/3/search/jql`
endpoint'i kullanılır (eski `/rest/api/3/search` Jira Cloud'dan kaldırıldı), pagination
`nextPageToken` ile yapılır ve `fields` açıkça verilir. Kimlik bilgileri `.env`'den okunur,
token loglanmaz. Yazma işlemleri (status transition, yorum) sadece onay kapısından sonra çağrılır.

`JiraPoller` bana atanmış taskları periyodik tarar; bir task `triggerStatus`'a (varsayılan
"In Progress") **geçtiğinde** `onTaskStarted` ile orchestrator'ı başlatır. İlk tarama baseline'dır,
tetikleme yapmaz.

## Kurulum

```bash
npm install
```

## Tasarım kararları

**1. State = Kolon.** `snapshot.value` doğrudan kolon adı. Dashboard senkronu için tek satır:
```ts
actor.subscribe(s => persistColumn(issueKey, s.value as KanbanColumn));
```

**2. Onay kapısı yapısal.** Gerçek Jira'ya yazan tek state `awaitingJiraUpdate` ve oraya
**yalnızca** `APPROVE_JIRA_UAT` eventiyle girilebilir. Yani machine, kullanıcı onayı olmadan
Jira'yı değiştiremez — kural koda gömülü, ayrıca bir kontrol gerekmiyor.

**3. Reviewer döngüsü.** `inReview` → `changes_requested` → `changesRequested` → `PROCEED` →
tekrar `inDevelopment`.

**4. Ajan otomatik koşar + checkpoint.** `In X` state'ine girilince ajan invoke edilir;
çıktı `X Completed` resting state'inde durur. Kullanıcı raporu inceleyip `PROCEED` der.

## Kolon eşlemesi (spec → machine)

Spec'teki "Ready for Development / Ready for Review" kolonları `PROCEED` geçişine gömüldü;
machine'de `analysisCompleted`/`developmentCompleted` checkpoint'leri var. İstersen bu ara
kolonları ayrı resting state olarak ekleyebilirsin (örn. `readyForDevelopment: { on: { PROCEED:
'inDevelopment' } }`).

| Spec kolonu | Machine state |
|-------------|---------------|
| Jira Backlog | `jiraBacklog` |
| Waiting for User | `waitingForUser` |
| Analysis | `analysis` |
| Analysis Completed | `analysisCompleted` |
| Ready for Development | (`PROCEED` geçişi) |
| In Development | `inDevelopment` |
| Development Completed | `developmentCompleted` |
| Ready for Review | (`PROCEED` geçişi) |
| In Review | `inReview` |
| **Changes Requested** (yeni) | `changesRequested` |
| Review Completed | `reviewCompleted` |
| Ready for UAT | `readyForUat` |
| Local Done | `localDone` |
| — | `awaitingJiraUpdate`, `failed` (iç durumlar) |

## Tam otomatik mod

Checkpoint'leri kaldırıp ajanları arka arkaya koşturmak istersen, resting state'lerdeki
`on: { PROCEED: ... }` yerine `always: { target: ... }` kullan:

```ts
analysisCompleted: { always: { target: 'inDevelopment' } }
```

## Ajanları bağlama

`src/agents.ts` içindeki `AgentServices` arayüzünü doldur. Her `run*` fonksiyonu:

1. `agent-definitions/shared/global-rules.md` + ilgili `<rol>/SKILL.md` + `<rol>/rules.md` okur,
2. `project-memory/<projectId>/` çekirdek dosyalarını + ilgili task özetlerini yükler,
3. Claude Agent SDK ile ajanı çalıştırır (Developer/Reviewer için repo grep/read araçlarıyla),
4. Çıktıdaki YAML durum bloğunu parse edip `AgentResult` döndürür,
5. `AgentRun` + `AgentReport` kaydeder.

`applyJiraUat` ve `postJiraComment` ise Jira Connector'a gider ve **yalnızca** ilgili onay
eventinden sonra çağrılır.

## Notlar / sonraki adımlar

- `context.memoryUpdates` → çalışma sonunda `project-memory`'ye (decisions.md / pitfalls.md) işlenir.
- `context.agentRunIds` → audit zinciri (AgentRuns).
- Bu makine **tek bir task** içindir. Birden çok task için her issue başına bir actor spawn
  edersin (üst seviye bir "board" makinesi veya basit bir `Map<issueKey, actor>`).
