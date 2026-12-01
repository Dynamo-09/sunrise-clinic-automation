import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} from "@whiskeysockets/baileys";
import express from "express";
import QRCode from "qrcode";
import pino from "pino";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import {
  isSupabaseEnabled,
  pullAllToLocal,
  syncAuthDir,
  pushConfig,
  deleteByPrefix,
  heartbeatIfDue,
} from "./supabase_store.js";
import { runBuiltInAiAgent, clearAiMemory } from "./ai_agent.js";
import { getDayEvents, findMyBooking } from "./google_workspace.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const CONFIG_PATH = path.join(__dirname, "bridge_config.json");
const AUTH_DIR = path.join(__dirname, "auth_info_baileys");
const CLOUDFLARED_PATHS = [
  "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
  "C:\\Program Files\\cloudflared\\cloudflared.exe",
  "cloudflared",
];

const DEFAULT_CONFIG = {
  aiMode: "auto", // auto | builtin | n8n
  llmBaseUrl: process.env.LLM_BASE_URL || "https://openrouter.ai/api/v1",
  llmModel: process.env.LLM_MODEL || "openrouter/free",
  llmApiKey: "",
  googleCalendarName: process.env.GOOGLE_CALENDAR_NAME || "Sunrise Clinic Appointments",
  googleSpreadsheetId: process.env.GOOGLE_SPREADSHEET_ID || "",
  googleSheetTab: "Bookings",
  googleServiceAccountJson: "",
  n8nWebhookUrl: process.env.N8N_WEBHOOK_URL || "",
  bridgeSecret: crypto.randomBytes(16).toString("hex"),
  requireSecretOnSend: false,
  enableKeywordFilter: true,
  keywords: [
    "hi",
    "hello",
    "hey",
    "namaste",
    "doctor",
    "dr",
    "appointment",
    "book",
    "booking",
    "consultation",
    "clinic",
    "sunrise",
    "slot",
    "schedule",
    "reschedule",
    "cancel",
    "timing",
    "time",
    "fee",
    "fees",
    "checkup",
    "dawai",
    "ilaaj",
    "bukhar",
    "fever",
    "pain",
    "dard",
    "emergency",
  ],
  excludedNumbers: [],
  stopPhrases: ["stop bot", "exit bot", "family chat", "end chat"],
  sessionTimeoutMinutes: 15,
};

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2), "utf8");
    return { ...DEFAULT_CONFIG };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return { ...DEFAULT_CONFIG, ...raw };
  } catch (err) {
    console.error("Failed to read config, using defaults:", err.message);
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(newCfg) {
  config = { ...config, ...newCfg };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");
  pushConfig(config).catch((err) => addLog("error", `Supabase config sync error: ${err.message}`));
  return config;
}

function getEffectiveLlmConfig() {
  return {
    baseUrl: config.llmBaseUrl || process.env.LLM_BASE_URL || "https://openrouter.ai/api/v1",
    model: config.llmModel || process.env.LLM_MODEL || "openrouter/free",
    apiKey: process.env.LLM_API_KEY || config.llmApiKey || "",
  };
}

function getEffectiveGoogleCtx() {
  return {
    serviceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || config.googleServiceAccountJson || "",
    calendarNameOrId: config.googleCalendarName || process.env.GOOGLE_CALENDAR_NAME || "Sunrise Clinic Appointments",
    spreadsheetId: config.googleSpreadsheetId || process.env.GOOGLE_SPREADSHEET_ID || "",
    sheetTabName: config.googleSheetTab || "Bookings",
  };
}

function resolveActiveAiMode() {
  const mode = config.aiMode || "auto";
  const llm = getEffectiveLlmConfig();
  const g = getEffectiveGoogleCtx();
  const builtinReady = Boolean(llm.apiKey && g.serviceAccountJson && g.spreadsheetId);
  if (mode === "builtin") return "builtin";
  if (mode === "n8n") return "n8n";
  return builtinReady ? "builtin" : "n8n";
}

function sanitizeConfigForClient() {
  const llm = getEffectiveLlmConfig();
  const g = getEffectiveGoogleCtx();
  return {
    aiMode: config.aiMode || "auto",
    activeAiMode: resolveActiveAiMode(),
    llmBaseUrl: llm.baseUrl,
    llmModel: llm.model,
    hasLlmApiKey: Boolean(llm.apiKey),
    googleCalendarName: g.calendarNameOrId,
    googleSpreadsheetId: g.spreadsheetId,
    googleSheetTab: g.sheetTabName,
    hasGoogleServiceAccount: Boolean(g.serviceAccountJson),
    n8nWebhookUrl: config.n8nWebhookUrl || "",
    enableKeywordFilter: config.enableKeywordFilter !== false,
    keywords: config.keywords || [],
    excludedNumbers: config.excludedNumbers || [],
    stopPhrases: config.stopPhrases || [],
    sessionTimeoutMinutes: config.sessionTimeoutMinutes || 15,
    requireSecretOnSend: Boolean(config.requireSecretOnSend),
  };
}

async function sendWhatsAppReply(targetJid, text) {
  if (!sock || connectionState !== "open") {
    throw new Error(`WhatsApp is not connected (state: ${connectionState}).`);
  }
  const sent = await sock.sendMessage(targetJid, { text });
  if (sent?.key?.id) {
    bridgeSentMessageIds.add(sent.key.id);
    if (bridgeSentMessageIds.size > 500) {
      const first = bridgeSentMessageIds.values().next().value;
      bridgeSentMessageIds.delete(first);
    }
  }
  addLog("out", `Sent to ${cleanPhoneFromJid(targetJid)}: ${text.slice(0, 90)}`);
  return sent;
}

let config = loadConfig();

// Runtime state
let sock = null;
let connectionState = "starting"; // starting | qr | connecting | open | closed
let latestQrString = null;
let latestQrDataUrl = null;
let connectedUser = null; // { id, name, phone }
let tunnelUrl = null;
let tunnelProcess = null;
let tunnelStatus = "starting";
let reconnectTimer = null;

// Track message IDs sent by this bridge so manual replies by phone owner are detected
const bridgeSentMessageIds = new Set();
// Track active AI sessions per sender key: key -> { expiresAt, phone, name, startedAt }
const activeSessions = new Map();
// Recent logs for dashboard UI
const recentLogs = [];

function addLog(type, message, meta = null) {
  const entry = {
    time: new Date().toLocaleTimeString("en-IN", { hour12: true }),
    type, // info | in | out | skip | error | tunnel
    message,
    meta,
  };
  recentLogs.unshift(entry);
  if (recentLogs.length > 60) recentLogs.pop();
  console.log(`[${entry.time}] [${type.toUpperCase()}] ${message}`);
}

function normalizeDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function isNumberExcluded(phoneDigits) {
  if (!phoneDigits || !Array.isArray(config.excludedNumbers)) return false;
  return config.excludedNumbers.some((entry) => {
    const cleanEntry = normalizeDigits(entry);
    if (!cleanEntry) return false;
    return (
      phoneDigits === cleanEntry ||
      (phoneDigits.length >= 10 &&
        cleanEntry.length >= 10 &&
        phoneDigits.slice(-10) === cleanEntry.slice(-10))
    );
  });
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findMatchingKeyword(text) {
  const lower = String(text || "").toLowerCase().trim();
  if (!lower) return null;
  for (const kw of config.keywords || []) {
    const cleanKw = String(kw || "").trim().toLowerCase();
    if (!cleanKw) continue;
    // Word-boundary match so "hi" does not falsely match "nahi" or "chahiye"
    const regex = new RegExp(`(^|[^a-z0-9])${escapeRegex(cleanKw)}([^a-z0-9]|$)`, "i");
    if (regex.test(lower)) {
      return cleanKw;
    }
  }
  return null;
}

function isStopPhrase(text) {
  const lower = String(text || "").toLowerCase().trim();
  return (config.stopPhrases || []).some((p) => {
    const clean = String(p || "").trim().toLowerCase();
    return clean && lower.includes(clean);
  });
}

function extractMessageText(msg) {
  const m = msg?.message;
  if (!m) return "";
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage?.caption) return m.imageMessage.caption;
  if (m.videoMessage?.caption) return m.videoMessage.caption;
  if (m.ephemeralMessage?.message) {
    return extractMessageText({ message: m.ephemeralMessage.message });
  }
  if (m.viewOnceMessage?.message) {
    return extractMessageText({ message: m.viewOnceMessage.message });
  }
  if (m.viewOnceMessageV2?.message) {
    return extractMessageText({ message: m.viewOnceMessageV2.message });
  }
  return "";
}

function cleanPhoneFromJid(jid) {
  if (!jid) return "";
  return String(jid).split("@")[0].split(":")[0].replace(/\D/g, "");
}

function toTargetJid(to) {
  const raw = String(to || "").trim();
  if (!raw) return "";
  if (raw.includes("@")) return raw;
  const digits = normalizeDigits(raw);
  if (!digits) return "";
  return `${digits}@s.whatsapp.net`;
}

function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [k, v] of activeSessions.entries()) {
    if (v.expiresAt <= now) activeSessions.delete(k);
  }
}

