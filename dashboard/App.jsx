import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  Plus, X, ArrowRight, Check, AlertTriangle, Loader2, RotateCcw,
  MessageSquarePlus, ExternalLink, ChevronDown, ChevronRight, Inbox, CornerUpLeft,
} from "lucide-react";

/* ----------------------------------------------------------------------------
   akış · task cockpit
   Jira tasklarını üç AI ajanı (PO / Developer / Code Reviewer) üzerinden yöneten
   lokal Kanban. Ajanlar canlı modelle gerçek rapor üretir. Jira tarafı şimdilik mock.
---------------------------------------------------------------------------- */

const AGENTS = {
  po:            { label: "PO / Analist",   short: "PO",  color: "#6366f1" },
  developer:     { label: "Developer",      short: "DEV", color: "#f59e0b" },
  code_reviewer: { label: "Code Reviewer",  short: "REV", color: "#0d9488" },
};

const DONE = "#10b981", BLOCK = "#f43f5e", WAIT = "#a855f7", IDLE = "#94a3b8";

// Kolon sırası = state machine state'leri. active:true olanlarda ajan çalışır.
const COLUMNS = [
  { id: "jiraBacklog",          label: "Jira Backlog",        tone: IDLE },
  { id: "analysis",             label: "Analiz",              tone: AGENTS.po.color, agent: "po", active: true },
  { id: "waitingForUser",       label: "Bilgi Bekliyor",      tone: WAIT },
  { id: "analysisCompleted",    label: "Analiz Tamam",        tone: AGENTS.po.color },
  { id: "inDevelopment",        label: "Geliştirmede",        tone: AGENTS.developer.color, agent: "developer", active: true },
  { id: "developmentCompleted", label: "Geliştirme Tamam",    tone: AGENTS.developer.color },
  { id: "inReview",             label: "Review'da",           tone: AGENTS.code_reviewer.color, agent: "code_reviewer", active: true },
  { id: "changesRequested",     label: "Değişiklik İstendi",  tone: BLOCK },
  { id: "reviewCompleted",      label: "Review Tamam",        tone: AGENTS.code_reviewer.color },
  { id: "readyForUat",          label: "UAT'ye Hazır",        tone: DONE },
  { id: "localDone",            label: "Tamamlandı",          tone: DONE },
];
const COL = Object.fromEntries(COLUMNS.map((c) => [c.id, c]));

const RISK = {
  low:    { label: "düşük", color: "#10b981" },
  medium: { label: "orta",  color: "#f59e0b" },
  high:   { label: "yüksek", color: "#f43f5e" },
};

const nowStr = () =>
  new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });

const newTaskBase = (over) => ({
  responsibleAgent: null, riskLevel: null, effortEstimate: null,
  openQuestions: [], blockers: [],
  poReport: null, devReport: null, reviewReport: null,
  memoryUpdates: [],
  running: false, error: null,
  lastAction: "Jira'dan içe alındı", lastSyncAt: nowStr(), jiraUrl: "#",
  ...over,
});

const INITIAL = [
  newTaskBase({
    key: "PROJ-101", summary: "Profil sayfasına avatar yükleme",
    description:
      "Kullanıcılar profil sayfasından avatar yükleyebilmeli. Desteklenen formatlar JPG/PNG, " +
      "maksimum 2MB. Yükleme sonrası anlık önizleme gösterilmeli. Eski avatar otomatik silinmeli.",
    issueType: "Story", priority: "High", projectKey: "PROJ", projectName: "Müşteri Portalı",
    jiraStatus: "To Do", column: "jiraBacklog",
  }),
  newTaskBase({
    key: "PROJ-102", summary: "Login sonrası yanlış yönlendirme",
    description:
      "Bazı kullanıcılar login olduktan sonra dashboard yerine 404 sayfasına yönleniyor. " +
      "Sorun özellikle 'beni hatırla' işaretliyken ve oturum süresi dolmuşken oluşuyor.",
    issueType: "Bug", priority: "Highest", projectKey: "PROJ", projectName: "Müşteri Portalı",
    jiraStatus: "To Do", column: "jiraBacklog",
  }),
  newTaskBase({
    key: "PROJ-103", summary: "Sipariş listesi API'sinde sayfalama",
    description:
      "Sipariş listesi endpoint'i tüm kayıtları tek seferde dönüyor ve büyük hesaplarda çok yavaş. " +
      "Sayfalama (cursor tabanlı tercih edilir) ve makul bir varsayılan limit eklenmeli.",
    issueType: "Task", priority: "Medium", projectKey: "PROJ", projectName: "Müşteri Portalı",
    jiraStatus: "To Do", column: "jiraBacklog",
  }),
];

/* ----------------------------- AI ajan çağrısı ----------------------------- */

// System prompt'lar agents_rules_skills/agent-definitions/<rol>/SKILL.md + rules.md içeriğini
// yansıtır. Frontend doğrudan API çağrısı yaptığından dosyalar buraya gömülüdür;
// orchestrator katmanı bu prompt'ları dosyadan dinamik olarak yükler.

const SYSTEM_PROMPTS = {
  po: `Sen kıdemli bir PO / Analist'sin. Görevin şu agent-definitions kurallarına uymaktır:

ROLLER & KURALLAR:
- Gerçekten kritik bilgi eksikse status="needs_input" ver, openQuestions listele. Tahmin etme.
- Proje daha önce analiz edildiyse sıfırdan analiz yapma; mevcut bağlamı kullan.
- Kapsam dışı maddeleri açıkça yaz (scope creep önleme).
- Varsayımları "Varsayım:" etiketi ile işaretle.
- Efor tahmini: aralık + güven düzeyi (ör. "M — orta güven").
- Kabul kriterlerini Given-When-Then formatında yaz; doğrulanabilir olmalı.

ÇIKTI: Aşağıdaki bölümleri içeren markdown rapor üret:
## Task Özeti
## İş İhtiyacı
## Kullanıcı Beklentisi
## İşlevsel Kapsam (kapsam içi + kapsam dışı)
## Kabul Kriterleri (Given-When-Then maddeler)
## Açık Sorular
## Riskler (somut, "risk var" değil)
## Bağımlılıklar
## Geliştirme Önerisi (üst düzey)
## Varsayımlar`,

  developer: `Sen kıdemli bir Developer'sın. Görevin şu agent-definitions kurallarına uymaktır:

ROLLER & KURALLAR:
- PO analizini alıp teknik çözüm PLANI üret. Kod uygulama — yalnızca plan/diff önerisi.
- Mevcut proje mimarisini ve standartlarını takip et; yeni pattern icat etme.
- Dosya referanslarını gerçek yol + satır aralığı ile ver (tahmin etme).
- Breaking change, güvenlik etkisi, performans etkisini açıkça işaretle.
- Tüm kabul kriterlerinin çözümde karşılandığını doğrula; karşılanmayanları belirt.
- main/production branch'e doğrudan değişiklik önerme; feature branch öner.

ÇIKTI: Aşağıdaki bölümleri içeren markdown rapor üret:
## Çözüm Yaklaşımı
## Etkilenecek Dosyalar (yol + satır aralığı)
## Kod Değişiklik Planı (diff formatında öneri, uygulanmaz)
## Veritabanı Etkisi / Migration Planı
## API Etkisi / API Notları
## Geliştirme Adımları (sıralı)
## Dikkat Edilecekler (breaking changes, performans, güvenlik)
## Olası Hata Senaryoları`,

  code_reviewer: `Sen kıdemli bir Code Reviewer'sın. Görevin şu agent-definitions kurallarına uymaktır:

ROLLER & KURALLAR:
- Developer planını kabul kriterlerine ve mühendislik pratiklerine göre incele.
- Her bulgu için: Severity (Blocker/Major/Minor/Nit) + konum (dosya:satır) + açıklama + öneri.
- Her kabul kriterini tek tek işaretle (karşılandı / kısmen / karşılanmadı).
- Blocker veya Major varsa status="changes_requested", yoksa "completed".
- Güvenlik kontrolü: input validation, authz, injection, sır sızıntısı.
- Regresyon riskini spesifik modül adıyla belirt.
- Blocker varken "Approve" yazamazsın — tutarlı ol.
- Test senaryosu YAZMA; eksik test varsa bunu bir bulgu olarak işaretle.

ÇIKTI: Aşağıdaki bölümleri içeren markdown rapor üret:
## Kabul Kriteri Kontrolü (her kriter: ✅ Karşılandı / ⚠️ Kısmen / ❌ Karşılanmadı)
## Bulgular (Severity — Konum — Açıklama — Önerilen Düzeltme)
## Regresyon Riski (spesifik modüller)
## Genel Karar: Approve veya Changes Requested
## UAT Uygunluk Değerlendirmesi`,
};

