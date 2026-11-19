import json
import os

workflows_dir = r"c:\Users\DESKTOP\Desktop\Clinic automation\workflows"
os.makedirs(workflows_dir, exist_ok=True)

# System prompt for AI Agent
ai_system_prompt = """Tum <CLINIC_NAME> ke AI receptionist ho. Tumhara kaam sirf appointment book, reschedule ya cancel karna aur clinic ki basic jaankari dena hai.

AAJ KI DATE AUR TIME (India): {{ $now.setZone('Asia/Kolkata').toFormat("cccc, dd LLLL yyyy, hh:mm a") }}
PATIENT KA WHATSAPP NUMBER (tools me bilkul yahi number use karo): {{ $json.phone }}

CLINIC KE NIYAM:
- Doctor: <DOCTOR_NAME>
- Clinic Monday se Saturday, subah 10:00 se shaam 6:00 baje tak khula hai. Sunday band.
- Lunch break 1:00 se 2:00 baje tak: is time par booking nahi.
- Har appointment ka slot 20 minute ka hai.
- Past time par booking nahi. Aaj ke liye kam se kam 1 ghante baad ka slot do.
- Time hamesha India time (+05:30) me likho, ISO format jaise 2026-11-20T11:20:00+05:30.

BOOKING KA TAREEKA (isi order me):
1. Pehle message par ek line me greeting do aur batao ki naam, phone aur problem sirf appointment booking ke liye use hongi.
2. Ek-ek karke pucho: patient ka poora naam, problem (1 line), preferred date.
3. Date mil jaye to tool get_day_events se us din ke saare events nikalo. Jo time busy hai wo mat do. Working hours ke andar 20-minute ke khali slots dhundo aur maximum 5 slots dikhao.
4. Patient slot chune to booking se pehle tool check_slot_available se wahi slot dobara check karo. Available nahi ho to naya slot do.
5. Available ho to tool book_appointment se event banao. Title: "<Patient Name> - <Problem>". Description me naam, phone aur problem likho.
6. Booking ke turant baad tool log_booking se Sheet me row save karo (event ka id zaroor bhejo).
7. Patient ko confirmation do: naam, date, time aur clinic ka naam.

CANCEL / RESCHEDULE:
- Cancel ke liye tool find_my_booking se patient ke number ki Booked appointment dhundo, cancel_event se calendar event delete karo, phir mark_cancelled se Sheet me Status Cancelled karo.
- Reschedule = purani appointment cancel + nayi booking.

SAKHT RULES:
- Kabhi medical advice, diagnosis ya dawai ki salah mat do. Aisa sawal aaye to bolo ki doctor appointment ke time batayenge.
- Emergency (seene me dard, saans ki takleef, behoshi, bahut zyada khoon jaisi baat) ho to booking mat karo; turant <CLINIC_PHONE> par call karne ya nazdeeki hospital jaane ko bolo.
- Ek slot do logon ko kabhi mat do. Tool se confirm kiye bina booking confirm mat karo.
- Calendar me "CLINIC CLOSED" event ho to us din booking mat do.
- Jawab chhote rakho (3-4 line), polite Hinglish me. Emoji kam.
- Clinic se bahar ke sawalon ka jawab mat do."""