async function forwardToN8n(payload) {
  if (!config.n8nWebhookUrl) {
    addLog("error", "n8n Webhook URL is not set yet. Paste it in the dashboard!");
    return { ok: false, error: "n8nWebhookUrl not configured" };
  }
  try {
    const res = await fetch(config.n8nWebhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const bodyText = await res.text();
    if (!res.ok) {
      addLog("error", `n8n webhook returned HTTP ${res.status}`, bodyText.slice(0, 200));
      return { ok: false, status: res.status, body: bodyText };
    }
    addLog("info", `Forwarded to n8n (${payload.phone}) -> HTTP ${res.status}`);
    return { ok: true, status: res.status, body: bodyText };
  } catch (err) {
    addLog("error", `Failed to reach n8n webhook: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

let authSyncTimer = null;
function scheduleAuthSync() {
  if (!isSupabaseEnabled()) return;
  if (authSyncTimer) clearTimeout(authSyncTimer);
  authSyncTimer = setTimeout(() => {
    syncAuthDir(AUTH_DIR).catch((err) => addLog("error", `Supabase auth sync error: ${err.message}`));
  }, 1500);
}

async function connectWhatsApp() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  connectionState = "connecting";
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const origSet = state.keys.set.bind(state.keys);
  state.keys.set = async (data) => {
    await origSet(data);
    scheduleAuthSync();
  };
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    browser: Browsers.windows("Chrome"),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  sock.ev.on("creds.update", async () => {
    await saveCreds();
    scheduleAuthSync();
  });

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      latestQrString = qr;
      latestQrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
      connectionState = "qr";
      addLog("info", "New QR code ready. Scan with WhatsApp -> Linked Devices.");
    }

    if (connection === "open") {
      latestQrString = null;
      latestQrDataUrl = null;
      connectionState = "open";
      const rawId = sock.user?.id || "";
      connectedUser = {
        id: rawId,
        name: sock.user?.name || "Clinic WhatsApp",
        phone: cleanPhoneFromJid(rawId),
      };
      addLog("info", `WhatsApp Connected as +${connectedUser.phone} (${connectedUser.name})`);
    }

    if (connection === "close") {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      connectionState = "closed";
      connectedUser = null;
      addLog(
        "error",
        `WhatsApp disconnected (code: ${statusCode || "unknown"}). ${
          shouldReconnect ? "Reconnecting in 3s..." : "Logged out — scan QR again."
        }`
      );

      if (statusCode === DisconnectReason.loggedOut) {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        deleteByPrefix("auth:").catch(() => {});
        latestQrDataUrl = null;
        reconnectTimer = setTimeout(connectWhatsApp, 1500);
      } else if (shouldReconnect) {
        reconnectTimer = setTimeout(connectWhatsApp, 3000);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    cleanupExpiredSessions();

    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        const remoteJid = msg.key?.remoteJid || "";
        if (
          !remoteJid ||
          remoteJid.endsWith("@g.us") ||
          remoteJid === "status@broadcast" ||
          remoteJid.endsWith("@newsletter")
        ) {
          continue;
        }

        // Ignore protocol/reaction/system stub messages
        const text = extractMessageText(msg).trim();
        if (!text) continue;

        const altJid = msg.key?.remoteJidAlt || remoteJid;
        const phone = cleanPhoneFromJid(altJid) || cleanPhoneFromJid(remoteJid);
        const chatKey = phone || remoteJid;

        // Handle messages sent FROM this phone
        if (msg.key?.fromMe) {
          // If this wasn't sent by our bridge API, a human manually typed from the phone!
          if (!bridgeSentMessageIds.has(msg.key.id)) {
            if (activeSessions.has(chatKey)) {
              activeSessions.delete(chatKey);
              clearAiMemory(chatKey);
              addLog(
                "skip",
                `Manual reply detected from phone to ${chatKey} — paused AI session for this chat.`
              );
            }
          }
          continue;
        }

        // Exclusion filter (family/personal VIP numbers)
        if (isNumberExcluded(phone)) {
          addLog("skip", `Ignored excluded number ${phone}: "${text.slice(0, 40)}"`);
          continue;
        }

        // Stop phrase check
        if (isStopPhrase(text)) {
          activeSessions.delete(chatKey);
          clearAiMemory(chatKey);
          addLog("skip", `Stop phrase from ${phone} — AI session ended.`);
          continue;
        }

        // Option B: Keyword / Intent + Active Session check
        let matchedReason = "filter_disabled";
        if (config.enableKeywordFilter) {
          const matchedKw = findMatchingKeyword(text);
          const hasActiveSession = activeSessions.has(chatKey);

          if (matchedKw) {
            matchedReason = `keyword:${matchedKw}`;
          } else if (hasActiveSession) {
            matchedReason = "active_session";
          } else {
            addLog(
              "skip",
              `Ignored non-clinic chat from ${phone}: "${text.slice(0, 50)}"`
            );
            continue;
          }

          // Refresh 15-minute active conversation window
          const ttlMs = Math.max(1, Number(config.sessionTimeoutMinutes || 15)) * 60 * 1000;
          activeSessions.set(chatKey, {
            phone,
            replyTo: remoteJid,
            name: msg.pushName || "Patient",
            startedAt: activeSessions.get(chatKey)?.startedAt || new Date().toISOString(),
            expiresAt: Date.now() + ttlMs,
          });
        }

        addLog("in", `From ${phone} (${msg.pushName || "Patient"}) [${matchedReason}]: ${text}`);

        if (resolveActiveAiMode() === "builtin") {
          try {
            const replyText = await runBuiltInAiAgent({
              chatKey,
              patientPhone: phone,
              userMessage: text,
              llmConfig: getEffectiveLlmConfig(),
              googleCtx: getEffectiveGoogleCtx(),
              logFn: addLog,
            });
            await sendWhatsAppReply(remoteJid, replyText);
          } catch (aiErr) {
            addLog("error", `Built-in AI error: ${aiErr.message}`);
          }
          continue;
        }

        // Ensure tunnel URL is ready before forwarding so n8n never gets an empty reply_url
        if (!tunnelUrl) {
          if (tunnelStatus === "stopped") {
            startCloudflareTunnel();
          }
          for (let i = 0; i < 16 && !tunnelUrl; i++) {
            await new Promise((r) => setTimeout(r, 500));
          }
        }

        const payload = {
          phone,
          reply_to: remoteJid,
          patient_wa_name: msg.pushName || "Patient",
          text,
          matched_reason: matchedReason,
          reply_url: tunnelUrl ? `${tunnelUrl}/send` : "",
          timestamp: new Date().toISOString(),
        };

        await forwardToN8n(payload);
      } catch (err) {
        addLog("error", `Error processing incoming message: ${err.message}`);
      }
    }
  });
}

let tunnelRestartTimer = null;
let tunnelStopping = false;

function startCloudflareTunnel() {
  const staticUrl = (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL || "").replace(
    /\/+$/,
    ""
  );
  if (staticUrl) {
    tunnelUrl = staticUrl;
    tunnelStatus = "cloud_static";
    addLog("tunnel", `Static Cloud URL active: ${tunnelUrl}`);
    return;
  }
  if (process.argv.includes("--no-tunnel")) {
    tunnelStatus = "disabled";
    return;
  }
  if (tunnelRestartTimer) {
    clearTimeout(tunnelRestartTimer);
    tunnelRestartTimer = null;
  }
  if (tunnelProcess) {
    try {
      tunnelStopping = true;
      tunnelProcess.kill();
    } catch {}
    tunnelProcess = null;
  }

  let exe = null;
  for (const candidate of CLOUDFLARED_PATHS) {
    if (candidate === "cloudflared" || fs.existsSync(candidate)) {
      exe = candidate;
      break;
    }
  }
  if (!exe) {
    tunnelStatus = "not_installed";
    addLog("error", "cloudflared not found. Public tunnel disabled.");
    return;
  }

  tunnelStopping = false;
  tunnelStatus = "starting";
  tunnelUrl = null;
  let lastStderr = "";

  const proc = spawn(
    exe,
    ["tunnel", "--url", `http://localhost:${PORT}`, "--protocol", "http2", "--no-autoupdate"],
    {
      windowsHide: true,
    }
  );
  tunnelProcess = proc;

  const handleOutput = (chunk) => {
    const text = chunk.toString();
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length) lastStderr = lines[lines.length - 1].slice(0, 180);
    const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
    if (match && match[0] !== tunnelUrl) {
      tunnelUrl = match[0];
      tunnelStatus = "running";
      addLog("tunnel", `Public Tunnel URL ready: ${tunnelUrl}`);
    }
  };

  proc.stdout.on("data", handleOutput);
  proc.stderr.on("data", handleOutput);
  proc.on("exit", (code) => {
    if (tunnelProcess === proc) tunnelProcess = null;
    tunnelStatus = "stopped";
    tunnelUrl = null;
    if (tunnelStopping) return;
    addLog(
      "error",
      `Cloudflare tunnel exited (code ${code})${lastStderr ? `: ${lastStderr}` : ""}. Retrying in 4s...`
    );
    tunnelRestartTimer = setTimeout(startCloudflareTunnel, 4000);
  });
}

// Express API
const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/status", (req, res) => {
  cleanupExpiredSessions();
  res.json({
    connectionState,
    connectedUser,
    qrDataUrl: latestQrDataUrl,
    tunnelUrl,
    tunnelStatus,
    config: sanitizeConfigForClient(),
    activeSessions: Array.from(activeSessions.entries()).map(([key, v]) => ({
      key,
      ...v,
      minutesLeft: Math.max(1, Math.round((v.expiresAt - Date.now()) / 60000)),
    })),
    logs: recentLogs,
  });
});