// skillContent: disk'teki SKILL.md + rules.md + global-rules.md (birleşik). Yoksa SYSTEM_PROMPTS fallback.
// projectTree: proje dizin ağacı (orchestrator /api/project/:key/tree'den gelir). Varsa prompt'a eklenir.
// projectFiles: { path, content, lines }[] (developer) veya { gitDiff, branch, stats } (reviewer)
function buildPrompt(role, task, answers, skillContent, projectTree, projectFiles) {
  const sysPrompt = skillContent || SYSTEM_PROMPTS[role] || "";

  const taskCtx =
    `=== TASK BAĞLAMI ===\n` +
    `Issue: [${task.key}] ${task.summary}\n` +
    `Açıklama: ${task.description}\n` +
    `Tip: ${task.issueType} | Öncelik: ${task.priority} | Proje: ${task.projectName}\n` +
    (answers && answers.length
      ? `Kullanıcının ek cevapları: ${answers.join(" | ")}\n`
      : "");

  const META = {
    po: `{"status":"completed|needs_input","riskLevel":"low|medium|high","effortEstimate":"S|M|L (güven: düşük|orta|yüksek)","openQuestions":["SADECE gerçekten kritik eksikler — bilgi tamamsa boş liste"],"suggestedNextColumn":"Ready for Development|Waiting for User","memoryUpdates":[]}`,
    developer: `{"status":"completed","riskLevel":"low|medium|high","branchType":"feature|bugfix","commitMessage":"<conventional commit: tip(YODA-XXXX): kısa açıklama>","memoryUpdates":[]}`,
    code_reviewer: `{"status":"completed|changes_requested","blockers":["Blocker/Major bulgular — yoksa boş liste"],"suggestedNextColumn":"Ready for UAT|In Development","memoryUpdates":[]}`,
  };

  const projectCtx = projectTree
    ? `\n=== PROJE YAPISI (${task.projectName}) ===\n${projectTree}\n`
    : "";

  const projectFilesCtx = projectFiles?.length
    ? `\n=== İLGİLİ KAYNAK DOSYALAR ===\n` +
      projectFiles.map((f) => `\n--- ${f.path} (${f.lines} satır) ---\n${f.content}`).join("\n") + "\n"
    : "";

  if (role === "po") {
    const instruction =
      `\nSADECE şu formatta yanıt ver — başka hiçbir metin ekleme:\n` +
      `<JSON>\n${META.po}\n</JSON>\n` +
      `<REPORT>\n(## Task Özeti, ## İş İhtiyacı, ## Kullanıcı Beklentisi, ## İşlevsel Kapsam, ` +
      `## Kabul Kriterleri Given-When-Then, ## Açık Sorular, ## Riskler, ## Bağımlılıklar, ` +
      `## Geliştirme Önerisi, ## Varsayımlar bölümlerini içeren Türkçe markdown)\n</REPORT>`;
    return sysPrompt + "\n\n" + taskCtx + projectCtx + instruction;
  }

  if (role === "developer") {
    const instruction =
      `\nSADECE şu formatta yanıt ver — başka hiçbir metin ekleme:\n` +
      `<JSON>\n${META.developer}\n</JSON>\n` +
      `<PLAN>\n(## Çözüm Yaklaşımı, ## Yapılan Değişiklikler, ## Dikkat Edilecekler, ` +
      `## Test Senaryoları bölümlerini içeren Türkçe markdown)\n</PLAN>\n` +
      `<CHANGES>\n` +
      `(Değiştirdiğin/oluşturduğun her dosya için şu bloğu kullan — dosyanın TAM içeriğini yaz:\n` +
      `<FILE path="göreli/yol/dosya.cs">\n...tam dosya içeriği...\n</FILE>)\n` +
      `</CHANGES>`;
    return (
      sysPrompt + "\n\n" +
      taskCtx + projectCtx + projectFilesCtx +
      `\n=== PO ANALİZİ ===\n${task.poReport || "(henüz yok)"}\n` +
      instruction
    );
  }

  // code_reviewer — diff + plan ile çalışır
  const instruction =
    `\nSADECE şu formatta yanıt ver — başka hiçbir metin ekleme:\n` +
    `<JSON>\n${META.code_reviewer}\n</JSON>\n` +
    `<REPORT>\n(## Kabul Kriteri Kontrolü ✅/⚠️/❌, ## Bulgular Severity+Konum+Açıklama+Öneri, ` +
    `## Regresyon Riski, ## Genel Karar, ## UAT Uygunluk Değerlendirmesi bölümlerini içeren Türkçe markdown)\n</REPORT>`;
  return (
    sysPrompt + "\n\n" +
    taskCtx +
    `\n=== PO ANALİZİ ===\n${task.poReport || "(henüz yok)"}\n` +
    `\n=== DEVELOPER PLANI ===\n${task.devReport || "(henüz yok)"}\n` +
    (projectFiles?.gitDiff ? `\n=== GIT DIFF (main..HEAD) ===\n${projectFiles.gitDiff}\n` : "") +
    instruction
  );
}

function buildSkillContent(role, skills) {
  const s = skills?.[role];
  if (!s?.skill) return null;
  return [s.global, s.skill, s.rules].filter(Boolean).join('\n\n---\n\n');
}

function parseFileChanges(raw) {
  const files = [];
  const fileRegex = /<FILE\s+path="([^"]+)">([\s\S]*?)<\/FILE>/gi;
  let m;
  while ((m = fileRegex.exec(raw)) !== null) {
    files.push({ path: m[1].trim(), content: m[2].trim() });
  }
  return files;
}

function parseAgentJson(text) {
  const raw = text || "";

  const jsonTag    = raw.match(/<JSON>\s*([\s\S]*?)\s*<\/JSON>/i);
  const reportTag  = raw.match(/<REPORT>\s*([\s\S]*?)\s*<\/REPORT>/i);
  const planTag    = raw.match(/<PLAN>\s*([\s\S]*?)\s*<\/PLAN>/i);
  const changesTag = raw.match(/<CHANGES>\s*([\s\S]*?)\s*<\/CHANGES>/i);

  if (jsonTag) {
    try {
      const meta = JSON.parse(jsonTag[1].trim());

      // Developer: <PLAN> → report, <CHANGES> → fileChanges
      if (planTag) meta.report = planTag[1].trim();
      if (changesTag) meta.fileChanges = parseFileChanges(changesTag[1]);

      // PO / Reviewer: <REPORT>
      if (reportTag) meta.report = reportTag[1].trim();

      // <REPORT> ve <PLAN> yoksa </JSON>'dan sonrasını al
      if (!meta.report) {
        const closeIdx = raw.search(/<\/JSON>/i);
        const afterJson = closeIdx >= 0 ? raw.slice(closeIdx + 7).trim() : "";
        if (afterJson) meta.report = afterJson;
      }
      return meta;
    } catch (_) { /* fall through */ }
  }

  // İkincil: gömülü JSON (eski format / fallback)
  let t = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s >= 0 && e > s) {
    try { return JSON.parse(t.slice(s, e + 1)); } catch (_) { /* fall through */ }
  }

  // Son çare: regex ile temel alanları çıkar
  const status      = raw.match(/"status"\s*:\s*"([^"]+)"/)?.[1] ?? "completed";
  const riskLevel   = raw.match(/"riskLevel"\s*:\s*"([^"]+)"/)?.[1] ?? "medium";
  const effort      = raw.match(/"effortEstimate"\s*:\s*"([^"]+)"/)?.[1] ?? null;
  return {
    status, riskLevel, effortEstimate: effort,
    openQuestions: [], blockers: [],
    report: reportTag?.[1]?.trim() ?? raw,
    _parseWarn: true,
  };
}

// Chat mesajını okunaklı, yapılandırılmış formatta üretir
function formatAgentMsg(role, r) {
  const STATUS_MAP = {
    completed:         { icon: "✅", label: "Tamamlandı" },
    needs_input:       { icon: "⚠️", label: "Bilgi eksik — yanıt bekleniyor" },
    changes_requested: { icon: "❌", label: "Değişiklik istendi" },
  };
  const st = STATUS_MAP[r.status] || { icon: "✅", label: r.status ?? "Tamamlandı" };
  const lines = [`${st.icon} **${AGENTS[role].label} — ${st.label}**`];

  if (role === "po") {
    const riskLabel = RISK[r.riskLevel]?.label;
    if (riskLabel || r.effortEstimate) {
      lines.push(`Risk: **${riskLabel || "—"}** | Efor: **${r.effortEstimate || "—"}**`);
    }
    if ((r.openQuestions || []).length > 0) {
      lines.push(`\nEksik bilgiler (drawer'dan yanıtlayabilirsin):`);
      r.openQuestions.slice(0, 3).forEach((q) => lines.push(`- ${q}`));
      if (r.openQuestions.length > 3) {
        lines.push(`- _…ve ${r.openQuestions.length - 3} soru daha_`);
      }
    } else {
      lines.push(`\nAnaliz raporu hazırlandı. Geliştirmeye geçebilirsin.`);
    }
  }

  if (role === "developer") {
    const riskLabel = RISK[r.riskLevel]?.label;
    if (riskLabel) lines.push(`Risk: **${riskLabel}**`);
    lines.push(`\nTeknik plan hazır. Review'a geçebilirsin.`);
  }

  if (role === "code_reviewer") {
    const bl = r.blockers || [];
    if (bl.length > 0) {
      lines.push(`\n**${bl.length} blocker bulundu:**`);
      bl.slice(0, 3).forEach((b) => lines.push(`- ${b}`));
      if (bl.length > 3) lines.push(`- _…ve ${bl.length - 3} tane daha_`);
    } else {
      lines.push(`\nBlocker yok. UAT'ye hazır.`);
    }
  }

  if (r._parseWarn) {
    lines.push(`\n_⚠ Rapor formatı kısmen ayrıştırıldı — drawer'da tam içeriği görebilirsin._`);
  }

  return lines.join("\n");
}

async function callAgent(role, task, answers, skillContent, projectTree, projectFiles) {
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("VITE_ANTHROPIC_API_KEY eksik — .env dosyasını kontrol et");

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-6",
      max_tokens: role === "developer" ? 8000 : 4000,
      messages: [{ role: "user", content: buildPrompt(role, task, answers, skillContent, projectTree, projectFiles) }],
    }),
  });
  if (!res.ok) throw new Error("Model API " + res.status);
  const data = await res.json();
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  return parseAgentJson(text);
}

/* ------------------------------ markdown mini ------------------------------ */

function inline(s) {
  return s.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith("**") && p.endsWith("**")
      ? <strong key={i}>{p.slice(2, -2)}</strong>
      : <React.Fragment key={i}>{p}</React.Fragment>
  );
}
function MD({ text }) {
  const lines = (text || "").split("\n");
  const out = []; let list = null;
  const flush = () => { if (list) { out.push(<ul key={"u" + out.length} className="md-ul">{list}</ul>); list = null; } };
  lines.forEach((raw, i) => {
    const line = raw.replace(/\s+$/, "");
    if (/^#{1,3}\s+/.test(line)) { flush(); out.push(<h4 key={i} className="md-h">{inline(line.replace(/^#{1,3}\s+/, ""))}</h4>); }
    else if (/^[-*]\s+/.test(line)) { (list = list || []).push(<li key={i}>{inline(line.replace(/^[-*]\s+/, ""))}</li>); }
    else if (line.trim() === "") { flush(); }
    else { flush(); out.push(<p key={i} className="md-p">{inline(line)}</p>); }
  });
  flush();
  return <div className="md">{out}</div>;
}

/* --------------------------------- bits ----------------------------------- */

function Spinner({ size = 14 }) { return <Loader2 size={size} className="spin" />; }

function AgentChip({ role, small }) {
  if (!role) return null;
  const a = AGENTS[role];
  return (
    <span className="chip mono" style={{ color: a.color, borderColor: a.color + "44", background: a.color + "12", fontSize: small ? 10 : 11 }}>
      {a.short}
    </span>
  );
}

function RiskDot({ level }) {
  if (!level || !RISK[level]) return null;
  const r = RISK[level];
  return <span className="riskdot" title={"Risk: " + r.label} style={{ background: r.color }} />;
}

const PRIORITY_COLORS = {
  Highest: "#f43f5e", High: "#f97316", Medium: "#f59e0b",
  Low: "#6366f1", Lowest: "#94a3b8",
};

function epicColor(name) {
  if (!name) return "#94a3b8";
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  const hue = h % 360;
  return `hsl(${hue},65%,45%)`;
}

function Avatar({ name }) {
  if (!name) return null;
  const initials = name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const color = epicColor(name);
  return (
    <span className="avatar" style={{ background: color }} title={name}>{initials}</span>
  );
}

/* -------------------------- comment display -------------------------------- */

function formatCommentDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('tr-TR', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  } catch { return iso; }
}

function BodyWithMentions({ text, users }) {
  if (!text) return null;
  const usersArr = users || [];
  if (usersArr.length === 0) return <>{text}</>;
  const escaped = [...usersArr]
    .sort((a, b) => b.displayName.length - a.displayName.length)
    .map((u) => u.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`@(${escaped.join('|')})`, 'g');
  const parts = [];
  let last = 0, m;
  regex.lastIndex = 0;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push({ t: 'text', v: text.slice(last, m.index) });
    parts.push({ t: 'mention', v: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ t: 'text', v: text.slice(last) });
  if (parts.length === 0) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        p.t === 'mention'
          ? <span key={i} className="mention-tag">{p.v}</span>
          : <React.Fragment key={i}>{p.v}</React.Fragment>
      )}
    </>
  );
}

