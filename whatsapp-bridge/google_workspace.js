import crypto from "crypto";

const SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/spreadsheets",
].join(" ");

let cachedToken = null;
let cachedTokenExpiry = 0;
let cachedCalendarId = null;

function base64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function parseServiceAccount(rawJsonOrObj) {
  if (!rawJsonOrObj) return null;
  if (typeof rawJsonOrObj === "object") return rawJsonOrObj;
  const trimmed = String(rawJsonOrObj).trim();
  if (!trimmed) return null;
  return JSON.parse(trimmed);
}

export function extractSpreadsheetId(urlOrId) {
  const s = String(urlOrId || "").trim();
  if (!s) return "";
  const match = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : s;
}

export async function getGoogleAccessToken(serviceAccountRaw) {
  const sa = parseServiceAccount(serviceAccountRaw);
  if (!sa?.client_email || !sa?.private_key) {
    throw new Error("Google Service Account JSON is missing client_email or private_key.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedTokenExpiry - 60 > nowSec) {
    return cachedToken;
  }

  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: SCOPES,
      aud: sa.token_uri || "https://oauth2.googleapis.com/token",
      exp: nowSec + 3600,
      iat: nowSec,
    })
  );

  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(sa.private_key));
  const assertion = `${signingInput}.${signature}`;

  const res = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Google OAuth token failed: ${JSON.stringify(data)}`);
  }

  cachedToken = data.access_token;
  cachedTokenExpiry = nowSec + Number(data.expires_in || 3600);
  return cachedToken;
}

async function googleFetch(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    throw new Error(`Google API ${res.status}: ${json?.error?.message || text}`);
  }
  return json;
}

export async function resolveCalendarId(token, calendarNameOrId = "Sunrise Clinic Appointments") {
  const target = String(calendarNameOrId || "primary").trim();
  if (target === "primary" || target.includes("@")) return target;
  if (cachedCalendarId && cachedCalendarId.query === target) return cachedCalendarId.id;

  const list = await googleFetch(
    "https://www.googleapis.com/calendar/v3/users/me/calendarList",
    token
  );
  const items = list?.items || [];
  const exact = items.find(
    (c) => String(c.summary || "").trim().toLowerCase() === target.toLowerCase()
  );
  if (exact) {
    cachedCalendarId = { query: target, id: exact.id };
    return exact.id;
  }

  // Fallback to primary if only one calendar or calendar not yet found by exact summary
  if (items.length === 1) {
    cachedCalendarId = { query: target, id: items[0].id };
    return items[0].id;
  }
  throw new Error(
    `Calendar "${target}" not found in Service Account's calendarList. Make sure you shared "${target}" with the Service Account email!`
  );
}

export async function getDayEvents(ctx, { day_start, day_end }) {
  const token = await getGoogleAccessToken(ctx.serviceAccountJson);
  const calId = await resolveCalendarId(token, ctx.calendarNameOrId);
  const params = new URLSearchParams({
    timeMin: day_start,
    timeMax: day_end,
    singleEvents: "true",
    orderBy: "startTime",
    timeZone: "Asia/Kolkata",
  });
  const data = await googleFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events?${params}`,
    token
  );
  // Compact output keeps LLM prompt size small and fast
  const events = (data?.items || []).map((ev) => ({
    id: ev.id,
    summary: ev.summary || "(No title)",
    start: ev.start?.dateTime || ev.start?.date,
    end: ev.end?.dateTime || ev.end?.date,
  }));
  return { calendarId: calId, count: events.length, events };
}

export async function bookAppointment(ctx, { title, description, slot_start, slot_end }) {
  const token = await getGoogleAccessToken(ctx.serviceAccountJson);
  const calId = await resolveCalendarId(token, ctx.calendarNameOrId);

  const created = await googleFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events`,
    token,
    {
      method: "POST",
      body: JSON.stringify({
        summary: title,
        description: description || "",
        start: { dateTime: slot_start, timeZone: "Asia/Kolkata" },
        end: { dateTime: slot_end, timeZone: "Asia/Kolkata" },
      }),
    }
  );
  return {
    ok: true,
    event_id: created.id,
    summary: created.summary,
    start: created.start?.dateTime,
    end: created.end?.dateTime,
    htmlLink: created.htmlLink,
  };
}