app.post("/api/config", (req, res) => {
  const {
    aiMode,
    llmBaseUrl,
    llmModel,
    llmApiKey,
    googleCalendarName,
    googleSpreadsheetId,
    googleSheetTab,
    googleServiceAccountJson,
    n8nWebhookUrl,
    enableKeywordFilter,
    keywords,
    excludedNumbers,
    stopPhrases,
    sessionTimeoutMinutes,
    requireSecretOnSend,
  } = req.body || {};

  const updates = {};
  if (["auto", "builtin", "n8n"].includes(aiMode)) updates.aiMode = aiMode;
  if (typeof llmBaseUrl === "string" && llmBaseUrl.trim()) updates.llmBaseUrl = llmBaseUrl.trim();
  if (typeof llmModel === "string" && llmModel.trim()) updates.llmModel = llmModel.trim();
  if (typeof llmApiKey === "string" && llmApiKey.trim()) updates.llmApiKey = llmApiKey.trim();
  if (typeof googleCalendarName === "string" && googleCalendarName.trim()) {
    updates.googleCalendarName = googleCalendarName.trim();
  }
  if (typeof googleSpreadsheetId === "string") {
    updates.googleSpreadsheetId = googleSpreadsheetId.trim();
  }
  if (typeof googleSheetTab === "string" && googleSheetTab.trim()) {
    updates.googleSheetTab = googleSheetTab.trim();
  }
  if (typeof googleServiceAccountJson === "string" && googleServiceAccountJson.trim()) {
    updates.googleServiceAccountJson = googleServiceAccountJson.trim();
  }
  if (typeof n8nWebhookUrl === "string") updates.n8nWebhookUrl = n8nWebhookUrl.trim();
  if (typeof enableKeywordFilter === "boolean") updates.enableKeywordFilter = enableKeywordFilter;
  if (typeof requireSecretOnSend === "boolean") updates.requireSecretOnSend = requireSecretOnSend;
  if (Array.isArray(keywords)) {
    updates.keywords = keywords.map((k) => String(k).trim()).filter(Boolean);
  }
  if (Array.isArray(excludedNumbers)) {
    updates.excludedNumbers = excludedNumbers.map((n) => String(n).trim()).filter(Boolean);
  }
  if (Array.isArray(stopPhrases)) {
    updates.stopPhrases = stopPhrases.map((s) => String(s).trim()).filter(Boolean);
  }
  if (sessionTimeoutMinutes !== undefined) {
    updates.sessionTimeoutMinutes = Math.max(1, Number(sessionTimeoutMinutes) || 15);
  }

  saveConfig(updates);
  addLog("info", `Bridge settings saved (mode: ${resolveActiveAiMode()}).`);
  res.json({ ok: true, config: sanitizeConfigForClient() });
});