function CommentItem({ c, users }) {
  const lines = (c.body || '').split('\n').filter((l, i, a) => !(l.trim() === '' && i === a.length - 1));
  return (
    <div className="jira-comment">
      <div className="jira-comment-head">
        <Avatar name={c.author} />
        <span className="jira-comment-author">{c.author}</span>
        <span className="jira-comment-date">{formatCommentDate(c.createdAt)}</span>
      </div>
      <div className="jira-comment-body">
        {lines.map((line, i) => (
          <p key={i} className="jira-comment-line">
            <BodyWithMentions text={line || ' '} users={users} />
          </p>
        ))}
      </div>
    </div>
  );
}

/* ----------------------------- mention input ------------------------------ */

function MentionInput({ value, onChange, users, placeholder }) {
  const [showPicker, setShowPicker] = useState(false);
  const [query, setQuery] = useState("");
  const [mentionStart, setMentionStart] = useState(-1);
  const ref = useRef(null);

  const filtered = (users || [])
    .filter((u) => u.displayName.toLowerCase().includes(query.toLowerCase()))
    .slice(0, 6);

  const handleChange = (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart;
    const textBefore = val.slice(0, pos);
    const atIdx = textBefore.lastIndexOf("@");
    if (atIdx >= 0) {
      const afterAt = textBefore.slice(atIdx + 1);
      if (!/[\s\n]/.test(afterAt)) {
        setQuery(afterAt);
        setMentionStart(atIdx);
        setShowPicker(true);
      } else {
        setShowPicker(false);
      }
    } else {
      setShowPicker(false);
    }
    onChange(val);
  };

  const selectUser = (user) => {
    const before = value.slice(0, mentionStart);
    const afterQuery = value.slice(mentionStart + 1 + query.length);
    const inserted = `@${user.displayName} `;
    onChange(before + inserted + afterQuery);
    setShowPicker(false);
    setTimeout(() => {
      const el = ref.current;
      if (el) {
        const pos = before.length + inserted.length;
        el.selectionStart = pos;
        el.selectionEnd = pos;
        el.focus();
      }
    }, 0);
  };

  return (
    <div style={{ position: "relative" }}>
      <textarea
        ref={ref}
        className="ta"
        rows={2}
        value={value}
        onChange={handleChange}
        onKeyDown={(e) => { if (e.key === "Escape") setShowPicker(false); }}
        onBlur={() => setTimeout(() => setShowPicker(false), 150)}
        placeholder={placeholder}
        style={{ resize: "none" }}
      />
      {showPicker && filtered.length > 0 && (
        <div className="mention-picker">
          {filtered.map((u) => (
            <button key={u.accountId} className="mention-item"
              onMouseDown={(e) => { e.preventDefault(); selectUser(u); }}>
              <Avatar name={u.displayName} />
              <span>{u.displayName}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* --------------------------------- card ----------------------------------- */

function Card({ task, onOpen, onDragStart, onDragEnd, isDragging }) {
  const col = COL[task.column];
  const stripe = task.running
    ? (AGENTS[col.agent]?.color || col.tone)
    : (AGENTS[task.responsibleAgent]?.color || col.tone);
  const epicLabel = task.epicName || task.epicKey;
  const priorityColor = PRIORITY_COLORS[task.priority] || "#94a3b8";

  return (
    <div
      className={"card" + (isDragging ? " dragging" : "") + (task.running ? " running" : "")}
      role="button"
      tabIndex={0}
      onClick={() => onOpen(task.key)}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(task.key); } }}
      style={{ "--stripe": stripe, "--agent-color": stripe }}
      draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; onDragStart(); }}
      onDragEnd={onDragEnd}
    >
      {epicLabel && (
        <div className="card-epic">
          <span className="epic-badge" style={{ background: epicColor(epicLabel) + "22", color: epicColor(epicLabel), borderColor: epicColor(epicLabel) + "55" }}>
            {epicLabel}
          </span>
        </div>
      )}

      <div className="card-title">{task.summary}</div>

      {task.sprint && (
        <div className="card-sprint">{task.sprint}</div>
      )}

      {task.running && (
        <div className="card-running">
          <span className="wave-dots">
            <span style={{ background: stripe }} />
            <span style={{ background: stripe }} />
            <span style={{ background: stripe }} />
          </span>
          <span style={{ color: stripe }}>{AGENTS[col.agent]?.label}</span>
          <span className="running-label"> analiz ediyor</span>
        </div>
      )}
      {task.error && <div className="card-err">{task.error}</div>}

      <div className="card-foot">
        <div className="card-foot-l">
          <span className="mono key">{task.key}</span>
          {task.openQuestions?.length > 0 && <AlertTriangle size={12} color={WAIT} />}
          {task.blockers?.length > 0 && <AlertTriangle size={12} color={BLOCK} />}
          <RiskDot level={task.riskLevel} />
        </div>
        <div className="card-foot-r">
          {task.storyPoints != null && (
            <span className="sp-badge">{task.storyPoints}</span>
          )}
          {task.effortEstimate && !task.storyPoints && (
            <span className="sp-badge">{task.effortEstimate}</span>
          )}
          <span className="priority-dot" style={{ background: priorityColor }} title={task.priority} />
          {task.responsibleAgent
            ? <AgentChip role={task.responsibleAgent} small />
            : <Avatar name={task.assignee} />}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------- column ---------------------------------- */

function Column({ col, tasks, onOpen, isDragOver, onDragOver, onDragLeave, onDrop, onCardDragStart, onCardDragEnd, draggingKey }) {
  return (
    <div
      className={"col" + (isDragOver ? " drag-over" : "")}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="col-head">
        <span className="col-dot" style={{ background: col.tone }} />
        <span className="col-name">{col.label}</span>
        <span className="col-count">{tasks.length}</span>
      </div>
      <div className="col-body">
        {tasks.length === 0
          ? <div className="col-empty" />
          : tasks.map((t) => (
              <Card
                key={t.key}
                task={t}
                onOpen={onOpen}
                onDragStart={() => onCardDragStart(t.key)}
                onDragEnd={onCardDragEnd}
                isDragging={draggingKey === t.key}
              />
            ))}
      </div>
    </div>
  );
}

/* --------------------------------- drawer --------------------------------- */

function Section({ title, role, children, defaultOpen }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <div className="sect">
      <button className="sect-head" onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <span className="sect-title">{title}</span>
        {role && <AgentChip role={role} small />}
      </button>
      {open && <div className="sect-body">{children}</div>}
    </div>
  );
}

function Drawer({ task, onClose, actions, onComment, onMove, users, orchestratorUrl, chatMsgs, chatLoading, onSendChat }) {
  const [answer, setAnswer] = useState("");
  const [comment, setComment] = useState("");
  const [jiraComments, setJiraComments] = useState([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (!task || !orchestratorUrl) return;
    setJiraComments([]);
    setCommentsLoading(true);
    fetch(`${orchestratorUrl}/api/comments/${task.key}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => { setJiraComments(Array.isArray(data) ? data : []); setCommentsLoading(false); })
      .catch(() => setCommentsLoading(false));
  }, [task?.key, refreshTick]);

  if (!task) return null;
  const col = COL[task.column];

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer">
        <header className="dr-head">
          <div className="dr-head-top">
            <span className="mono key big">{task.key}</span>
            <button className="icon-btn" onClick={onClose}><X size={18} /></button>
          </div>
          <h2 className="dr-title">{task.summary}</h2>
          <div className="dr-badges">
            <select
              className="status-select"
              value={task.column}
              onChange={(e) => onMove(task.key, e.target.value)}
              disabled={task.running}
              style={{ borderColor: col.tone + "55", color: col.tone }}
            >
              {COLUMNS.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            <span className="badge ghost">Jira: {task.jiraStatus}</span>
            {loadOverrides()[task.key] && (
              <span className="badge pipeline-badge" title="Kolon pipeline tarafından yönetiliyor — Jira statüsü değişince sıfırlanır">
                pipeline
              </span>
            )}
            <span className="badge ghost">{task.projectName}</span>
            <a className="badge link" href={task.jiraUrl}><ExternalLink size={11} /> Jira</a>
          </div>
        </header>

        <div className="dr-scroll">
          <div className="meta-grid">
            <Meta k="Tip" v={task.issueType} />
            <Meta k="Öncelik" v={task.priority} />
            <Meta k="Risk" v={task.riskLevel ? RISK[task.riskLevel].label : "—"} c={task.riskLevel && RISK[task.riskLevel].color} />
            <Meta k="Efor" v={task.effortEstimate || "—"} />
            <Meta k="Sorumlu" v={task.responsibleAgent ? AGENTS[task.responsibleAgent].label : "—"} />
            <Meta k="Son senk." v={task.lastSyncAt} />
          </div>

          <p className="dr-desc">{task.description}</p>

          {task.error && <div className="banner err"><AlertTriangle size={14} /> {task.error}</div>}

          {task.column === "waitingForUser" && (
            <div className="ask">
              <div className="ask-q">
                <strong>PO eksik bilgi istedi:</strong>
                <ul className="md-ul">{task.openQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul>
              </div>
              <textarea className="ta" rows={3} placeholder="Cevaplarını yaz…"
                value={answer} onChange={(e) => setAnswer(e.target.value)} />
            </div>
          )}

          {task.blockers.length > 0 && (
            <div className="banner block">
              <strong>Reviewer bloklayıcıları:</strong>
              <ul className="md-ul">{task.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>
            </div>
          )}

          {/* ── Ekip sohbeti ── */}
          <Section title="Ekip Sohbeti" defaultOpen>
            <TaskChat task={task} msgs={chatMsgs || []} onSend={onSendChat} loading={chatLoading} />
          </Section>

          {task.poReport && (
            <Section title="PO / Analist Raporu" role="po" defaultOpen={!task.devReport}>
              <MD text={task.poReport} />
            </Section>
          )}
          {task.devReport && (
            <Section title="Developer Teknik Planı" role="developer" defaultOpen={!task.reviewReport}>
              <MD text={task.devReport} />
            </Section>
          )}
          {task.reviewReport && (
            <Section title="Code Review Raporu" role="code_reviewer" defaultOpen>
              <MD text={task.reviewReport} />
            </Section>
          )}

          {/* ── Jira yorumları ── */}
          <div className="jira-comments-section">
            <div className="jira-comments-head">
              <MessageSquarePlus size={14} />
              <span>Yorumlar</span>
              {commentsLoading && <Spinner size={12} />}
              {!commentsLoading && <span className="col-count">{jiraComments.length}</span>}
            </div>
            {!commentsLoading && jiraComments.length === 0 && (
              <p className="jira-comments-empty">Henüz yorum yok.</p>
            )}
            {jiraComments.length > 0 && (
              <div className="jira-comments-list">
                {jiraComments.map((c) => (
                  <CommentItem key={c.id} c={c} users={users} />
                ))}
              </div>
            )}
          </div>

          {/* ── Yeni yorum ── */}
          <div className="comment">
            <MentionInput
              value={comment}
              onChange={setComment}
              users={users}
              placeholder="Jira'ya yorum yaz… @ ile kişi tag'le"
            />
            <div className="comment-row" style={{ marginTop: 8 }}>
              <span className="hint" style={{ margin: 0, flex: 1 }}>
                @ yazarak proje üyelerini tag'leyebilirsin.
              </span>
              <button className="btn ghost sm" disabled={!comment.trim()}
                onClick={async () => {
                  const mentions = (users || []).filter((u) => comment.includes(`@${u.displayName}`));
                  await onComment(task, comment.trim(), mentions);
                  setComment("");
                  setRefreshTick((t) => t + 1);
                }}>
                <MessageSquarePlus size={14} /> Gönder
              </button>
            </div>
          </div>

          <div className="last-action">Son işlem: {task.lastAction}</div>
        </div>

        <footer className="dr-foot">
          {actions(task, answer, () => setAnswer(""))}
        </footer>
      </aside>
    </>
  );
}

function Meta({ k, v, c }) {
  return (
    <div className="meta">
      <span className="meta-k">{k}</span>
      <span className="meta-v" style={c ? { color: c } : undefined}>{v}</span>
    </div>
  );
}

/* ------------------------------ pipeline strip ----------------------------- */

function Pipeline({ tasks }) {
  const count = (ids) => tasks.filter((t) => ids.includes(t.column)).length;
  const anyRunning = (ids) => tasks.some((t) => ids.includes(t.column) && t.running);
  const stations = [
    { role: "po", n: count(["analysis", "analysisCompleted", "waitingForUser"]), running: anyRunning(["analysis", "waitingForUser"]) },
    { role: "developer", n: count(["inDevelopment", "developmentCompleted", "changesRequested"]), running: anyRunning(["inDevelopment", "changesRequested"]) },
    { role: "code_reviewer", n: count(["inReview", "reviewCompleted"]), running: anyRunning(["inReview"]) },
  ];
  const stats = [
    { label: "Bilgi bekleyen", n: count(["waitingForUser"]), c: WAIT },
    { label: "UAT'ye hazır", n: count(["readyForUat"]), c: DONE },
    { label: "Tamamlanan", n: count(["localDone"]), c: DONE },
  ];
  return (
    <div className="pipe">
      <div className="pipe-flow">
        {stations.map((s, i) => (
          <React.Fragment key={s.role}>
            <div className={"station" + (s.running ? " station-active" : "")} style={{ "--c": AGENTS[s.role].color }}>
              {s.running && (
                <span className="wave-dots st-wave">
                  <span style={{ background: AGENTS[s.role].color }} />
                  <span style={{ background: AGENTS[s.role].color }} />
                  <span style={{ background: AGENTS[s.role].color }} />
                </span>
              )}
              <span className="st-badge mono">{AGENTS[s.role].short}</span>
              <span className="st-label">{AGENTS[s.role].label}</span>
              <span className="st-n">{s.n}</span>
            </div>
            {i < stations.length - 1 && <ArrowRight size={16} className="pipe-arrow" />}
          </React.Fragment>
        ))}
      </div>
      <div className="pipe-stats">
        {stats.map((s) => (
          <div className="stat" key={s.label}>
            <span className="stat-n" style={{ color: s.c }}>{s.n}</span>
            <span className="stat-l">{s.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------- add modal -------------------------------- */

function AddModal({ onAdd, onClose }) {
  const [f, setF] = useState({ summary: "", description: "", projectName: "Müşteri Portalı", issueType: "Story", priority: "Medium" });
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const valid = f.summary.trim() && f.description.trim();
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal">
        <div className="dr-head-top"><h3 className="modal-title">Yeni task</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <p className="hint mb">Kendi task'ını gir — ajanlar bunu gerçek modelle analiz eder.</p>
        <label className="lbl">Başlık</label>
        <input className="inp" value={f.summary} onChange={set("summary")} placeholder="Kısa, net bir başlık" />
        <label className="lbl">Açıklama</label>
        <textarea className="ta" rows={4} value={f.description} onChange={set("description")} placeholder="Ne isteniyor? Kabul beklentileri neler?" />
        <div className="row2">
          <div><label className="lbl">Tip</label>
            <select className="inp" value={f.issueType} onChange={set("issueType")}>
              <option>Story</option><option>Bug</option><option>Task</option>
            </select></div>
          <div><label className="lbl">Öncelik</label>
            <select className="inp" value={f.priority} onChange={set("priority")}>
              <option>Highest</option><option>High</option><option>Medium</option><option>Low</option>
            </select></div>
        </div>
        <label className="lbl">Proje</label>
        <input className="inp" value={f.projectName} onChange={set("projectName")} />
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>Vazgeç</button>
          <button className="btn primary" disabled={!valid} onClick={() => onAdd(f)}>Panoya ekle</button>
        </div>
      </div>
    </>
  );
}

/* ----------------------- internal chat (localStorage) --------------------- */

const CHAT_KEY = "kokpit_chat";

function loadAllChats() {
  try { return JSON.parse(localStorage.getItem(CHAT_KEY) || "{}"); } catch { return {}; }
}
function getChatMsgs(taskKey) { return loadAllChats()[taskKey] ?? []; }
const CHAT_MAX = 30;

function persistMsg(taskKey, msg) {
  const all = loadAllChats();
  const msgs = [...(all[taskKey] ?? []), msg];
  all[taskKey] = msgs.length > CHAT_MAX ? msgs.slice(-CHAT_MAX) : msgs;
  localStorage.setItem(CHAT_KEY, JSON.stringify(all));
}
function persistRemoveMsg(taskKey, msgId) {
  const all = loadAllChats();
  if (all[taskKey]) all[taskKey] = all[taskKey].filter((m) => m.id !== msgId);
  localStorage.setItem(CHAT_KEY, JSON.stringify(all));
}
function newMsg(role, text) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    role, text,
    ts: new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }),
  };
}

const AGENT_MENTIONS_LIST = [
  { id: "po",           name: "po",       color: AGENTS.po.color,            short: AGENTS.po.short,            label: AGENTS.po.label },
  { id: "developer",    name: "developer", color: AGENTS.developer.color,     short: AGENTS.developer.short,     label: AGENTS.developer.label },
  { id: "reviewer",     name: "reviewer",  color: AGENTS.code_reviewer.color, short: AGENTS.code_reviewer.short, label: AGENTS.code_reviewer.label },
];
const AGENT_ALIAS_MAP = {
  "@po": "po", "@developer": "developer", "@dev": "developer",
  "@reviewer": "code_reviewer", "@rev": "code_reviewer",
};

const DOC_TYPE_FOR_ROLE = { po: "analysis", developer: "dev-plan", code_reviewer: "review" };
const DOC_STATE_KEY     = { analysis: "poReport", "dev-plan": "devReport", review: "reviewReport" };

async function callAgentChat(role, task, history, question) {
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("VITE_ANTHROPIC_API_KEY eksik");

  const historyText = history.slice(-8)
    .filter((m) => m.role !== "system")
    .map((m) => `${m.role === "user" ? "İnsan" : (AGENTS[m.role]?.label ?? m.role)}: ${m.text}`)
    .join("\n\n");

  const ctxExtra = [
    task.poReport  && `## PO Analizi\n${task.poReport}`,
    task.devReport && `## Developer Planı\n${task.devReport}`,
  ].filter(Boolean).join("\n\n");

  const prompt = [
    `Sen ${AGENTS[role]?.label ?? role}'sın. Bir yazılım geliştirme ekibinde çalışıyorsun.`,
    `Task: [${task.key}] ${task.summary}`,
    `Açıklama: ${task.description || "—"}`,
    ctxExtra,
    `\nKonuşma:\n${historyText || "(henüz mesaj yok)"}`,
    `\nSana: ${question}`,
    `\nKısa, net, yardımcı yanıt ver. Markdown kullanabilirsin.`,
    `\nÖNEMLİ: Kullanıcı senden mevcut dokümanı (analiz, plan, review vb.) güncellemeni / ` +
    `düzeltmeni / revize etmeni / değiştirmeni istiyorsa, güncellenmiş dokümanın TAM içeriğini ` +
    `şu etiketler arasına yaz (başka hiçbir şey koymadan):\n` +
    `<UPDATE_DOC>\n...güncellenmiş dokümanın tamamı...\n</UPDATE_DOC>\n` +
    `Bu etiketten önce veya sonra kısa bir açıklama yazabilirsin. ` +
    `Sadece soru cevaplıyorsan veya yorum yapıyorsan bu etiketi kullanma.`,
  ].filter(Boolean).join("\n");

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 4000,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) throw new Error("API " + res.status);
  const data = await res.json();
  const raw = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();

  // UPDATE_DOC etiketi varsa dokümanı ayıkla
  const updateMatch = raw.match(/<UPDATE_DOC>([\s\S]*?)<\/UPDATE_DOC>/i);
  if (updateMatch) {
    const docType = DOC_TYPE_FOR_ROLE[role];
    const updatedContent = updateMatch[1].trim();
    const replyText = raw.replace(/<UPDATE_DOC>[\s\S]*?<\/UPDATE_DOC>/i, "").trim() || "✅ Doküman güncellendi.";
    return { reply: replyText, updatedDoc: { type: docType, content: updatedContent } };
  }

  return { reply: raw, updatedDoc: null };
}

/* ── AgentChatInput ── */
function AgentChatInput({ value, onChange, onSend, disabled }) {
  const [showPicker, setShowPicker] = useState(false);
  const [query, setQuery] = useState("");
  const [mentionStart, setMentionStart] = useState(-1);
  const ref = useRef(null);

  const filtered = AGENT_MENTIONS_LIST.filter(
    (a) => !query || a.name.startsWith(query) || a.label.toLowerCase().includes(query)
  );

  const handleChange = (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart;
    const before = val.slice(0, pos);
    const atIdx = before.lastIndexOf("@");
    if (atIdx >= 0) {
      const afterAt = before.slice(atIdx + 1);
      if (!/[\s\n]/.test(afterAt)) {
        setQuery(afterAt.toLowerCase()); setMentionStart(atIdx); setShowPicker(true);
      } else setShowPicker(false);
    } else setShowPicker(false);
    onChange(val);
  };

  const selectAgent = (agent) => {
    const before = value.slice(0, mentionStart);
    const after  = value.slice(mentionStart + 1 + query.length);
    onChange(before + `@${agent.name} ` + after);
    setShowPicker(false);
    setTimeout(() => ref.current?.focus(), 0);
  };

  return (
    <div style={{ position: "relative", flex: 1 }}>
      <textarea
        ref={ref} className="ta" rows={2}
        value={value} onChange={handleChange} disabled={disabled}
        style={{ resize: "none" }}
        placeholder="Mesaj yaz… @po, @developer, @reviewer ile ajan çağır — Enter gönder, Shift+Enter satır"
        onKeyDown={(e) => {
          if (e.key === "Escape") { setShowPicker(false); return; }
          if (e.key === "Enter" && !e.shiftKey && !showPicker) { e.preventDefault(); if (value.trim() && !disabled) onSend(); }
        }}
        onBlur={() => setTimeout(() => setShowPicker(false), 150)}
      />
      {showPicker && filtered.length > 0 && (
        <div className="mention-picker">
          {filtered.map((a) => (
            <button key={a.id} className="mention-item" onMouseDown={(e) => { e.preventDefault(); selectAgent(a); }}>
              <span className="chip mono" style={{ color: a.color, borderColor: a.color + "44", background: a.color + "12", fontSize: 10 }}>{a.short}</span>
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── ChatMsg ── */
function ChatMsg({ msg }) {
  const [expanded, setExpanded] = useState(false);
  if (msg.role === "system") {
    return (
      <div className="chat-sys">
        <span>{msg.text}</span>
      </div>
    );
  }
  const isUser  = msg.role === "user";
  const agent   = AGENTS[msg.role];
  const color   = agent?.color ?? "#94a3b8";
  const isLong  = msg.text.length > 420;
  const display = isLong && !expanded ? msg.text.slice(0, 420) + "…" : msg.text;

  return (
    <div className={"chat-msg" + (isUser ? " chat-user" : " chat-agent")}>
      {!isUser && (
        <span className="chat-avatar chip mono"
          style={{ color, borderColor: color + "44", background: color + "12", fontSize: 10, flexShrink: 0, alignSelf: "flex-start", marginTop: 2 }}>
          {agent?.short ?? "?"}
        </span>
      )}
      <div className="chat-bw">
        {!isUser && <span className="chat-role" style={{ color }}>{agent?.label ?? msg.role}</span>}
        <div className={"chat-bubble" + (isUser ? " chat-bubble-u" : "")}>
          <MD text={display} />
          {isLong && (
            <button className="chat-expand" onClick={() => setExpanded((x) => !x)}>
              {expanded ? "Küçült ↑" : "Devamını gör ↓"}
            </button>
          )}
        </div>
        <span className="chat-ts">{msg.ts}</span>
      </div>
    </div>
  );
}

/* ── TaskChat ── */
function TaskChat({ task, msgs, onSend, loading }) {
  const [input, setInput] = useState("");
  const endRef = useRef(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs.length, loading]);
  const send = () => { const t = input.trim(); if (t) { onSend(t); setInput(""); } };

  return (
    <div className="task-chat">
      <div className="chat-list">
        {msgs.length === 0 && (
          <p className="chat-empty">
            <strong>@po</strong>, <strong>@developer</strong> veya <strong>@reviewer</strong> yazarak ajan çağır,<br />
            ya da not bırak.
          </p>
        )}
        {msgs.map((m) => <ChatMsg key={m.id} msg={m} />)}
        {loading && <div className="chat-sys"><Spinner size={11} /> <span>Yanıt hazırlanıyor…</span></div>}
        <div ref={endRef} />
      </div>
      <div className="chat-compose">
        <AgentChatInput value={input} onChange={setInput} onSend={send} disabled={loading} />
        <button className="btn primary sm" style={{ flexShrink: 0, alignSelf: "flex-end" }}
          disabled={!input.trim() || loading} onClick={send}>
          <ArrowRight size={14} />
        </button>
      </div>
    </div>
  );
}

// Raporlar (poReport, devReport, reviewReport) sadece React state'te yaşar.
// localStorage'a yazılmaz — şişkinlik yaratır, yeniden çalıştırmak kolaydır.
// Yalnızca chat mesajları ve pipeline override kalıcıdır.

/* ----------------------- pipeline override (localStorage) ----------------- */

const OVERRIDE_KEY = "kokpit_pipeline_overrides";

function loadOverrides() {
  try { return JSON.parse(localStorage.getItem(OVERRIDE_KEY) || "{}"); } catch { return {}; }
}

function saveOverride(taskKey, column, jiraStatus) {
  const all = loadOverrides();
  all[taskKey] = { column, jiraStatus };
  localStorage.setItem(OVERRIDE_KEY, JSON.stringify(all));
}

function clearOverride(taskKey) {
  const all = loadOverrides();
  delete all[taskKey];
  localStorage.setItem(OVERRIDE_KEY, JSON.stringify(all));
  // Jira statüsü değişince chat geçmişi de temizlenir
  const chats = loadAllChats();
  delete chats[taskKey];
  localStorage.setItem(CHAT_KEY, JSON.stringify(chats));
}

async function saveDocFile(orchestratorUrl, taskKey, type, content) {
  try {
    const res = await fetch(`${orchestratorUrl}/api/docs/${taskKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, content }),
    });
    if (!res.ok) console.warn(`[kokpit] Doküman kaydedilemedi: ${taskKey}/${type}`);
  } catch (e) {
    console.warn("[kokpit] Doküman kayıt hatası:", e.message);
  }
}

/* --------------------------------- app ------------------------------------ */

export default function App() {
  const [tasks, setTasks] = useState([]);
  const [users, setUsers] = useState([]);
  const [skills, setSkills] = useState({});
  const [chatMsgs, setChatMsgs] = useState({});
  const [chatLoading, setChatLoading] = useState(false);
  const [openKey, setOpenKey] = useState(null);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState(null);
  const [seq, setSeq] = useState(1);
  const [draggingKey, setDraggingKey] = useState(null);
  const [dragOverCol, setDragOverCol] = useState(null);
  const [jiraStatus, setJiraStatus] = useState("loading"); // "loading" | "ok" | "error"

  const ORCHESTRATOR_URL = import.meta.env.VITE_ORCHESTRATOR_URL ?? "http://localhost:3001";

  useEffect(() => {
    fetch(`${ORCHESTRATOR_URL}/api/tasks`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        const taskList = Array.isArray(data) ? data : [];
        const overrides = loadOverrides();
        const merged = taskList.map((task) => {
          // Pipeline kolon override
          const ov = overrides[task.key];
          let base = task;
          if (ov) {
            if (ov.jiraStatus === task.jiraStatus) {
              base = { ...task, column: ov.column };
            } else {
              clearOverride(task.key);
            }
          }
          return base;
        });
        setTasks(merged);
        setJiraStatus("ok");
        // Task'lar geldikten sonra proje kullanıcılarını çek
        const projectKey = taskList.length > 0 ? taskList[0].projectKey : "";
        const usersUrl = projectKey
          ? `${ORCHESTRATOR_URL}/api/users?project=${encodeURIComponent(projectKey)}`
          : `${ORCHESTRATOR_URL}/api/users`;
        return fetch(usersUrl);
      })
      .then((r) => (r && r.ok ? r.json() : []))
      .then((data) => {
        if (Array.isArray(data)) setUsers(data);
        // Skill dosyalarını paralel çek
        return Promise.all(
          ["po", "developer", "code_reviewer"].map((role) =>
            fetch(`${ORCHESTRATOR_URL}/api/skills/${role}`)
              .then((r) => (r.ok ? r.json() : {}))
              .then((s) => [role, s])
              .catch(() => [role, {}])
          )
        );
      })
      .then((pairs) => {
        const map = Object.fromEntries(pairs);
        setSkills(map);
        console.log("[kokpit] Skill dosyaları yüklendi:", Object.keys(map).filter((k) => map[k]?.skill));
      })
      .catch(() => {
        setTasks(INITIAL);
        setJiraStatus("error");
      });
  }, []);

  // Task açıldığında: chat'i belleğe al + disk'teki rapor dosyalarını çek
  useEffect(() => {
    if (!openKey) return;
    setChatMsgs((prev) => ({ ...prev, [openKey]: getChatMsgs(openKey) }));
    fetch(`${ORCHESTRATOR_URL}/api/docs/${openKey}`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((docs) => {
        const updates = {};
        if (docs.analysis)      updates.poReport     = docs.analysis;
        if (docs["dev-plan"])   updates.devReport    = docs["dev-plan"];
        if (docs.review)        updates.reviewReport = docs.review;
        if (Object.keys(updates).length > 0) patch(openKey, updates);
      })
      .catch(() => {});
  }, [openKey]);

  const addMsg = (taskKey, msg) => {
    persistMsg(taskKey, msg);
    setChatMsgs((prev) => ({ ...prev, [taskKey]: [...(prev[taskKey] ?? []), msg] }));
  };

  const removeMsg = (taskKey, msgId) => {
    persistRemoveMsg(taskKey, msgId);
    setChatMsgs((prev) => ({ ...prev, [taskKey]: (prev[taskKey] ?? []).filter((m) => m.id !== msgId) }));
  };

  const sendChat = async (task, text) => {
    addMsg(task.key, newMsg("user", text));
    const lower = text.toLowerCase();
    const matched = Object.entries(AGENT_ALIAS_MAP).find(([mention]) => lower.includes(mention));
    if (!matched) return;
    const role = matched[1];

    // Developer ve Reviewer: tam ajan akışını tetikle (kaynak dosya + git + SKILL.md)
    // Bunlar sohbet değil, eylem ajanları — chat'ten çağrılınca da gerçek işi yapmalılar
    if (role === "developer" || role === "code_reviewer") {
      const currentTask = tasks.find((t) => t.key === task.key) ?? task;
      await run(currentTask, role, currentTask.column);
      return;
    }

    // PO: sohbet modu (soru-cevap + doküman güncelleme)
    setChatLoading(true);
    try {
      const history = getChatMsgs(task.key);
      const { reply, updatedDoc } = await callAgentChat(role, tasks.find((t) => t.key === task.key) ?? task, history, text);
      addMsg(task.key, newMsg(role, reply));

      if (updatedDoc) {
        await saveDocFile(ORCHESTRATOR_URL, task.key, updatedDoc.type, updatedDoc.content);
        const stateKey = DOC_STATE_KEY[updatedDoc.type];
        if (stateKey) patch(task.key, { [stateKey]: updatedDoc.content });
        flash("📄 Doküman güncellendi");
      }
    } catch (e) {
      addMsg(task.key, newMsg("system", `Hata: ${e.message}`));
    } finally {
      setChatLoading(false);
    }
  };

  const open = openKey ? tasks.find((t) => t.key === openKey) : null;
  const byCol = useMemo(() => {
    const m = Object.fromEntries(COLUMNS.map((c) => [c.id, []]));
    tasks.forEach((t) => (m[t.column] ||= []).push(t));
    return m;
  }, [tasks]);

  const flash = (msg) => { setToast(msg); setTimeout(() => setToast(null), 2600); };
  const patch = (key, p) =>
    setTasks((ts) =>
      ts.map((t) => {
        if (t.key !== key) return t;
        if (p.column && p.column !== t.column) saveOverride(key, p.column, t.jiraStatus);
        return { ...t, ...p };
      })
    );

  const moveTask = (key, colId) => {
    patch(key, { column: colId, lastAction: `${COL[colId].label} kolonuna taşındı`, lastSyncAt: nowStr() });
    flash(`→ ${COL[colId].label}`);
  };

  function applyResult(taskKey, role, r) {
    const base = { running: false, lastSyncAt: nowStr() };

    if (r.memoryUpdates?.length > 0) {
      console.info(`[${role.toUpperCase()}] memory_updates önerisi:`, r.memoryUpdates);
    }

    let result;
    if (role === "po") {
      const needs = r.status === "needs_input" && (r.openQuestions || []).length > 0;
      result = {
        ...base,
        poReport: r.report,
        riskLevel: r.riskLevel || null,
        effortEstimate: r.effortEstimate || null,
        openQuestions: r.openQuestions || [],
        column: needs ? "waitingForUser" : "analysisCompleted",
        lastAction: needs ? "PO: eksik bilgi istendi" : "PO analizi tamamlandı",
      };
    } else if (role === "developer") {
      result = {
        ...base,
        devReport: r.report,
        riskLevel: r.riskLevel || null,
        openQuestions: [],
        column: "developmentCompleted",
        lastAction: "Geliştirme planı hazır",
      };
    } else {
      const changes = r.status === "changes_requested";
      result = {
        ...base,
        reviewReport: r.report,
        blockers: r.blockers || [],
        column: changes ? "changesRequested" : "reviewCompleted",
        lastAction: changes ? "Review: değişiklik istendi" : "Review onayladı",
      };
    }

    return result;
  }

  async function run(task, role, activeCol, answers = []) {
    addMsg(task.key, newMsg("system", `${AGENTS[role].label} çalışmaya başladı…`));
    patch(task.key, { column: activeCol, running: true, error: null, responsibleAgent: role,
      lastAction: `${AGENTS[role].label} çalışıyor…`, lastSyncAt: nowStr() });
    try {
      const snapshot = { ...task, column: activeCol };
      const skillContent = buildSkillContent(role, skills);

      // Proje dizin ağacını çek
      let projectTree = null;
      if (task.key) {
        try {
          const treeRes = await fetch(`${ORCHESTRATOR_URL}/api/project/${task.key}/tree`);
          if (treeRes.ok) projectTree = (await treeRes.json()).tree ?? null;
        } catch (_) {}
      }

      // Developer: ilgili kaynak dosyaları oku
      // Reviewer: git diff'i çek
      let projectFiles = null;
      if (role === "developer" && task.key && projectTree) {
        try {
          const keywords = [task.key.replace(/-\d+$/, ''), ...task.summary.split(/\s+/)].join(' ');
          const filesRes = await fetch(
            `${ORCHESTRATOR_URL}/api/project/${task.key}/files?q=${encodeURIComponent(keywords)}`
          );
          if (filesRes.ok) projectFiles = (await filesRes.json()).files ?? null;
        } catch (_) {}
        addMsg(task.key, newMsg("system",
          projectFiles?.length
            ? `${projectFiles.length} kaynak dosya okundu — kod değişiklikleri hazırlanıyor…`
            : "Kaynak dosyalar okunamadı — ağaç yapısıyla devam ediliyor…"
        ));
      }
      if (role === "code_reviewer" && task.key) {
        try {
          const diffRes = await fetch(`${ORCHESTRATOR_URL}/api/git/${task.key}/diff`);
          if (diffRes.ok) {
            const d = await diffRes.json();
            projectFiles = { gitDiff: d.diff, branch: d.branch, stats: d.stats };
            addMsg(task.key, newMsg("system",
              `Branch: **${d.branch}** — diff alındı (${d.stats?.split('\n').pop()?.trim() || 'değişiklik var'})`
            ));
          }
        } catch (_) {}
      }

      const r = await callAgent(role, snapshot, answers, skillContent, projectTree, projectFiles);
      addMsg(task.key, newMsg(role, formatAgentMsg(role, r)));
      patch(task.key, applyResult(task.key, role, r));

      // Developer: git branch + dosya değişikliklerini uygula
      if (role === "developer") {
        if (!r.fileChanges?.length) {
          addMsg(task.key, newMsg("system",
            "⚠️ Ajan `<CHANGES>/<FILE>` bloğu üretmedi — kod değişiklikleri uygulanamadı. " +
            "Yanıt çok uzunsa token limitine takılmış olabilir; tekrar çalıştırmayı dene."
          ));
        } else {
          try {
            const branchType = r.branchType === "bugfix" ? "bugfix" : "feature";
            const branchName = `${branchType}/${task.key}`;
            const applyRes = await fetch(`${ORCHESTRATOR_URL}/api/git/${task.key}/apply`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                branchName,
                commitMessage: r.commitMessage || `${task.key}: AI developer değişiklikleri`,
                files: r.fileChanges,
              }),
            });
            if (applyRes.ok) {
              const a = await applyRes.json();
              addMsg(task.key, newMsg("system",
                `✅ Branch **${a.branch}** — ${a.filesChanged} dosya commit edildi.`
              ));
            } else {
              const err = await applyRes.json();
              addMsg(task.key, newMsg("system", `Git apply hatası: ${err.error}`));
            }
          } catch (e) {
            addMsg(task.key, newMsg("system", `Git apply hatası: ${e.message}`));
          }
        }
      }

      // Raporu her zaman diske kaydet — r.report boşsa placeholder yaz
      const docType = role === "po" ? "analysis" : role === "developer" ? "dev-plan" : "review";
      const reportContent = r.report?.trim() ||
        `*(Rapor içeriği alınamadı — ajan ${new Date().toLocaleString("tr-TR")} tarihinde çalıştı)*`;
      const header = `# ${AGENTS[role].label} Raporu — ${task.key}\n` +
        `<!-- Generated: ${new Date().toISOString()} | Task: [${task.key}] ${task.summary} -->\n\n`;
      saveDocFile(ORCHESTRATOR_URL, task.key, docType, header + reportContent);
    } catch (e) {
      addMsg(task.key, newMsg("system", `Ajan hatası: ${String(e.message || e)}`));
      patch(task.key, { running: false, error: String(e.message || e), lastAction: "Ajan hatası — tekrar deneyin" });
    }
  }

  // eylemler
  const start       = (t) => run(t, "po", "analysis");
  const toDev        = (t) => run(t, "developer", "inDevelopment");
  const toReview     = (t) => run(t, "code_reviewer", "inReview");
  const answer       = (t, a, clear) => { run(t, "po", "analysis", [a]); clear && clear(); };
  const reanalyze    = (t) => { patch(t.key, { poReport: null, devReport: null, reviewReport: null, openQuestions: [], blockers: [] }); run({ ...t, poReport: null, devReport: null }, "po", "analysis"); };
  const toUat        = (t) => patch(t.key, { column: "readyForUat", lastAction: "UAT'ye hazırlandı" });
  const approveUat   = (t) => { patch(t.key, { jiraStatus: "UAT", lastAction: "Onaylandı → Jira UAT'ye taşındı" }); flash(`${t.key} Jira'da UAT'ye taşındı (mock)`); };
  const localDone    = (t) => patch(t.key, { column: "localDone", lastAction: "Lokal olarak tamamlandı" });
  const reopen       = (t) => patch(t.key, { column: "readyForUat", lastAction: "Yeniden açıldı" });
  const comment = async (t, body, mentions = []) => {
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/comment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: t.key, comment: body, mentions }),
      });
      if (!res.ok) throw new Error((await res.json()).error || `HTTP ${res.status}`);
      const mentionSuffix = mentions.length > 0 ? ` (${mentions.length} kişi tag'lendi)` : "";
      patch(t.key, { lastAction: "Jira'ya yorum eklendi" + mentionSuffix, lastSyncAt: nowStr() });
      flash(`${t.key}: yorum Jira'ya gönderildi${mentionSuffix}`);
    } catch (e) {
      flash(`Yorum gönderilemedi: ${e.message}`);
    }
  };

  const addTask = (f) => {
    const key = `PROJ-${seq}`; setSeq((s) => s + 1);
    setTasks((ts) => [newTaskBase({ key, summary: f.summary.trim(), description: f.description.trim(),
      issueType: f.issueType, priority: f.priority, projectKey: "PROJ", projectName: f.projectName,
      jiraStatus: "To Do", column: "jiraBacklog", lastAction: "Elle eklendi" }), ...ts]);
    setAdding(false); flash(`${key} panoya eklendi`);
  };

  // drawer'daki bağlamsal aksiyonlar
  function actions(t, answerText, clearAnswer) {
    if (t.running) return <span className="foot-run"><Spinner size={16} /> {AGENTS[t.responsibleAgent]?.label} çalışıyor…</span>;
    const P = (props) => <button className="btn primary" {...props} />;
    const G = (props) => <button className="btn ghost" {...props} />;
    switch (t.column) {
      case "jiraBacklog":          return <P onClick={() => start(t)}>Analizi başlat <ArrowRight size={15} /></P>;
      case "waitingForUser":       return <><G onClick={() => reanalyze(t)}><RotateCcw size={14} /> Yeniden</G><P disabled={!answerText.trim()} onClick={() => answer(t, answerText, clearAnswer)}>Cevapla ve devam <ArrowRight size={15} /></P></>;
      case "analysisCompleted":    return <><G onClick={() => reanalyze(t)}><RotateCcw size={14} /> Yeniden analiz</G><P onClick={() => toDev(t)}>Geliştirmeye geç <ArrowRight size={15} /></P></>;
      case "developmentCompleted": return <P onClick={() => toReview(t)}>Review'a geç <ArrowRight size={15} /></P>;
      case "changesRequested":     return <P onClick={() => toDev(t)}><CornerUpLeft size={14} /> Geliştirmeye geri dön</P>;
      case "reviewCompleted":      return <P onClick={() => toUat(t)}>UAT'ye hazırla <ArrowRight size={15} /></P>;
      case "readyForUat":          return <><G onClick={() => localDone(t)}>Lokal tamamla</G><P onClick={() => approveUat(t)}><Check size={15} /> Jira'da UAT'ye taşı</P></>;
      case "localDone":            return <G onClick={() => reopen(t)}><RotateCcw size={14} /> Yeniden aç</G>;
      default:                     return null;
    }
  }

  return (
    <div className="app">
      <style>{CSS}</style>

      <header className="top">
        <div className="brand">
          <span className="brand-mark">K</span>
          <span className="brand-name">kokpit</span>
          <span className="brand-sub">AI task cockpit</span>
        </div>
        <div className="top-r">
          {jiraStatus === "loading" && (
            <span className="jira-pill"><Spinner size={12} /> Jira yükleniyor…</span>
          )}
          {jiraStatus === "ok" && (
            <span className="jira-pill" title="Orchestrator bağlı — Jira'dan çekildi">
              <span className="dot" style={{ background: "#10b981" }} /> Jira: bağlı
            </span>
          )}
          {jiraStatus === "error" && (
            <span className="jira-pill" title="Orchestrator çalışmıyor. Mock data gösteriliyor.">
              <span className="dot" style={{ background: "#f59e0b" }} /> Jira: mock
            </span>
          )}
          <button className="btn primary sm" onClick={() => setAdding(true)}><Plus size={15} /> Yeni task</button>
        </div>
      </header>

      <Pipeline tasks={tasks} />

      <main className="board">
        {tasks.length === 0 && (
          <div className="board-empty"><Inbox size={28} /><p>Pano boş. “Yeni task” ile başla.</p></div>
        )}
        {COLUMNS.map((c) => (
          <Column
            key={c.id}
            col={c}
            tasks={byCol[c.id]}
            onOpen={setOpenKey}
            isDragOver={dragOverCol === c.id}
            onDragOver={(e) => { e.preventDefault(); setDragOverCol(c.id); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOverCol(null); }}
            onDrop={(e) => {
              e.preventDefault();
              if (draggingKey && draggingKey !== c.id) moveTask(draggingKey, c.id);
              setDraggingKey(null);
              setDragOverCol(null);
            }}
            onCardDragStart={setDraggingKey}
            onCardDragEnd={() => { setDraggingKey(null); setDragOverCol(null); }}
            draggingKey={draggingKey}
          />
        ))}
      </main>

      <Drawer task={open} onClose={() => setOpenKey(null)} actions={actions} onComment={comment} onMove={moveTask}
        users={users} orchestratorUrl={ORCHESTRATOR_URL}
        chatMsgs={chatMsgs[openKey] ?? []} chatLoading={chatLoading}
        onSendChat={(text) => open && sendChat(open, text)} />
      {adding && <AddModal onAdd={addTask} onClose={() => setAdding(false)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/* --------------------------------- styles --------------------------------- */

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700;800&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap');

/* ── tokens ── */
.app{
  --ink:#1a1d27;--ink2:#374151;--muted:#6b7280;--muted2:#9ca3af;
  --bg:#edf0f7;--surface:#ffffff;--line:#e4e7ee;--line2:#f1f3f7;
  --accent:#5b5fc7;--accent2:#7c3aed;--accent-glow:rgba(91,95,199,.18);
  --green:#10b981;--amber:#f59e0b;--red:#f43f5e;--purple:#a855f7;
  font-family:'Inter',system-ui,sans-serif;color:var(--ink);background:var(--bg);
  height:100vh;display:flex;flex-direction:column;overflow:hidden;}
.app *{box-sizing:border-box;}
.mono{font-family:'JetBrains Mono',monospace;}
.spin{animation:sp .8s linear infinite;}
@keyframes sp{to{transform:rotate(360deg)}}

/* ── agent running animations ── */
@keyframes agent-pulse{
  0%,100%{box-shadow:0 1px 3px rgba(0,0,0,.05),0 1px 8px rgba(0,0,0,.03);}
  50%{box-shadow:0 4px 22px rgba(0,0,0,.1),0 0 0 5px color-mix(in srgb,var(--agent-color) 18%,transparent);}
}
@keyframes card-scan{
  0%{transform:translateX(-100%)}
  100%{transform:translateX(280px)}
}
@keyframes dot-wave{
  0%,60%,100%{transform:translateY(0);opacity:.4}
  30%{transform:translateY(-4px);opacity:1}
}
@keyframes station-glow{
  0%,100%{box-shadow:0 1px 4px rgba(0,0,0,.04);}
  50%{box-shadow:0 1px 4px rgba(0,0,0,.04),0 0 0 5px color-mix(in srgb,var(--c) 18%,transparent);}
}
@media(prefers-reduced-motion:reduce){
  .card.running,.station-active,.wave-dots span{animation:none}
}

/* ── header ── */
.top{display:flex;align-items:center;justify-content:space-between;
  padding:0 24px;height:58px;flex-shrink:0;
  background:linear-gradient(135deg,#0d1117 0%,#161b2e 100%);
  border-bottom:1px solid rgba(255,255,255,.06);
  box-shadow:0 2px 20px rgba(0,0,0,.25);}
.brand{display:flex;align-items:center;gap:12px;}
.brand-mark{
  width:33px;height:33px;border-radius:9px;flex-shrink:0;
  background:linear-gradient(135deg,#4f46e5 0%,#7c3aed 100%);
  display:inline-flex;align-items:center;justify-content:center;
  font-family:'Space Grotesk';font-weight:800;font-size:17px;color:#fff;
  letter-spacing:-.04em;box-shadow:0 4px 14px rgba(79,70,229,.45);}
.brand-name{font-family:'Space Grotesk';font-weight:700;font-size:21px;
  letter-spacing:-.04em;color:#ffffff;}
.brand-sub{font-size:10.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
  color:rgba(255,255,255,.3);background:rgba(255,255,255,.07);
  border:1px solid rgba(255,255,255,.1);border-radius:99px;padding:3px 10px;margin-left:2px;}
.top-r{display:flex;align-items:center;gap:12px;}
.jira-pill{display:inline-flex;align-items:center;gap:7px;font-size:12px;
  color:rgba(255,255,255,.45);padding:5px 13px;
  border:1px solid rgba(255,255,255,.1);border-radius:99px;cursor:default;
  background:rgba(255,255,255,.06);}
.jira-pill .dot{width:7px;height:7px;border-radius:99px;}

/* ── buttons ── */
.btn{display:inline-flex;align-items:center;gap:6px;font-family:inherit;font-size:13px;
  font-weight:600;border-radius:9px;padding:9px 16px;border:1px solid transparent;
  cursor:pointer;transition:all .14s;white-space:nowrap;}
.btn.sm{padding:7px 13px;font-size:12.5px;}
.btn.primary{background:linear-gradient(135deg,var(--accent),var(--accent2));color:#fff;
  box-shadow:0 2px 10px var(--accent-glow);}
.btn.primary:hover{opacity:.9;box-shadow:0 4px 18px var(--accent-glow);}
.btn.primary:disabled{opacity:.4;cursor:not-allowed;box-shadow:none;}
.btn.ghost{background:var(--surface);color:var(--ink);border-color:var(--line);}
.btn.ghost:hover{border-color:#b8bfcc;background:#fafbfd;}
.btn.ghost.sm{padding:7px 11px;}
.btn:focus-visible,.icon-btn:focus-visible,.card:focus-visible{outline:2px solid var(--accent);outline-offset:2px;}

/* ── pipeline strip ── */
.pipe{display:flex;align-items:center;justify-content:space-between;gap:20px;flex-wrap:wrap;
  padding:12px 24px;background:rgba(255,255,255,.72);backdrop-filter:blur(12px);
  border-bottom:1px solid var(--line);flex-shrink:0;}
.pipe-flow{display:flex;align-items:center;gap:8px;}
.station{display:flex;align-items:center;gap:9px;padding:7px 14px;border-radius:11px;
  background:var(--surface);border:1px solid var(--line);border-left:3px solid var(--c);
  box-shadow:0 1px 4px rgba(0,0,0,.04);transition:background .2s;}
.station-active{background:color-mix(in srgb,var(--c) 6%,white);
  animation:station-glow 1.8s ease-in-out infinite;}
.st-badge{font-size:10px;font-weight:700;color:var(--c);font-family:'JetBrains Mono';}
.st-label{font-size:12.5px;font-weight:500;color:var(--ink2);}
.st-n{font-family:'Space Grotesk';font-weight:700;font-size:17px;min-width:18px;text-align:center;color:var(--ink);}
.pipe-arrow{color:#cbd2da;}
.pipe-stats{display:flex;gap:24px;}
.stat{display:flex;flex-direction:column;align-items:flex-end;}
.stat-n{font-family:'Space Grotesk';font-weight:700;font-size:19px;line-height:1;}
.stat-l{font-size:11px;color:var(--muted2);margin-top:2px;font-weight:500;}

/* ── board ── */
.board{flex:1;display:flex;gap:14px;padding:18px 24px;overflow-x:auto;overflow-y:hidden;align-items:flex-start;}
.board-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;
  justify-content:center;gap:10px;color:var(--muted);}
.col{flex:0 0 258px;width:258px;display:flex;flex-direction:column;max-height:100%;}
.col-head{display:flex;align-items:center;gap:8px;padding:2px 2px 10px;}
.col-dot{width:9px;height:9px;border-radius:99px;flex-shrink:0;
  box-shadow:0 0 0 3px color-mix(in srgb,currentColor 15%,transparent);}
.col-name{font-size:12px;font-weight:700;letter-spacing:.01em;color:var(--ink2);text-transform:uppercase;}
.col-count{margin-left:auto;font-size:10.5px;font-weight:600;color:var(--muted);
  font-family:'JetBrains Mono';background:var(--line2);border-radius:99px;padding:1px 8px;
  border:1px solid var(--line);}
.col-body{display:flex;flex-direction:column;gap:9px;overflow-y:auto;padding:2px;flex:1;
  scrollbar-width:thin;scrollbar-color:var(--line) transparent;}
.col-empty{height:40px;border:2px dashed var(--line);border-radius:10px;opacity:.4;}

/* ── card ── */
.card{text-align:left;background:var(--surface);border:1px solid var(--line);border-radius:13px;
  padding:13px 14px 12px;cursor:grab;position:relative;overflow:hidden;
  border-left:3px solid var(--stripe);font-family:inherit;color:inherit;user-select:none;
  display:flex;flex-direction:column;gap:8px;
  box-shadow:0 1px 3px rgba(0,0,0,.05),0 1px 8px rgba(0,0,0,.03);
  transition:box-shadow .15s,transform .15s,border-color .15s;}
.card:hover{border-color:#cdd2db;
  box-shadow:0 4px 16px rgba(0,0,0,.09),0 1px 4px rgba(0,0,0,.05);
  transform:translateY(-2px);}
.card:active{cursor:grabbing;transform:translateY(0);}
.card.running{animation:agent-pulse 1.8s ease-in-out infinite;cursor:default;}
.card.running::after{content:'';position:absolute;inset:0;
  background:linear-gradient(90deg,transparent 0%,rgba(255,255,255,.14) 50%,transparent 100%);
  animation:card-scan 2.2s ease-in-out infinite;pointer-events:none;}
.card-epic{display:flex;align-items:center;}
.epic-badge{font-size:10px;font-weight:800;letter-spacing:.05em;border:1px solid;
  border-radius:5px;padding:2px 8px;text-transform:uppercase;max-width:200px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.card-title{font-size:13.5px;font-weight:500;line-height:1.4;letter-spacing:-.01em;color:var(--ink);}
.card-sprint{font-size:10.5px;color:var(--muted2);line-height:1.3;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.card-running{display:inline-flex;align-items:center;gap:7px;font-size:11.5px;font-weight:500;}
.running-label{color:var(--muted);}
.wave-dots{display:inline-flex;align-items:center;gap:3px;}
.wave-dots span{display:inline-block;width:5px;height:5px;border-radius:99px;
  animation:dot-wave 1.2s ease-in-out infinite;}
.wave-dots span:nth-child(2){animation-delay:.16s;}
.wave-dots span:nth-child(3){animation-delay:.32s;}
.st-wave{margin-right:4px;}
.st-wave span{width:4px;height:4px;}
.card-err{font-size:11px;color:#b91c1c;background:#fef2f2;border-radius:7px;padding:5px 8px;}
.card-foot{display:flex;align-items:center;justify-content:space-between;margin-top:1px;}
.card-foot-l{display:flex;align-items:center;gap:5px;}
.card-foot-r{display:flex;align-items:center;gap:6px;}
.key{font-size:10px;color:var(--muted2);font-weight:600;font-family:'JetBrains Mono',monospace;}
.riskdot{width:7px;height:7px;border-radius:99px;display:inline-block;}
.priority-dot{width:8px;height:8px;border-radius:3px;display:inline-block;flex-shrink:0;}
.sp-badge{font-family:'JetBrains Mono',monospace;font-size:10.5px;font-weight:600;
  background:var(--line2);border-radius:5px;padding:2px 7px;color:var(--muted);
  border:1px solid var(--line);}
.avatar{display:inline-flex;align-items:center;justify-content:center;width:23px;height:23px;
  border-radius:99px;font-size:8.5px;font-weight:800;color:#fff;flex-shrink:0;
  box-shadow:0 0 0 2px #fff;}
.chip{display:inline-flex;align-items:center;border:1px solid;border-radius:6px;padding:1px 6px;font-weight:600;}

/* ── scrim + drawer ── */
.scrim{position:fixed;inset:0;background:rgba(10,13,24,.45);z-index:30;
  animation:fade .18s;backdrop-filter:blur(2px);}
@keyframes fade{from{opacity:0}}
.drawer{position:fixed;top:0;right:0;height:100%;width:min(500px,94vw);background:var(--surface);
  z-index:31;display:flex;flex-direction:column;
  box-shadow:-20px 0 60px rgba(0,0,0,.22);
  animation:slide .22s cubic-bezier(.16,.84,.44,1);}
@keyframes slide{from{transform:translateX(24px);opacity:.5}}
.dr-head{padding:20px 22px 16px;border-bottom:1px solid var(--line);}
.dr-head-top{display:flex;align-items:center;justify-content:space-between;}
.key.big{font-size:12px;}
.icon-btn{background:none;border:none;color:var(--muted);cursor:pointer;padding:5px;
  border-radius:8px;transition:.12s;}
.icon-btn:hover{background:var(--line2);color:var(--ink);}
.dr-title{font-family:'Space Grotesk';font-weight:600;font-size:19px;line-height:1.3;
  margin:10px 0 12px;letter-spacing:-.02em;color:var(--ink);}
.dr-badges{display:flex;flex-wrap:wrap;gap:7px;align-items:center;}
.badge{font-size:11px;font-weight:600;border:1px solid var(--line);border-radius:7px;
  padding:4px 9px;color:var(--muted);}
.badge.ghost{color:var(--muted);}
.badge.link{display:inline-flex;align-items:center;gap:4px;text-decoration:none;
  color:var(--accent);border-color:rgba(91,95,199,.25);background:rgba(91,95,199,.06);}
.badge.pipeline-badge{color:#0d9488;border-color:rgba(13,148,136,.3);background:rgba(13,148,136,.08);
  font-size:10px;letter-spacing:.04em;}

.dr-scroll{flex:1;overflow-y:auto;padding:18px 22px 22px;}
.meta-grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px 16px;margin-bottom:16px;}
.meta{display:flex;flex-direction:column;gap:3px;}
.meta-k{font-size:10px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted2);font-weight:600;}
.meta-v{font-size:13px;font-weight:500;color:var(--ink);}
.dr-desc{font-size:13px;line-height:1.6;color:var(--ink2);background:var(--line2);
  border:1px solid var(--line);border-radius:11px;padding:12px 14px;margin:0 0 16px;}

.banner{display:block;font-size:12.5px;border-radius:11px;padding:11px 13px;margin-bottom:14px;}
.banner.err{background:#fef2f2;color:#b91c1c;display:flex;gap:8px;align-items:flex-start;}
.banner.block{background:#fff1f3;color:#9f1239;border:1px solid #fecdd3;}
.ask{margin-bottom:14px;}
.ask-q{font-size:12.5px;margin-bottom:8px;}

.sect{border:1px solid var(--line);border-radius:12px;margin-bottom:10px;overflow:hidden;}
.sect-head{width:100%;display:flex;align-items:center;gap:8px;background:var(--line2);
  border:none;cursor:pointer;padding:11px 14px;font-family:inherit;color:var(--ink);transition:.12s;}
.sect-head:hover{background:#edf0f5;}
.sect-title{font-size:13px;font-weight:600;flex:1;text-align:left;}
.sect-body{padding:8px 16px 15px;}

.md{font-size:12.8px;line-height:1.65;color:var(--ink2);}
.md-h{font-family:'Space Grotesk';font-size:13px;font-weight:600;margin:14px 0 5px;color:var(--ink);}
.md-h:first-child{margin-top:5px;}
.md-p{margin:6px 0;}
.md-ul{margin:5px 0;padding-left:18px;}
.md-ul li{margin:3px 0;}

.comment{margin:18px 0 4px;}
.comment-row{display:flex;gap:9px;}
.inp{flex:1;font-family:inherit;font-size:13px;border:1px solid var(--line);border-radius:10px;
  padding:9px 12px;color:var(--ink);background:var(--surface);width:100%;transition:.12s;}
.inp:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-glow);}
.ta{width:100%;font-family:inherit;font-size:13px;border:1px solid var(--line);border-radius:10px;
  padding:9px 12px;resize:vertical;color:var(--ink);background:var(--surface);transition:.12s;}
.ta:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-glow);}
.hint{font-size:11px;color:var(--muted2);display:block;margin-top:6px;}
.hint.mb{margin-bottom:12px;}
.last-action{margin-top:16px;font-size:11.5px;color:var(--muted2);border-top:1px dashed var(--line);padding-top:10px;}

.dr-foot{border-top:1px solid var(--line);padding:14px 22px;display:flex;gap:9px;
  justify-content:flex-end;background:var(--surface);}
.foot-run{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--muted);}

/* ── modal ── */
.modal{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:31;
  width:min(440px,94vw);background:var(--surface);border-radius:18px;padding:22px;
  box-shadow:0 32px 80px rgba(0,0,0,.22),0 8px 24px rgba(0,0,0,.12);
  max-height:90vh;overflow-y:auto;border:1px solid var(--line);}
.modal-title{font-family:'Space Grotesk';font-weight:700;font-size:18px;color:var(--ink);}
.lbl{display:block;font-size:11px;font-weight:700;color:var(--muted2);letter-spacing:.04em;
  text-transform:uppercase;margin:14px 0 5px;}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
.modal-foot{display:flex;justify-content:flex-end;gap:9px;margin-top:20px;}

/* ── toast ── */
.toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:40;
  background:linear-gradient(135deg,var(--accent),var(--accent2));color:#fff;
  font-size:13px;font-weight:600;padding:11px 20px;border-radius:12px;
  box-shadow:0 8px 32px var(--accent-glow),0 2px 8px rgba(0,0,0,.2);animation:up .22s;}
@keyframes up{from{transform:translate(-50%,10px);opacity:0}}

/* ── scrollbars ── */
.col-body::-webkit-scrollbar,.dr-scroll::-webkit-scrollbar,.board::-webkit-scrollbar{height:6px;width:6px;}
.col-body::-webkit-scrollbar-thumb,.dr-scroll::-webkit-scrollbar-thumb,.board::-webkit-scrollbar-thumb{
  background:var(--line);border-radius:99px;}

/* ── drag & drop ── */
.card.dragging{opacity:.35;box-shadow:none;transform:scale(.94);}
.col.drag-over .col-body{background:rgba(91,95,199,.05);border-radius:12px;
  outline:2px dashed var(--accent);outline-offset:-2px;}
.col.drag-over .col-empty{border-color:var(--accent);opacity:.7;}

/* ── mention picker ── */
.mention-picker{position:absolute;bottom:calc(100% + 5px);left:0;right:0;
  background:var(--surface);border:1px solid var(--line);border-radius:12px;
  box-shadow:0 8px 30px rgba(0,0,0,.14),0 2px 8px rgba(0,0,0,.06);z-index:50;
  overflow:hidden;}
.mention-item{width:100%;display:flex;align-items:center;gap:10px;
  padding:8px 14px;background:none;border:none;cursor:pointer;
  font-family:inherit;font-size:13px;color:var(--ink);text-align:left;transition:.1s;}
.mention-item:hover,.mention-item:focus{background:var(--line2);}
.mention-item .avatar{flex-shrink:0;}

/* ── task chat ── */
.task-chat{display:flex;flex-direction:column;gap:10px;}
.chat-list{display:flex;flex-direction:column;gap:7px;max-height:320px;overflow-y:auto;
  padding:2px 0 4px;scrollbar-width:thin;scrollbar-color:var(--line) transparent;}
.chat-empty{font-size:12px;color:var(--muted2);text-align:center;padding:14px 0;line-height:1.6;margin:0;}
.chat-empty strong{color:var(--accent);}
.chat-compose{display:flex;gap:8px;align-items:flex-end;}
.chat-msg{display:flex;gap:8px;max-width:95%;}
.chat-user{align-self:flex-end;flex-direction:row-reverse;}
.chat-agent{align-self:flex-start;}
.chat-bw{display:flex;flex-direction:column;gap:3px;}
.chat-role{font-size:10.5px;font-weight:700;letter-spacing:.02em;}
.chat-bubble{border-radius:14px;padding:10px 13px;font-size:13px;line-height:1.55;
  background:var(--line2);border:1px solid var(--line);border-radius:14px 14px 14px 4px;}
.chat-bubble-u{background:linear-gradient(135deg,var(--accent),var(--accent2));color:#fff;
  border:none;border-radius:14px 14px 4px 14px;}
.chat-bubble-u .md,.chat-bubble-u .md-h,.chat-bubble-u .md-p,.chat-bubble-u .md-ul{color:#fff;}
.chat-bubble p,.chat-bubble .md-p{margin:0 0 4px;}
.chat-bubble .md-p:last-child{margin:0;}
.chat-ts{font-size:10px;color:var(--muted2);padding:0 3px;}
.chat-sys{align-self:center;font-size:11px;color:var(--muted2);display:flex;align-items:center;
  gap:6px;padding:3px 0;}
.chat-expand{background:none;border:none;font-size:11px;color:var(--accent);cursor:pointer;
  padding:5px 0 0;font-family:inherit;display:block;}
.chat-avatar{display:inline-flex;align-items:center;justify-content:center;
  width:27px;height:27px;border-radius:99px;font-weight:700;border:1px solid;}

/* ── jira comments ── */
.jira-comments-section{margin:18px 0 4px;border:1px solid var(--line);border-radius:12px;overflow:hidden;}
.jira-comments-head{display:flex;align-items:center;gap:7px;padding:10px 14px;
  background:var(--line2);font-size:12.5px;font-weight:600;color:var(--ink2);}
.jira-comments-empty{font-size:12px;color:var(--muted2);padding:12px 14px;margin:0;}
.jira-comments-list{padding:0 14px;}
.jira-comment{padding:12px 0;border-bottom:1px solid var(--line2);}
.jira-comment:last-child{border-bottom:none;}
.jira-comment-head{display:flex;align-items:center;gap:8px;margin-bottom:7px;}
.jira-comment-author{font-size:12.5px;font-weight:600;color:var(--ink);}
.jira-comment-date{margin-left:auto;font-size:11px;color:var(--muted2);}
.jira-comment-body{font-size:13px;line-height:1.6;color:var(--ink2);}
.jira-comment-line{margin:3px 0;}
.jira-comment-line:first-child{margin-top:0;}
.mention-tag{color:var(--accent);font-weight:600;
  background:rgba(91,95,199,.1);border-radius:5px;padding:1px 5px;}

/* ── status select ── */
.status-select{font-family:inherit;font-size:11px;font-weight:600;
  border:1px solid var(--line);border-radius:7px;padding:4px 9px;
  background:var(--surface);cursor:pointer;max-width:170px;color:var(--muted);}
.status-select:focus{outline:none;border-color:var(--accent);}
.status-select:disabled{opacity:.5;cursor:not-allowed;}
`;
