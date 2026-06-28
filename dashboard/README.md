# Dashboard (akış · task cockpit)

Lokal Kanban dashboard'un çalışan frontend'i. Tasklarını PO / Developer / Code Reviewer
ajanları üzerinden yönetir. Kolonlar `orchestrator` state machine'iyle birebir aynıdır.

## Durum

- **Ajanlar gerçek:** PO / Developer / Reviewer, canlı modelle (Anthropic API) rol
  tanımlarına göre gerçek rapor üretir.
- **Jira mock:** Şimdilik örnek tasklarla çalışır + elle task ekleyebilirsin. Gerçek Jira'yı
  bağlamak için `orchestrator/src/jira` connector'ına token girilir; bu dosya
  `searchAssignedIssues` çıktısını aynı task modeline map eder.

## Akış (state machine ile eşleşme)

```
jiraBacklog → analysis(PO) → analysisCompleted → inDevelopment(DEV)
  → developmentCompleted → inReview(REV) → reviewCompleted → readyForUat → localDone
                                         ↘ changesRequested → inDevelopment (döngü)
analysis ↘ waitingForUser → analysis (cevapla & devam)
```

Onay kapıları: "Jira'da UAT'ye taşı" ve "Jira'ya yorum" yalnızca kullanıcı tıklayınca çalışır.

## Çalıştırma

Bu bir tek-dosya React bileşeni (`App.jsx`). Vite + React projesine `src/App.jsx` olarak
koyup çalıştırabilirsin:

```bash
npm create vite@latest akis-dashboard -- --template react
# App.jsx'i src/ içine kopyala, sonra:
npm install lucide-react
npm run dev
```

> Not: Tek dosyada Anthropic API'ye doğrudan istek atılır. Üretimde API anahtarını tarayıcıya
> koyma — çağrıyı kendi backend'in (orchestrator AgentServices) üzerinden proxy'le.
