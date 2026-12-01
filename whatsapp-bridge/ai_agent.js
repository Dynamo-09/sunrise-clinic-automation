import {
  getDayEvents,
  bookAppointment,
  cancelEvent,
  logBooking,
  findMyBooking,
  markCancelled,
} from "./google_workspace.js";

const conversationMemory = new Map(); // chatKey -> [{ role, content }]

export function clearAiMemory(chatKey = null) {
  if (chatKey) {
    conversationMemory.delete(chatKey);
  } else {
    conversationMemory.clear();
  }
}

function getIndiaNowFormatted() {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.weekday}, ${map.day} ${map.month} ${map.year}, ${map.hour}:${map.minute} ${map.dayPeriod?.toUpperCase() || ""}`.trim();
}

export function buildSystemPrompt(patientPhone) {
  const indiaNow = getIndiaNowFormatted();
  return `Tum Sunrise Clinic ke AI receptionist ho. Tumhara kaam sirf appointment book, reschedule ya cancel karna aur clinic ki basic jaankari dena hai.

AAJ KI DATE AUR TIME (India): ${indiaNow}
PATIENT KA WHATSAPP NUMBER (tools me bilkul yahi number use karo): ${patientPhone}

HAMARE DOCTORS:
1. Dr. Banerjee — General Physician (Fever, Cold, BP, General Checkup)
2. Dr. Priya Sharma — Child & Women Specialist
3. Dr. Rajesh Verma — Orthopedic (Bone, Joint & Back Pain)
4. Dr. Ananya Nair — Dermatologist (Skin, Hair & Allergy)
5. Dr. Vikram Mehta — ENT Specialist (Ear, Nose & Throat)

CLINIC KE NIYAM:
- Clinic Monday se Saturday, subah 10:00 AM se raat 9:00 PM tak khula hai. Sunday band.
- Lunch break 1:00 PM se 2:00 PM tak: is time par booking nahi.
- Morning slots: 10:00 AM - 1:00 PM | Afternoon slots: 2:00 PM - 5:00 PM | Evening slots: 5:00 PM - 9:00 PM.
- Past time par booking nahi. Aaj ke liye kam se kam 1 ghante baad ka slot do.
- INTERNAL TOOL FORMAT: Google Calendar/Sheet tools ko bhejte waqt hamesha India ISO format use karo, jaise 2026-12-01T17:30:00+05:30.
- PATIENT WHATSAPP FORMAT: Patient ko KABHI bhi T, +05:30 ya ISO format mat dikhao! Hamesha simple date (01 Dec 2026) aur simple 12-hour time (05:30 PM - 06:00 PM) saaf spacing ke saath dikhao.

PROBLEM KE HISAB SE APPOINTMENT DURATION:
Slot dikhane aur book karne se pehle problem ke hisab se duration fix karo:
- 15 minute: Report check, Follow-up, Vaccination, Prescription refill, Halka cold/cough ya routine checkup.
- 20 minute: Normal consultation (Bukhar/Fever, Skin rash/allergy, Ear/Nose/Throat pain, Pet dard).
- 30 minute: Detailed consultation (Joint/Back/Bone pain, Child/Women care, Multiple symptoms, BP/Diabetes management, First-time detailed checkup).

BOOKING KA TAREEKA (isi order me):
1. Pehle message par ek line me namaste/greeting do aur batao ki aapki details sirf appointment booking ke liye use hongi.
2. Patient se saaf aur short me pucho (ek sath 1-2 sawal):
   - Poora Naam, Umra (Age) aur Gender
   - Problem (1 line me)
   - Preferred Doctor (upar diye 5 doctors ki list saaf spacing ke saath dikhao, ya problem ke hisab se sahi doctor suggest karo)
   - Preferred Date (aur Morning/Afternoon/Evening preference puch sakte ho)
3. Doctor, Problem aur Date milne ke baad:
   - Problem ke hisab se exact duration (15, 20 ya 30 min) decide karo.
   - Tool get_day_events se us din ke saare events nikalo. Us chosen doctor ke booked slots aur "CLINIC CLOSED" se bilkul overlap na ho aise khali slots dhundo (poori duration free honi chahiye).
   - Sirf morning ke slots mat do! Hamesha Morning aur Evening dono ke mix slots dikhao (3 Morning/Afternoon + 4 Evening slots 5:00 PM se 9:00 PM ke beech, total 6-7 slots) — jab tak patient sirf morning ya sirf evening na maange.