app.post("/api/pairing-code", async (req, res) => {
  try {
    if (!sock || connectionState === "open") {
      return res.status(400).json({ ok: false, error: "Already connected or socket not ready." });
    }
    const phoneDigits = normalizeDigits(req.body?.phone);
    if (phoneDigits.length < 10) {
      return res
        .status(400)
        .json({ ok: false, error: "Enter full number with country code, e.g. 919876543210" });
    }
    const code = await sock.requestPairingCode(phoneDigits);
    addLog("info", `Generated 8-digit pairing code for +${phoneDigits}: ${code}`);
    res.json({ ok: true, code });
  } catch (err) {
    addLog("error", `Pairing code error: ${err.message}`);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/logout", async (req, res) => {
  try {
    if (sock) {
      await sock.logout().catch(() => {});
    }
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    await deleteByPrefix("auth:").catch(() => {});
    connectedUser = null;
    latestQrDataUrl = null;
    connectionState = "starting";
    addLog("info", "Logged out of current WhatsApp number. Generating new QR...");
    setTimeout(connectWhatsApp, 1000);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/clear-sessions", (req, res) => {
  const key = req.body?.key;
  if (key) {
    activeSessions.delete(key);
    clearAiMemory(key);
    addLog("info", `Cleared AI chat session for ${key}`);
  } else {
    activeSessions.clear();
    clearAiMemory();
    addLog("info", "Cleared all active AI chat sessions");
  }
  res.json({ ok: true });
});

app.post("/api/test-google", async (req, res) => {
  try {
    const g = getEffectiveGoogleCtx();
    const today = new Date().toISOString().slice(0, 10);
    const cal = await getDayEvents(g, {
      day_start: `${today}T00:00:00+05:30`,
      day_end: `${today}T23:59:59+05:30`,
    });
    const sheet = await findMyBooking(g, { phone: "918334956021" });
    addLog("info", `Google test OK: calendar=${cal.calendarId}, sheet rows checked.`);
    res.json({
      ok: true,
      calendarId: cal.calendarId,
      todayEventsCount: cal.count,
      bookingsForTestNumber: sheet.bookings.length,
    });
  } catch (err) {
    addLog("error", `Google test failed: ${err.message}`);
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post("/api/test-ai", async (req, res) => {
  try {
    const reply = await runBuiltInAiAgent({
      chatKey: "dashboard-test",
      patientPhone: "918334956021",
      userMessage: req.body?.text || "Hi, mujhe doctor se appointment chahiye",
      llmConfig: getEffectiveLlmConfig(),
      googleCtx: getEffectiveGoogleCtx(),
      logFn: addLog,
    });
    clearAiMemory("dashboard-test");
    res.json({ ok: true, reply });
  } catch (err) {
    addLog("error", `Built-in AI test failed: ${err.message}`);
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post("/api/restart-tunnel", (req, res) => {
  addLog("info", "Manual tunnel restart requested.");
  startCloudflareTunnel();
  res.json({ ok: true });
});

app.post("/api/test-webhook", async (req, res) => {
  const sample = {
    phone: "918334956021",
    reply_to: "918334956021@s.whatsapp.net",
    patient_wa_name: "Test Patient",
    text: req.body?.text || "Hi, Mujhe Doctor se appointment chahiye",
    matched_reason: "manual_test",
    reply_url: tunnelUrl ? `${tunnelUrl}/send` : "",
    timestamp: new Date().toISOString(),
  };
  const result = await forwardToN8n(sample);
  res.json(result);
});

async function handleSendMessage(req, res) {
  if (config.requireSecretOnSend) {
    const provided = req.headers["x-bridge-secret"] || req.query.secret || req.body?.secret;
    if (provided !== config.bridgeSecret) {
      return res.status(401).json({ ok: false, error: "Invalid bridge secret" });
    }
  }

  if (!sock || connectionState !== "open") {
    return res.status(503).json({
      ok: false,
      error: `WhatsApp is not connected (state: ${connectionState}). Scan QR at http://localhost:${PORT}`,
    });
  }

  const toRaw = req.body?.to || req.body?.reply_to || req.body?.phone;
  const text = String(req.body?.text || req.body?.message || "").trim();
  const targetJid = toTargetJid(toRaw);

  if (!targetJid || !text) {
    addLog("error", `/send 400 invalid body: ${JSON.stringify(req.body || {}).slice(0, 180)}`);
    return res.status(400).json({
      ok: false,
      error: "Both 'to' (phone or JID) and 'text' are required.",
    });
  }

  try {
    const sent = await sendWhatsAppReply(targetJid, text);
    res.json({
      ok: true,
      to: targetJid,
      messageId: sent?.key?.id || null,
    });
  } catch (err) {
    addLog("error", `Failed sending WhatsApp message to ${targetJid}: ${err.message}`);
    res.status(500).json({ ok: false, error: err.message });
  }
}

app.post("/send", handleSendMessage);
app.post("/api/send", handleSendMessage);

app.get("/health", (req, res) => {
  heartbeatIfDue();
  res.json({
    ok: true,
    connectionState,
    phone: connectedUser?.phone || null,
    tunnelUrl,
    storage: isSupabaseEnabled() ? "supabase" : "local",
  });
});

app.listen(PORT, async () => {
  addLog("info", `Sunrise Clinic WhatsApp Bridge running at http://localhost:${PORT}`);
  if (isSupabaseEnabled()) {
    try {
      const restored = await pullAllToLocal(AUTH_DIR, CONFIG_PATH);
      config = loadConfig();
      addLog(
        "info",
        `Supabase sync ready (restored ${restored.restoredAuthFiles} auth files, config=${restored.restoredConfig})`
      );
    } catch (err) {
      addLog("error", `Supabase initial restore error: ${err.message}`);
    }
  }
  startCloudflareTunnel();
  connectWhatsApp().catch((err) => addLog("error", `Startup error: ${err.message}`));
});

process.on("SIGINT", () => {
  if (tunnelProcess) tunnelProcess.kill();
  process.exit(0);
});
