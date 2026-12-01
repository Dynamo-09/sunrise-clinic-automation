import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { isSupabaseEnabled, syncAuthDir, upsertKV } from "./supabase_store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const AUTH_DIR = path.join(__dirname, "auth_info_baileys");
const CONFIG_PATH = path.join(__dirname, "bridge_config.json");

async function main() {
  if (!isSupabaseEnabled()) {
    console.error("Set SUPABASE_URL and SUPABASE_KEY environment variables first.");
    process.exit(1);
  }

  const count = await syncAuthDir(AUTH_DIR);
  console.log(`Uploaded ${count} WhatsApp auth files to Supabase.`);

  if (fs.existsSync(CONFIG_PATH)) {
    const cfg = fs.readFileSync(CONFIG_PATH, "utf8");
    await upsertKV("config:bridge_config.json", cfg);
    console.log("Uploaded bridge_config.json to Supabase.");
  }
}

main().catch((err) => {
  console.error("Seed failed:", err.message);
  process.exit(1);
});
