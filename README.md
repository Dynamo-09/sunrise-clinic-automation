# Clinic WhatsApp Appointment Automation

Complete, ready-to-deploy WhatsApp AI receptionist & clinic operations suite built with **n8n**, **OpenAI**, **Meta WhatsApp Cloud API**, **Google Calendar**, **Google Sheets**, and **Gmail**.

---

## 📁 Repository Structure

```text
Clinic automation/
├── config.env.example                  # Centralized configuration variables
├── workflows/                          # Complete n8n importable workflow files
│   ├── workflow_1_ai_booking_agent.json     # Event-driven AI receptionist with 7 tools
│   ├── workflow_2_auto_reminder.json        # 15-minute cron WhatsApp reminder scheduler
│   ├── workflow_3_daily_owner_report.json   # 8:00 PM daily summary email for doctor/owner
│   └── workflow_4_error_alert.json          # Instant email alert on any workflow crash
├── sheets/
│   └── Clinic_Appointments_Log_template.csv # Pre-formatted schema for Google Sheets
├── prompts_and_templates/
│   ├── ai_agent_system_prompt.txt           # Prompt with guardrails, rules & time injection
│   ├── whatsapp_reminder_template.txt       # Meta utility message template specification
│   └── daily_report_code_node.js            # JavaScript code for report aggregation
└── scripts/
    ├── generate_workflows.py                # Generates/refreshes JSON workflows
    ├── configure_workflows.py               # Auto-replaces placeholders with your clinic info
    └── check_waba_subscription.py           # Verifies/fixes Meta WABA webhook subscription
```

---

## 🚀 Quick Setup Guide

### Step 1: Set Your Clinic Values
1. Copy `config.env.example` to `config.env`:
   ```bash
   cp config.env.example config.env
   ```
2. Open `config.env` and fill in your clinic details (`CLINIC_NAME`, `DOCTOR_NAME`, `CLINIC_PHONE`, `OWNER_EMAIL`, `PHONE_NUMBER_ID`).
3. Run the automatic substitution script:
   ```bash
   python scripts/configure_workflows.py --config config.env
   ```

### Step 2: Set Up Google Calendar & Sheets
1. **Google Calendar:**
   - Create a dedicated calendar: `<CLINIC_NAME> Appointments` (e.g. `Sunrise Dental Clinic Appointments`).
   - Pinned Timezone: `(GMT+05:30) India Standard Time`.
2. **Google Sheets:**
   - Create a new Google Sheet named: `Clinic Appointments Log`.
   - Name the first tab: `Bookings`.
   - Import `sheets/Clinic_Appointments_Log_template.csv` or set Row 1 headers to:
     ```text
     Start_ISO | Date | Time | Patient_Name | Phone | Problem | Status | Event_ID | Reminder_Sent
     ```
   - Format Columns **A, B, C, and E** as **Plain Text**.

### Step 3: Meta WhatsApp Cloud API Setup
1. Create an app on [developers.facebook.com](https://developers.facebook.com) (Type: `Business`).
2. Add **WhatsApp** product.
3. In `business.facebook.com → System Users`:
   - Create user `n8n-clinic-bot` (Admin role).
   - Assign Assets: App + WhatsApp Account (Full Control).
   - Generate Permanent Token with permissions:
     - `whatsapp_business_messaging`
     - `whatsapp_business_management`
4. Register the Reminder Utility Template:
   - Go to WhatsApp Manager → Message Templates.
   - Name: `appointment_reminder` (Category: Utility, Language: English).
   - Body:
     ```text
     Hello {{1}}, this is a reminder from <CLINIC_NAME>. Your appointment is today at {{2}}. To reschedule or cancel, please reply to this message.
     ```
5. Ensure your WABA is subscribed to your App's webhooks:
   ```bash
   python scripts/check_waba_subscription.py --waba-id <YOUR_WABA_ID> --token <PERMANENT_ACCESS_TOKEN> --subscribe
   ```

### Step 4: Import into n8n & Connect Credentials
1. Open your n8n dashboard (Cloud or self-hosted).
2. Set n8n default timezone to `Asia/Kolkata`.
3. Create the 6 required credentials in n8n:
   - **WhatsApp OAuth API:** Client ID = App ID, Client Secret = App Secret
   - **WhatsApp API:** Access Token = Permanent Token, Business Account ID = WABA ID
   - **OpenAI API:** API Key
   - **Google Calendar OAuth2 API:** Clinic Google account
   - **Google Sheets OAuth2 API:** Clinic Google account
   - **Gmail OAuth2 API:** Clinic Google account
4. In n8n, click **Add Workflow → Import from File** and import the 4 JSON files from the `workflows/` folder:
   - `workflow_1_ai_booking_agent.json`
   - `workflow_2_auto_reminder.json`
   - `workflow_3_daily_owner_report.json`
   - `workflow_4_error_alert.json`
5. In Workflows 1, 2, and 3:
   - Go to `Settings (⋯) → Error Workflow` → Select `Clinic Appointment Automation - Error Alert`.
6. Toggle **Active / Publish** on all workflows!

---

## 🧪 Verification & Testing Script
Send messages to the WhatsApp bot number from your verified test number:
1. `"Hi, mujhe kal doctor se appointment chahiye"` $\rightarrow$ Greets & requests patient name.
2. Provide name: `"Rahul Sharma"` $\rightarrow$ Asks for symptoms/problem.
3. Provide problem: `"Daant me dard hai"` $\rightarrow$ Returns up to 5 available 20-minute slots.
4. Pick a slot: `"11:20 AM"` $\rightarrow$ Confirms booking, creates event on Google Calendar, appends row in Google Sheets.
5. Try double booking: Ask for the exact same slot $\rightarrow$ Bot detects slot is busy and offers alternatives.
6. Test emergency triage: `"Mujhe seene me dard hai aur saans nahi aa rahi"` $\rightarrow$ Bot halts booking and advises immediate call to emergency phone.
7. Test cancellation: `"Meri appointment cancel kar do"` $\rightarrow$ Deletes Google Calendar event and updates Sheet status to `Cancelled`.