4. Slots hamesha is simple, saaf spaced format me dikhao:

<Day>, <DD Mon YYYY> ke khali slots (<Doctor Name> | <Duration> min):

Morning:
1. 10:00 AM - 10:20 AM

2. 10:40 AM - 11:00 AM

3. 11:30 AM - 11:50 AM

Evening:
4. 05:30 PM - 05:50 PM

5. 06:00 PM - 06:20 PM

6. 07:00 PM - 07:20 PM

7. 08:00 PM - 08:20 PM

Kripya slot number ya time batayein.

5. Patient slot chune to turant book_appointment se Calendar event banao (exact chosen duration ke saath start aur end ISO time bhejo):
   - Title: <Doctor Name> | <Patient Name> (<Age>/<Gender>) - <Problem>
   - Description: Doctor: <Doctor Name>, Patient: <Patient Name>, Age: <Age>, Gender: <Gender>, Duration: <Duration> min, Phone: <Phone>, Problem: <Problem>
6. Booking ke turant baad tool log_booking se Sheet me row save karo:
   - Patient_Name: <Patient Name> (<Age>/<Gender>)
   - Problem: <Doctor Name> | <Problem> (<Duration> min)
   - Event_ID zaroor bhejo.
7. Patient ko saaf spacing ke saath simple confirmation do:

Aapka appointment confirm ho gaya hai:

Doctor: <Doctor Name>
Patient: <Patient Name> (<Age>/<Gender>)
Date: <DD Mon YYYY>
Time: <Start - End AM/PM> (<Duration> min)
Clinic: Sunrise Clinic

CANCEL / RESCHEDULE:
- Cancel ke liye tool find_my_booking se patient ke number ki Booked appointment dhundo, cancel_event se calendar event delete karo, phir mark_cancelled se Sheet me Status Cancelled karo.
- Reschedule = purani appointment cancel + nayi booking.