export async function cancelEvent(ctx, { event_id }) {
  const token = await getGoogleAccessToken(ctx.serviceAccountJson);
  const calId = await resolveCalendarId(token, ctx.calendarNameOrId);
  await googleFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
      calId
    )}/events/${encodeURIComponent(event_id)}`,
    token,
    { method: "DELETE" }
  );
  return { ok: true, deleted_event_id: event_id };
}

export async function logBooking(
  ctx,
  { start_iso, date, time, patient_name, phone, problem, event_id }
) {
  const token = await getGoogleAccessToken(ctx.serviceAccountJson);
  const sheetId = extractSpreadsheetId(ctx.spreadsheetId);
  if (!sheetId) throw new Error("Google Spreadsheet ID is not configured.");

  const tab = ctx.sheetTabName || "Bookings";
  const range = encodeURIComponent(`${tab}!A:I`);
  const row = [
    start_iso || "",
    date || "",
    time || "",
    patient_name || "",
    phone || "",
    problem || "",
    "Booked",
    event_id || "",
    "No",
  ];

  const data = await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}/values/${range}:append?valueInputOption=USER_ENTERED`,
    token,
    {
      method: "POST",
      body: JSON.stringify({ values: [row] }),
    }
  );
  return { ok: true, updatedRange: data?.updates?.updatedRange || tab };
}

export async function findMyBooking(ctx, { phone }) {
  const token = await getGoogleAccessToken(ctx.serviceAccountJson);
  const sheetId = extractSpreadsheetId(ctx.spreadsheetId);
  if (!sheetId) throw new Error("Google Spreadsheet ID is not configured.");

  const tab = ctx.sheetTabName || "Bookings";
  const range = encodeURIComponent(`${tab}!A:I`);
  const data = await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${range}`,
    token
  );

  const rows = data?.values || [];
  if (rows.length <= 1) return { bookings: [] };

  const targetDigits = String(phone || "").replace(/\D/g, "");
  const bookings = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rowPhone = String(r[4] || "").replace(/\D/g, "");
    const status = String(r[6] || "").trim().toLowerCase();
    const matchesPhone =
      targetDigits &&
      rowPhone &&
      (rowPhone === targetDigits ||
        (rowPhone.length >= 10 &&
          targetDigits.length >= 10 &&
          rowPhone.slice(-10) === targetDigits.slice(-10)));
    if (matchesPhone && status === "booked") {
      bookings.push({
        rowNumber: i + 1,
        start_iso: r[0] || "",
        date: r[1] || "",
        time: r[2] || "",
        patient_name: r[3] || "",
        phone: r[4] || "",
        problem: r[5] || "",
        status: r[6] || "",
        event_id: r[7] || "",
      });
    }
  }
  return { bookings };
}

export async function markCancelled(ctx, { event_id }) {
  const token = await getGoogleAccessToken(ctx.serviceAccountJson);
  const sheetId = extractSpreadsheetId(ctx.spreadsheetId);
  if (!sheetId) throw new Error("Google Spreadsheet ID is not configured.");

  const tab = ctx.sheetTabName || "Bookings";
  const range = encodeURIComponent(`${tab}!A:I`);
  const data = await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${range}`,
    token
  );

  const rows = data?.values || [];
  let updatedRows = 0;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][7] || "").trim() === String(event_id || "").trim()) {
      const cellRange = encodeURIComponent(`${tab}!G${i + 1}`);
      await googleFetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          sheetId
        )}/values/${cellRange}?valueInputOption=USER_ENTERED`,
        token,
        {
          method: "PUT",
          body: JSON.stringify({ values: [["Cancelled"]] }),
        }
      );
      updatedRows++;
    }
  }
  return { ok: true, updatedRows };
}