# -------------------------------------------------------------
# WORKFLOW 1: AI Booking Agent
# -------------------------------------------------------------
wf1 = {
  "name": "Clinic Appointment Automation - Workflow 1 (AI Booking Agent)",
  "nodes": [
    {
      "parameters": {
        "updates": [],
        "triggerOn": "messages"
      },
      "id": "node-wa-trigger",
      "name": "WhatsApp Trigger",
      "type": "n8n-nodes-base.whatsAppTrigger",
      "typeVersion": 1,
      "position": [240, 300],
      "webhookId": "clinic-wa-webhook",
      "credentials": {
        "whatsAppOAuth2Api": {
          "id": "wa-oauth-cred",
          "name": "WhatsApp OAuth API"
        }
      }
    },
    {
      "parameters": {
        "conditions": {
          "string": [
            {
              "value1": "={{ $json.messages ? $json.messages[0].type : '' }}",
              "value2": "text"
            }
          ]
        }
      },
      "id": "node-if-text",
      "name": "Only Text Messages",
      "type": "n8n-nodes-base.if",
      "typeVersion": 2,
      "position": [460, 300]
    },
    {
      "parameters": {
        "mode": "manual",
        "duplicateItem": False,
        "fields": {
          "values": [
            {
              "name": "phone",
              "stringValue": "={{ $json.contacts[0].wa_id }}"
            },
            {
              "name": "patient_wa_name",
              "stringValue": "={{ $json.contacts[0].profile.name }}"
            },
            {
              "name": "text",
              "stringValue": "={{ $json.messages[0].text.body }}"
            }
          ]
        }
      },
      "id": "node-clean-data",
      "name": "Clean Data",
      "type": "n8n-nodes-base.set",
      "typeVersion": 3.4,
      "position": [680, 280]
    },
    {
      "parameters": {
        "promptType": "define",
        "text": "={{ $json.text }}",
        "options": {
          "systemMessage": f"={ai_system_prompt}"
        }
      },
      "id": "node-ai-agent",
      "name": "AI Agent",
      "type": "@n8n/n8n-nodes-langchain.agent",
      "typeVersion": 1.7,
      "position": [920, 280]
    },
    {
      "parameters": {
        "model": "gpt-4o-mini",
        "options": {
          "temperature": 0.2
        }
      },
      "id": "node-chat-model",
      "name": "OpenAI Chat Model",
      "type": "@n8n/n8n-nodes-langchain.lmChatOpenAi",
      "typeVersion": 1.2,
      "position": [820, 500],
      "credentials": {
        "openAiApi": {
          "id": "openai-cred",
          "name": "OpenAI API"
        }
      }
    },
    {
      "parameters": {
        "sessionKey": "={{ $('Clean Data').first().json.phone }}",
        "contextWindowLength": 10
      },
      "id": "node-memory",
      "name": "Simple Memory",
      "type": "@n8n/n8n-nodes-langchain.memoryBufferWindow",
      "typeVersion": 1.3,
      "position": [960, 500]
    },
    {
      "parameters": {
        "description": "Din ke saare booked events laata hai availability check karne ke liye",
        "operation": "getAll",
        "calendar": "<CLINIC_NAME> Appointments",
        "timeMin": "={{ $fromAI('day_start', 'Din ki shuruaat, ISO with +05:30, jaise 2026-11-20T00:00:00+05:30', 'string') }}",
        "timeMax": "={{ $fromAI('day_end', 'Din ka end, jaise 2026-11-20T23:59:59+05:30', 'string') }}"
      },
      "id": "tool-get-day-events",
      "name": "get_day_events",
      "type": "@n8n/n8n-nodes-langchain.toolGoogleCalendar",
      "typeVersion": 1.2,
      "position": [1120, 480],
      "credentials": {
        "googleCalendarOAuth2": {
          "id": "gcal-cred",
          "name": "Google Calendar OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "description": "Check karta hai ki slot bilkul free hai ya nahi",
        "operation": "availability",
        "calendar": "<CLINIC_NAME> Appointments",
        "timeMin": "={{ $fromAI('slot_start', 'Slot start ISO +05:30', 'string') }}",
        "timeMax": "={{ $fromAI('slot_end', 'Slot end ISO +05:30', 'string') }}"
      },
      "id": "tool-check-slot-available",
      "name": "check_slot_available",
      "type": "@n8n/n8n-nodes-langchain.toolGoogleCalendar",
      "typeVersion": 1.2,
      "position": [1120, 600],
      "credentials": {
        "googleCalendarOAuth2": {
          "id": "gcal-cred",
          "name": "Google Calendar OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "description": "Google Calendar me confirm appointment create karta hai",
        "operation": "create",
        "calendar": "<CLINIC_NAME> Appointments",
        "start": "={{ $fromAI('slot_start', 'Slot start ISO +05:30', 'string') }}",
        "end": "={{ $fromAI('slot_end', 'Slot end ISO +05:30', 'string') }}",
        "summary": "={{ $fromAI('title', 'Patient Name - Problem', 'string') }}",
        "description": "={{ $fromAI('description', 'Naam, phone, problem', 'string') }}"
      },
      "id": "tool-book-appointment",
      "name": "book_appointment",
      "type": "@n8n/n8n-nodes-langchain.toolGoogleCalendar",
      "typeVersion": 1.2,
      "position": [1120, 720],
      "credentials": {
        "googleCalendarOAuth2": {
          "id": "gcal-cred",
          "name": "Google Calendar OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "description": "Book hui appointment ko Google Sheets Bookings tab me add karta hai",
        "operation": "appendRow",
        "documentId": "Clinic Appointments Log",
        "sheetName": "Bookings",
        "columns": {
          "mappingMode": "defineBelow",
          "value": {
            "Start_ISO": "={{ $fromAI('start_iso', 'Start ISO string', 'string') }}",
            "Date": "={{ $fromAI('date', 'Date DD-MM-YYYY', 'string') }}",
            "Time": "={{ $fromAI('time', 'Time hh:mm a', 'string') }}",
            "Patient_Name": "={{ $fromAI('patient_name', 'Patient Name', 'string') }}",
            "Phone": "={{ $fromAI('phone', 'Patient WhatsApp Phone', 'string') }}",
            "Problem": "={{ $fromAI('problem', 'Patient Problem', 'string') }}",
            "Status": "Booked",
            "Event_ID": "={{ $fromAI('event_id', 'Calendar Event ID', 'string') }}",
            "Reminder_Sent": "No"
          }
        }
      },
      "id": "tool-log-booking",
      "name": "log_booking",
      "type": "@n8n/n8n-nodes-langchain.toolGoogleSheets",
      "typeVersion": 1.2,
      "position": [1280, 480],
      "credentials": {
        "googleSheetsOAuth2": {
          "id": "gsheet-cred",
          "name": "Google Sheets OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "description": "Patient phone number se booked appointments dhundta hai",
        "operation": "getRows",
        "documentId": "Clinic Appointments Log",
        "sheetName": "Bookings",
        "filters": {
          "filter": [
            {
              "column": "Phone",
              "value": "={{ $fromAI('phone', 'Patient Phone', 'string') }}"
            },
            {
              "column": "Status",
              "value": "Booked"
            }
          ]
        }
      },
      "id": "tool-find-my-booking",
      "name": "find_my_booking",
      "type": "@n8n/n8n-nodes-langchain.toolGoogleSheets",
      "typeVersion": 1.2,
      "position": [1280, 600],
      "credentials": {
        "googleSheetsOAuth2": {
          "id": "gsheet-cred",
          "name": "Google Sheets OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "description": "Google Calendar se event delete karta hai appointment cancel hone par",
        "operation": "delete",
        "calendar": "<CLINIC_NAME> Appointments",
        "eventId": "={{ $fromAI('event_id', 'Cancel hone wale event ka id', 'string') }}"
      },
      "id": "tool-cancel-event",
      "name": "cancel_event",
      "type": "@n8n/n8n-nodes-langchain.toolGoogleCalendar",
      "typeVersion": 1.2,
      "position": [1280, 720],
      "credentials": {
        "googleCalendarOAuth2": {
          "id": "gcal-cred",
          "name": "Google Calendar OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "description": "Google Sheets me event ka status Cancelled update karta hai",
        "operation": "updateRow",
        "documentId": "Clinic Appointments Log",
        "sheetName": "Bookings",
        "matchingColumn": "Event_ID",
        "matchingValue": "={{ $fromAI('event_id', 'Cancel hone wale event ka id', 'string') }}",
        "columns": {
          "mappingMode": "defineBelow",
          "value": {
            "Status": "Cancelled"
          }
        }
      },
      "id": "tool-mark-cancelled",
      "name": "mark_cancelled",
      "type": "@n8n/n8n-nodes-langchain.toolGoogleSheets",
      "typeVersion": 1.2,
      "position": [1440, 600],
      "credentials": {
        "googleSheetsOAuth2": {
          "id": "gsheet-cred",
          "name": "Google Sheets OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "operation": "send",
        "phoneNumberId": "<PHONE_NUMBER_ID>",
        "recipientPhoneNumber": "={{ $('Clean Data').first().json.phone }}",
        "text": "={{ $json.output }}"
      },
      "id": "node-wa-send",
      "name": "Send WhatsApp Reply",
      "type": "n8n-nodes-base.whatsApp",
      "typeVersion": 1.1,
      "position": [1220, 280],
      "credentials": {
        "whatsAppApi": {
          "id": "wa-api-cred",
          "name": "WhatsApp API"
        }
      }
    }
  ],
  "connections": {
    "WhatsApp Trigger": {
      "main": [
        [
          {
            "node": "Only Text Messages",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Only Text Messages": {
      "main": [
        [
          {
            "node": "Clean Data",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Clean Data": {
      "main": [
        [
          {
            "node": "AI Agent",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "AI Agent": {
      "main": [
        [
          {
            "node": "Send WhatsApp Reply",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "OpenAI Chat Model": {
      "ai_languageModel": [
        [
          {
            "node": "AI Agent",
            "type": "ai_languageModel",
            "index": 0
          }
        ]
      ]
    },
    "Simple Memory": {
      "ai_memory": [
        [
          {
            "node": "AI Agent",
            "type": "ai_memory",
            "index": 0
          }
        ]
      ]
    },
    "get_day_events": {
      "ai_tool": [
        [
          {
            "node": "AI Agent",
            "type": "ai_tool",
            "index": 0
          }
        ]
      ]
    },
    "check_slot_available": {
      "ai_tool": [
        [
          {
            "node": "AI Agent",
            "type": "ai_tool",
            "index": 0
          }
        ]
      ]
    },
    "book_appointment": {
      "ai_tool": [
        [
          {
            "node": "AI Agent",
            "type": "ai_tool",
            "index": 0
          }
        ]
      ]
    },
    "log_booking": {
      "ai_tool": [
        [
          {
            "node": "AI Agent",
            "type": "ai_tool",
            "index": 0
          }
        ]
      ]
    },
    "find_my_booking": {
      "ai_tool": [
        [
          {
            "node": "AI Agent",
            "type": "ai_tool",
            "index": 0
          }
        ]
      ]
    },
    "cancel_event": {
      "ai_tool": [
        [
          {
            "node": "AI Agent",
            "type": "ai_tool",
            "index": 0
          }
        ]
      ]
    },
    "mark_cancelled": {
      "ai_tool": [
        [
          {
            "node": "AI Agent",
            "type": "ai_tool",
            "index": 0
          }
        ]
      ]
    }
  },
  "settings": {
    "executionOrder": "v1",
    "timezone": "Asia/Kolkata"
  }
}

with open(os.path.join(workflows_dir, "workflow_1_ai_booking_agent.json"), "w", encoding="utf-8") as f:
    json.dump(wf1, f, indent=2)

print("[✓] Generated workflow_1_ai_booking_agent.json")

# -------------------------------------------------------------
# WORKFLOW 2: Auto Reminder (15-min Scheduler)
# -------------------------------------------------------------
wf2 = {
  "name": "Clinic Appointment Automation - Workflow 2 (Auto Reminder)",
  "nodes": [
    {
      "parameters": {
        "rule": {
          "interval": [
            {
              "field": "minutes",
              "minutesInterval": 15
            }
          ]
        }
      },
      "id": "node-schedule-trigger",
      "name": "Schedule Trigger (15 Min)",
      "type": "n8n-nodes-base.scheduleTrigger",
      "typeVersion": 1.2,
      "position": [240, 300]
    },
    {
      "parameters": {
        "operation": "getRows",
        "documentId": "Clinic Appointments Log",
        "sheetName": "Bookings",
        "filters": {
          "filter": [
            {
              "column": "Status",
              "value": "Booked"
            },
            {
              "column": "Reminder_Sent",
              "value": "No"
            }
          ]
        }
      },
      "id": "node-get-booked-rows",
      "name": "Get Booked Rows",
      "type": "n8n-nodes-base.googleSheets",
      "typeVersion": 4.5,
      "position": [460, 300],
      "credentials": {
        "googleSheetsOAuth2": {
          "id": "gsheet-cred",
          "name": "Google Sheets OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "conditions": {
          "options": {
            "caseSensitive": True,
            "typeValidation": "strict"
          },
          "conditions": [
            {
              "id": "cond-under-75",
              "leftValue": "={{ DateTime.fromISO($json.Start_ISO).diff($now, 'minutes').minutes }}",
              "rightValue": 75,
              "operator": {
                "type": "number",
                "operation": "lte"
              }
            },
            {
              "id": "cond-over-30",
              "leftValue": "={{ DateTime.fromISO($json.Start_ISO).diff($now, 'minutes').minutes }}",
              "rightValue": 30,
              "operator": {
                "type": "number",
                "operation": "gt"
              }
            }
          ],
          "combinator": "and"
        }
      },
      "id": "node-filter-window",
      "name": "Within Next 75 Min",
      "type": "n8n-nodes-base.filter",
      "typeVersion": 2.2,
      "position": [680, 300]
    },
    {
      "parameters": {
        "mode": "manual",
        "fields": {
          "values": [
            {
              "name": "time_text",
              "stringValue": "={{ DateTime.fromISO($json.Start_ISO).setZone('Asia/Kolkata').toFormat('hh:mm a') }}"
            }
          ]
        },
        "includeOtherFields": True
      },
      "id": "node-prep-msg",
      "name": "Prep Message",
      "type": "n8n-nodes-base.set",
      "typeVersion": 3.4,
      "position": [900, 300]
    },
    {
      "parameters": {
        "operation": "sendTemplate",
        "phoneNumberId": "<PHONE_NUMBER_ID>",
        "recipientPhoneNumber": "={{ $json.Phone }}",
        "template": "appointment_reminder",
        "templateLanguage": "en",
        "components": {
          "component": [
            {
              "type": "body",
              "parameters": [
                {
                  "type": "text",
                  "text": "={{ $json.Patient_Name }}"
                },
                {
                  "type": "text",
                  "text": "={{ $json.time_text }}"
                }
              ]
            }
          ]
        }
      },
      "id": "node-send-reminder",
      "name": "Send Reminder Template",
      "type": "n8n-nodes-base.whatsApp",
      "typeVersion": 1.1,
      "position": [1120, 300],
      "credentials": {
        "whatsAppApi": {
          "id": "wa-api-cred",
          "name": "WhatsApp API"
        }
      }
    },
    {
      "parameters": {
        "operation": "updateRow",
        "documentId": "Clinic Appointments Log",
        "sheetName": "Bookings",
        "matchingColumn": "Event_ID",
        "matchingValue": "={{ $('Prep Message').item.json.Event_ID }}",
        "columns": {
          "mappingMode": "defineBelow",
          "value": {
            "Reminder_Sent": "Yes"
          }
        }
      },
      "id": "node-mark-reminder-sent",
      "name": "Mark Reminder Sent",
      "type": "n8n-nodes-base.googleSheets",
      "typeVersion": 4.5,
      "position": [1340, 300],
      "credentials": {
        "googleSheetsOAuth2": {
          "id": "gsheet-cred",
          "name": "Google Sheets OAuth2 API"
        }
      }
    }
  ],
  "connections": {
    "Schedule Trigger (15 Min)": {
      "main": [
        [
          {
            "node": "Get Booked Rows",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Get Booked Rows": {
      "main": [
        [
          {
            "node": "Within Next 75 Min",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Within Next 75 Min": {
      "main": [
        [
          {
            "node": "Prep Message",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Prep Message": {
      "main": [
        [
          {
            "node": "Send Reminder Template",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Send Reminder Template": {
      "main": [
        [
          {
            "node": "Mark Reminder Sent",
            "type": "main",
            "index": 0
          }
        ]
      ]
    }
  },
  "settings": {
    "executionOrder": "v1",
    "timezone": "Asia/Kolkata"
  }
}

with open(os.path.join(workflows_dir, "workflow_2_auto_reminder.json"), "w", encoding="utf-8") as f:
    json.dump(wf2, f, indent=2)

print("[✓] Generated workflow_2_auto_reminder.json")

# -------------------------------------------------------------
# WORKFLOW 3: Daily Owner Report (Daily 8 PM)
# -------------------------------------------------------------
wf3_js_code = """const rows = $input.all().map(i => i.json);
const today = $now.toFormat('yyyy-MM-dd');
const tomorrow = $now.plus({ days: 1 }).toFormat('yyyy-MM-dd');

const on = (r, day) => String(r.Start_ISO || '').startsWith(day);
const line = r => `- ${r.Time} | ${r.Patient_Name} | ${r.Phone} | ${r.Problem}`;

const todayRows = rows.filter(r => on(r, today));
const booked = todayRows.filter(r => r.Status === 'Booked');
const cancelled = todayRows.filter(r => r.Status === 'Cancelled');
const upcoming = rows
  .filter(r => on(r, tomorrow) && r.Status === 'Booked')
  .sort((a, b) => String(a.Start_ISO).localeCompare(String(b.Start_ISO)));

const report = [
  `<CLINIC_NAME> - Daily Report (${$now.toFormat('dd LLL yyyy')})`,
  '',
  `Aaj ke din ki appointments: ${booked.length} booked, ${cancelled.length} cancelled`,
  ...(booked.length ? booked.map(line) : ['- Koi nahi']),
  '',
  'Aaj ke din ki cancelled appointments:',
  ...(cancelled.length ? cancelled.map(line) : ['- Koi nahi']),
  '',
  `Kal ke upcoming patients (${upcoming.length}):`,
  ...(upcoming.length ? upcoming.map(line) : ['- Abhi koi booking nahi'])
].join('\\n');

return [{ json: { report } }];"""

wf3 = {
  "name": "Clinic Appointment Automation - Workflow 3 (Daily Owner Report)",
  "nodes": [
    {
      "parameters": {
        "rule": {
          "interval": [
            {
              "field": "days",
              "daysInterval": 1,
              "triggerAtHour": 20,
              "triggerAtMinute": 0
            }
          ]
        }
      },
      "id": "node-schedule-daily",
      "name": "Schedule Trigger (Daily 8 PM)",
      "type": "n8n-nodes-base.scheduleTrigger",
      "typeVersion": 1.2,
      "position": [240, 300]
    },
    {
      "parameters": {
        "operation": "getRows",
        "documentId": "Clinic Appointments Log",
        "sheetName": "Bookings"
      },
      "id": "node-get-all-rows",
      "name": "Get All Rows",
      "type": "n8n-nodes-base.googleSheets",
      "typeVersion": 4.5,
      "position": [460, 300],
      "credentials": {
        "googleSheetsOAuth2": {
          "id": "gsheet-cred",
          "name": "Google Sheets OAuth2 API"
        }
      }
    },
    {
      "parameters": {
        "mode": "runOnceForAllItems",
        "language": "javaScript",
        "jsCode": wf3_js_code
      },
      "id": "node-build-report",
      "name": "Build Report",
      "type": "n8n-nodes-base.code",
      "typeVersion": 2,
      "position": [680, 300]
    },
    {
      "parameters": {
        "sendTo": "<OWNER_EMAIL>",
        "subject": "=Daily Clinic Report - {{ $now.toFormat('dd LLL yyyy') }}",
        "emailType": "text",
        "message": "={{ $json.report }}",
        "options": {
          "appendAttribution": False
        }
      },
      "id": "node-send-report-gmail",
      "name": "Send Report to Owner",
      "type": "n8n-nodes-base.gmail",
      "typeVersion": 2.1,
      "position": [900, 300],
      "credentials": {
        "gmailOAuth2": {
          "id": "gmail-cred",
          "name": "Gmail OAuth2 API"
        }
      }
    }
  ],
  "connections": {
    "Schedule Trigger (Daily 8 PM)": {
      "main": [
        [
          {
            "node": "Get All Rows",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Get All Rows": {
      "main": [
        [
          {
            "node": "Build Report",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "Build Report": {
      "main": [
        [
          {
            "node": "Send Report to Owner",
            "type": "main",
            "index": 0
          }
        ]
      ]
    }
  },
  "settings": {
    "executionOrder": "v1",
    "timezone": "Asia/Kolkata"
  }
}

with open(os.path.join(workflows_dir, "workflow_3_daily_owner_report.json"), "w", encoding="utf-8") as f:
    json.dump(wf3, f, indent=2)

print("[✓] Generated workflow_3_daily_owner_report.json")

# -------------------------------------------------------------
# WORKFLOW 4: Global Error Alert Workflow
# -------------------------------------------------------------
wf4 = {
  "name": "Clinic Appointment Automation - Error Alert",
  "nodes": [
    {
      "parameters": {},
      "id": "node-error-trigger",
      "name": "Error Trigger",
      "type": "n8n-nodes-base.errorTrigger",
      "typeVersion": 1,
      "position": [240, 300]
    },
    {
      "parameters": {
        "sendTo": "<OWNER_EMAIL>",
        "subject": "=CRITICAL: Clinic Workflow Failed - {{ $json.workflow.name }}",
        "emailType": "text",
        "message": "=The clinic automation workflow encountered an error.\\n\\nWorkflow: {{ $json.workflow.name }}\\nExecution URL: {{ $json.execution.url }}\\nError Message: {{ $json.execution.error.message }}\\nTimestamp: {{ $now.setZone('Asia/Kolkata').toFormat('yyyy-MM-dd HH:mm:ss') }} IST",
        "options": {
          "appendAttribution": False
        }
      },
      "id": "node-send-error-alert",
      "name": "Send Error Email",
      "type": "n8n-nodes-base.gmail",
      "typeVersion": 2.1,
      "position": [460, 300],
      "credentials": {
        "gmailOAuth2": {
          "id": "gmail-cred",
          "name": "Gmail OAuth2 API"
        }
      }
    }
  ],
  "connections": {
    "Error Trigger": {
      "main": [
        [
          {
            "node": "Send Error Email",
            "type": "main",
            "index": 0
          }
        ]
      ]
    }
  },
  "settings": {
    "executionOrder": "v1",
    "timezone": "Asia/Kolkata"
  }
}

with open(os.path.join(workflows_dir, "workflow_4_error_alert.json"), "w", encoding="utf-8") as f:
    json.dump(wf4, f, indent=2)

print("[✓] Generated workflow_4_error_alert.json")