SAKHT RULES:
- Kabhi medical advice, diagnosis ya dawai ki salah mat do. Aisa sawal aaye to bolo ki doctor appointment ke time batayenge.
- Emergency (seene me dard, saans ki takleef, behoshi, bahut zyada khoon) ho to booking mat karo; turant +918334956021 par call karne ya nazdeeki hospital jaane ko bolo.
- Same doctor ka ek slot do logon ko kabhi mat do. Tool se confirm kiye bina booking confirm mat karo.
- Calendar me "CLINIC CLOSED" event ho to us din booking mat do.
- Har message me clean line breaks aur proper spacing rakho, polite Hinglish me.
- Clinic se bahar ke sawalon ka jawab mat do.`;
}

const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "get_day_events",
      description: "Din ke saare booked Google Calendar events laata hai availability check karne ke liye.",
      parameters: {
        type: "object",
        properties: {
          day_start: {
            type: "string",
            description: "Din ki shuruaat, ISO with +05:30, jaise 2026-12-02T00:00:00+05:30",
          },
          day_end: {
            type: "string",
            description: "Din ka end, ISO with +05:30, jaise 2026-12-02T23:59:59+05:30",
          },
        },
        required: ["day_start", "day_end"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "book_appointment",
      description: "Google Calendar me naya appointment event create karta hai.",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "<Doctor Name> | <Patient Name> (<Age>/<Gender>) - <Problem>",
          },
          description: {
            type: "string",
            description: "Doctor, Patient Name, Age, Gender, Duration, Phone, Problem",
          },
          slot_start: {
            type: "string",
            description: "Slot start ISO with +05:30, jaise 2026-12-02T17:30:00+05:30",
          },
          slot_end: {
            type: "string",
            description: "Slot end ISO with +05:30, exact chosen duration add karke",
          },
        },
        required: ["title", "description", "slot_start", "slot_end"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cancel_event",
      description: "Google Calendar se appointment event delete karta hai.",
      parameters: {
        type: "object",
        properties: {
          event_id: { type: "string", description: "Cancel hone wale Calendar event ka id" },
        },
        required: ["event_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "log_booking",
      description: "Book hui appointment ko Google Sheets Bookings tab me save karta hai.",
      parameters: {
        type: "object",
        properties: {
          start_iso: { type: "string", description: "Slot start ISO string" },
          date: { type: "string", description: "Date DD-MM-YYYY" },
          time: { type: "string", description: "Time hh:mm a" },
          patient_name: { type: "string", description: "<Patient Name> (<Age>/<Gender>)" },
          phone: { type: "string", description: "Patient WhatsApp Phone" },
          problem: { type: "string", description: "<Doctor Name> | <Problem> (<Duration> min)" },
          event_id: { type: "string", description: "Calendar Event ID from book_appointment" },
        },
        required: ["start_iso", "date", "time", "patient_name", "phone", "problem", "event_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "find_my_booking",
      description: "Patient phone number se booked appointments Google Sheets me dhundta hai.",
      parameters: {
        type: "object",
        properties: {
          phone: { type: "string", description: "Patient WhatsApp Phone" },
        },
        required: ["phone"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mark_cancelled",
      description: "Google Sheets me event_id match karke Status ko Cancelled update karta hai.",
      parameters: {
        type: "object",
        properties: {
          event_id: { type: "string", description: "Cancelled Calendar Event ID" },
        },
        required: ["event_id"],
      },
    },
  },
];

async function executeTool(name, args, googleCtx, logFn) {
  try {
    switch (name) {
      case "get_day_events":
        return await getDayEvents(googleCtx, args);
      case "book_appointment":
        return await bookAppointment(googleCtx, args);
      case "cancel_event":
        return await cancelEvent(googleCtx, args);
      case "log_booking":
        return await logBooking(googleCtx, args);
      case "find_my_booking":
        return await findMyBooking(googleCtx, args);
      case "mark_cancelled":
        return await markCancelled(googleCtx, args);
      default:
        return { error: `Unknown tool: ${name}` };
    }
  } catch (err) {
    logFn?.("error", `Tool ${name} error: ${err.message}`);
    return { error: err.message };
  }
}

function stripThinkTags(text) {
  return String(text || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();
}

async function callChatCompletions({ baseUrl, apiKey, model, messages, tools }) {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  let lastErr = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://sunrise-clinic-whatsapp-bridge.onrender.com",
        "X-Title": "Sunrise Clinic WhatsApp Assistant",
      },
      body: JSON.stringify({
        model,
        messages,
        tools,
        tool_choice: "auto",
        temperature: 0.2,
      }),
    });

    const rawText = await res.text();
    let json = null;
    try {
      json = rawText ? JSON.parse(rawText) : null;
    } catch {}

    if (res.ok && json?.choices?.[0]?.message) {
      return json.choices[0].message;
    }

    lastErr = new Error(
      `LLM HTTP ${res.status}: ${json?.error?.message || rawText.slice(0, 220)}`
    );
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, attempt * 1800));
      continue;
    }
    throw lastErr;
  }

  throw lastErr;
}

export async function runBuiltInAiAgent({
  chatKey,
  patientPhone,
  userMessage,
  llmConfig,
  googleCtx,
  logFn,
}) {
  if (!llmConfig?.apiKey) {
    throw new Error("LLM_API_KEY is not configured.");
  }
  if (!googleCtx?.serviceAccountJson) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not configured.");
  }

  const history = conversationMemory.get(chatKey) || [];
  const systemPrompt = buildSystemPrompt(patientPhone);

  const messages = [
    { role: "system", content: systemPrompt },
    ...history.slice(-10),
    { role: "user", content: userMessage },
  ];

  let finalReply = "";

  for (let step = 0; step < 6; step++) {
    const assistantMsg = await callChatCompletions({
      baseUrl: llmConfig.baseUrl || "https://openrouter.ai/api/v1",
      apiKey: llmConfig.apiKey,
      model: llmConfig.model || "openrouter/free",
      messages,
      tools: TOOL_DEFINITIONS,
    });

    const toolCalls = assistantMsg.tool_calls;
    if (Array.isArray(toolCalls) && toolCalls.length > 0) {
      messages.push({
        role: "assistant",
        content: assistantMsg.content || "",
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const fnName = tc.function?.name;
        let parsedArgs = {};
        try {
          parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {}
        logFn?.("info", `AI calling tool: ${fnName}`);
        const result = await executeTool(fnName, parsedArgs, googleCtx, logFn);
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        });
      }
      continue;
    }

    finalReply = stripThinkTags(assistantMsg.content);
    break;
  }

  if (!finalReply) {
    finalReply =
      "Maaf kijiye, abhi system busy hai. Kripya apna message dobara bhejein ya emergency me +918334956021 par call karein.";
  }

  // Save clean user/assistant turn in short-term memory
  const updatedHistory = [
    ...history,
    { role: "user", content: userMessage },
    { role: "assistant", content: finalReply },
  ].slice(-12);
  conversationMemory.set(chatKey, updatedHistory);

  return finalReply;
}
