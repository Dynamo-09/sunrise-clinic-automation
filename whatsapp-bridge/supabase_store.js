import fs from "fs";
import path from "path";
import zlib from "zlib";

const TABLE = "bridge_kv";
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY = process.env.SUPABASE_KEY || "";

let lastHeartbeatAt = 0;

export function isSupabaseEnabled() {
  return Boolean(SUPABASE_URL && SUPABASE_KEY);
}

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

export async function upsertKV(key, value) {
  if (!isSupabaseEnabled()) return false;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}`, {
    method: "POST",
    headers: headers({ Prefer: "resolution=merge-duplicates,return=minimal" }),
    body: JSON.stringify({
      key,
      value: typeof value === "string" ? value : JSON.stringify(value),
      updated_at: new Date().toISOString(),
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase upsertKV(${key}) HTTP ${res.status}: ${text}`);
  }
  return true;
}

export async function deleteByPrefix(prefix) {
  if (!isSupabaseEnabled()) return false;
  const encoded = encodeURIComponent(`${prefix}*`);
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}?key=like.${encoded}`, {
    method: "DELETE",
    headers: headers(),
  });
  return res.ok;
}

export async function pullAllToLocal(authDir, configPath) {
  if (!isSupabaseEnabled()) return { restoredAuthFiles: 0, restoredConfig: false };

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}?select=key,value`, {
    method: "GET",
    headers: headers(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase pullAll HTTP ${res.status}: ${text}`);
  }

  const rows = await res.json();
  let restoredAuthFiles = 0;
  let restoredConfig = false;

  fs.mkdirSync(authDir, { recursive: true });
  for (const row of rows) {
    if (row.key === "auth:bundle_gz" && row.value) {
      const jsonStr = zlib.gunzipSync(Buffer.from(row.value, "base64")).toString("utf8");
      const bundle = JSON.parse(jsonStr);
      for (const [filename, content] of Object.entries(bundle)) {
        if (filename && !filename.includes("..") && !filename.includes("/") && !filename.includes("\\")) {
          fs.writeFileSync(path.join(authDir, filename), content, "utf8");
          restoredAuthFiles++;
        }
      }
    } else if (row.key === "auth:bundle" && row.value && restoredAuthFiles === 0) {
      const bundle = JSON.parse(row.value);
      for (const [filename, content] of Object.entries(bundle)) {
        if (filename && !filename.includes("..") && !filename.includes("/") && !filename.includes("\\")) {
          fs.writeFileSync(path.join(authDir, filename), content, "utf8");
          restoredAuthFiles++;
        }
      }
    } else if (row.key === "config:bridge_config.json" && row.value) {
      fs.writeFileSync(configPath, row.value, "utf8");
      restoredConfig = true;
    }
  }

  return { restoredAuthFiles, restoredConfig };
}

export function buildAuthBundleGz(authDir) {
  if (!fs.existsSync(authDir)) return { count: 0, gzBase64: "" };
  const files = fs.readdirSync(authDir);
  const bundle = {};
  let count = 0;
  for (const file of files) {
    const full = path.join(authDir, file);
    if (!fs.statSync(full).isFile()) continue;
    bundle[file] = fs.readFileSync(full, "utf8");
    count++;
  }
  if (!count) return { count: 0, gzBase64: "" };
  const gzBase64 = zlib.gzipSync(Buffer.from(JSON.stringify(bundle), "utf8")).toString("base64");
  return { count, gzBase64 };
}

export async function syncAuthDir(authDir) {
  if (!isSupabaseEnabled()) return 0;
  const { count, gzBase64 } = buildAuthBundleGz(authDir);
  if (!count) return 0;
  await upsertKV("auth:bundle_gz", gzBase64);
  return count;
}

export async function pushConfig(configObj) {
  if (!isSupabaseEnabled()) return false;
  return upsertKV("config:bridge_config.json", JSON.stringify(configObj, null, 2));
}

export async function heartbeatIfDue() {
  if (!isSupabaseEnabled()) return;
  const now = Date.now();
  if (now - lastHeartbeatAt < 30 * 60 * 1000) return;
  lastHeartbeatAt = now;
  await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}?select=key&limit=1`, {
    method: "GET",
    headers: headers(),
  }).catch(() => {});
}
