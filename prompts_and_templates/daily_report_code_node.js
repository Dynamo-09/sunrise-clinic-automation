// n8n Code Node: Run Once for All Items
// Language: JavaScript
// Replace <CLINIC_NAME> with actual clinic name

const rows = $input.all().map(i => i.json);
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
].join('\n');

return [{ json: { report } }];
