// Register photo -> production sheet entry.
// Setup: add GEMINI_API_KEY in Script Properties, make these tabs:
// Record, ItemMaster, MachineItems, Operators. Then deploy as a web app.
var CONFIG = {
recordSheetId: '', // empty = this sheet. Put the real sheet id here later.
recordTab: 'Record',
itemTab: 'ItemMaster', // A: item code, B: operation (optional)
machineItemTab: 'MachineItems', // A: machine, B: item code, C: operation
machineTab: 'MachineItems', // A: machine, B: item code, C: operation
machineColumn: 1,
itemColumn: 0,
operationColumn: 1,
maxMachinesPerDay: 5, // how many machines a day's register can list
minNameCount: 3, // an operator name must appear this many times in History
dateStyle: 'date', // 'date' writes a real date, 'text' writes text like 7-Jul
writeStatus: false, // true adds a Status column to the Record tab (OK / CHECK notes). Off keeps the sheet light.
verifiedSections: ['Forging-BM', 'Forging-HD', 'Forging-Nut', 'NUT TAPPING'],
provider: 'gemini', // 'gemini' or 'claude'
claudeModel: 'claude-sonnet-5-5',
// models are tried in this order, next one is used if a model is busy or missing
fastModels: ['gemini-3.1-flash-lite', 'gemini-flash-latest', 'gemini-3.5-flash'],
accurateModels: ['gemini-3.5-flash', 'gemini-flash-latest', 'gemini-3.1-flash-lite']
};
function doGet() {
return HtmlService.createHtmlOutputFromFile('Index')
.setTitle('Data Entry Auto')
.addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
const AI_PROMPT = '
You are a data-entry assistant. Register photo -> production sheet entry. Columns, in order: Section, Machine No, Shift, Date, Item Code, Operation, Feed Rate, Opr Name, Prod Time, Prod Qty, then Qty Rework, Qty Scrap, Total Qty (the produced quantity), Efficiency.
RULES:
'- Date is dd/mm/yy, read both digits of the day carefully (13 is not 12). A lone "11", a ditto mark or a blank date means the same date as the row above. Year is 20yy.'
'- date_text is the date cell exactly as written (19/11/26, 19-11-26, 19/11). Date is always day/month/year, never year/month/day, so 19/11/26 is 19 November 2026 and the year is 2026.'
'- shift is A or B.'
'- mc: the machine name as written, letters then number (BM 01, HD 03, ROLLING 2, CNC 4, TB 01, CLG 3, DRILL 02, PRESS 3, TAPPING 5, CR 01, CA 02, MILLING 1, GRINDING, HF, TM 3 for trimming).'
'- part_no: exactly as written, keep leading zeros AND any letters or brackets after the number, like 309(A), 247/T, 1005A, 1098(ECN). Never guess. If a digit is unclear, add "part_no" to unsure.'
'- operation: the Operation column only. It is a short code or a small number (1, 2, 01, R, F, T1, TP, Counter). It is NEVER a big number like 1860 or 7200: those belong to the Cycle Time/Feed column. Null if the cell is empty.'
'- feed is the Cycle Time/Feed column, a plain number such as 38, 190, 1860, 4800 or 7200. Never put the feed in operation and never put the operation in feed.'
'- Hours are written in different ways: 5.5, 1/2, 1 1/2, 1½, 2:30. Copy every hours value EXACTLY as written, as a string, and do not convert it. A whole number followed by a small fraction is written with a space, so 1½ is "1 1/2" and never "11/2".'
'- plan_hrs_text is the Plan Hrs cell as written. plan_hrs is the same value as a number
'- down_detail: one {col, hrs_text} for every downtime column that has a value in this row (col is the printed column name, hrs_text is the cell as written). Leave it empty if none.',
'- run_hrs_text: only if the register has a column showing actual running hours, that cell as written, otherwise null.',
'- plan_qty is the Plan Qty column, found right after Plan Hrs on the left side of the row. It is usually feed x plan hours (for example 3000 x 11 = 33000).',
'- qty is the Total Qty column. It is on the far right of the row, the number just to the LEFT of the Efficiency % number. It is NEVER the Plan Qty column. Plain number, no commas. Nil means 0. If the cell is empty use null and add "qty" to unsure.',
'- If the Total Qty cell has a crossed out or overwritten number, give the final clear number and add "qty" to unsure.',
'- eff_pct is the number before the % sign in the Efficiency column, null if empty.',
'- Ignore Lot No, Qty Rework and Qty Scrap.',
'- unsure lists the field names you are not sure about (part_no, operator, qty, plan_qty, feed, plan_hrs, down_hrs, date, mc, shift, operation).',
'- Never skip an empty cell. If a value is missing in a row return null for it. Never move a value up from the row below and never take it from another row: count the rows so every machine keeps its own numbers.',
'- If the Cycle Time/Feed cell holds two numbers like 170/8, the first is the feed and the second is the plan hours.',
'- Rows can be uneven in height. Keep every value on the horizontal line of its own row, never take a number from the row above or below.',
'- Every row of the register is its own object. The same machine can appear twice or more on the same date and shift (two parts, or the same part twice). Return every one of them, never merge two rows and never skip one.',
'- If the machine, shift or date cell of a row is empty or has a ditto mark (a quote mark, "do", "same"), copy the value from the row above.',
'- Skip rows that are completely empty.'
].join('\n');

// machine prefix -> section, and how the sheet writes the number (BM-01 but ROLLING-2)
var PREFIX = {
BM: { sec: 'Forging-BM', pad: 2 }, HD: { sec: 'Forging-HD', pad: 2 }, TRM: { sec: 'TRIMMING', pad: 1 },
NUT: { sec: 'Forging-Nut', pad: 2 }, ROLLING: { sec: 'ROLLING', pad: 1 },
CR: { sec: 'ROLLING', pad: 2 },
TB: { sec: 'TRAUB', pad: 2 }, CNC: { sec: 'CNC', pad: 1 }, CLG: { sec: 'CLG', pad: 1 },
DRILL: { sec: 'DRILL', pad: 2 }, CA: { sec: 'DRILL', pad: 2 }, PRESS: { sec: 'Press', pad: 1 }, TAPPING: { sec: 'NUT TAPPING', pad: 1 },
MILLING: { sec: 'Milling', pad: 1 }, GRINDING: { sec: 'Grinding', pad: 1 }, HF: { sec: 'HF', pad: 1 }
};

// sections with one fixed operation name
var DEFAULT_OP = {
'Forging-BM': 'FORGING', 'Forging-HD': 'FORGING', 'Forging-Nut': 'FORGING',
'NUT TAPPING': 'NUT TAPPING', 'TRIMMING': 'Trimming', 'HF': 'Hot Forging'
};
// sections whose operation is name + number (rolling-1, traub-2 ...), the number comes from the register
var OP_BASE = { 'ROLLING': 'rolling', 'TRAUB': 'traub', 'CNC': 'cnc', 'Press': 'Press' };

// column names in the Record tab. Order and hidden columns don't matter.
var HEADERS = {
section: 'section', mc: 'm/c no', shift: 'shift', date: 'date', item: 'item code',
operation: 'operation', feed: 'feed rate (manual)', operator: 'opr name',
prodTime: 'prod time', qty: 'prod qty', status: 'status'
};


function doGet() {
return HtmlService.createHtmlOutputFromFile('Index')
.setTitle('Register to sheet')
.addMetaTag('viewport', 'width=device-width, initial-scale=1');
}


// called from the page: photo in, list of rows out. section is optional (picked in the page dropdown).
function readRegister(b64, mime, mode, section) {
var forced = sectionFromText_(section);
var prompt = promptFor_(forced);
var text;
if (CONFIG.provider === 'claude') {
text = callClaude_(b64, mime, prompt);
} else {
var models = mode === 'accurate' ? CONFIG.accurateModels : CONFIG.fastModels;
text = callGemini_(b64, mime, models, prompt);
}
var start = text.indexOf('[');
var end = text.lastIndexOf(']');
if (start < 0 || end < 0) {
throw new Error('Could not read a table from this photo. Try a clearer photo.');
}
var raw = JSON.parse(text.slice(start, end + 1));
var masters = loadMasters_();

// a blank or ditto machine / shift means "same as the row above"
function blank(v) { return v === null || v === undefined || /^\s* (["'“”〃]|do|same|-)?\s*$/i.test(String(v)); }
raw.forEach(function (r, i) {
r.extra_notes = [];
if (i === 0) return;
if (blank(r.mc) && !blank(raw[i - 1].mc)) { r.mc = raw[i - 1].mc; r.extra_notes.push('machine copied from the row above'); }
if (blank(r.shift) && !blank(raw[i - 1].shift)) { r.shift = raw[i - 1].shift; r.extra_notes.push('shift copied from the row above'); }
if (blank(r.date_text) && blank(r.date) && (!blank(raw[i - 1].date_text) || !blank(raw[i - 1].date))) {
r.date_text = raw[i - 1].date_text; r.date = raw[i - 1].date; r.extra_notes.push('date copied from the row above');
}
});

var rows = raw.map(function (r) { return resolveRow_(r, masters, forced); });

// exactly the same row twice in this photo: keep both, but make the person look at it
var first = {};
rows.forEach(function (r, i) {
var key = [r.date, r.shift, r.mc, r.item, r.qty, r.prodTime].join('|');
if (first[key] === undefined) { first[key] = i; return; }
r.status = 'CHECK';
r.notes = (r.notes ? r.notes + '; ' : '') + 'same as the row ' + (first[key] + 1) + ' of this photo, check if it is a real second run';
});

return { rows: rows, info: masters.info };
}


// sections for the dropdown on the page
function getSections() {
return sectionNames_();
}

// "drill", "Drill", "bm", "press" -> the exact section name used in the sheet. Empty text means auto.
function sectionFromText_(text) {
var t = String(text === null || text === undefined ? '' : text).trim().
toLowerCase();
if (!t) return '';
var names = sectionNames_();
var exact = names.filter(function (n) { return n.toLowerCase() === t; });
if (exact.length) return exact[0];
// short names people use for a section
var alias = { tb: 'TRAUB', trm: 'TRIMMING', tm: 'TRIMMING', cr: 'ROLLING', ca: 'DRILL', tapping: 'NUT TAPPING', nuttapping: 'NUT TAPPING', forgingnut: 'Forging-Nut' };
var letters = t.replace(/[^a-z]/g, '');
if (alias[letters]) return alias[letters];

// part of a name, only accepted when it points to one section ("nut" fits two, so it is refused)
var loose = names.filter(function (n) { return n.toLowerCase().replace(/[^a-z]/g, '').indexOf(letters) >= 0; });
if (letters && loose.length === 1) return loose[0];

throw new Error('Section "' + text + '" not found or not clear. Options: ' + names.join(', '));
}

function sectionNames_() {
var names = [];
MACHINE_LIST.forEach(function (e) { if (names.indexOf(e[1]) < 0) names.push(e[1]); });
return names;
}


// the normal prompt, plus a hint when the section is already known
function promptFor_(section) {
if (!section) return PROMPT;
var machines = MACHINE_LIST.filter(function (e) { return e[1] === section; }).map(function (e) { return e[0]; });
return PROMPT + '\n' + [
'This page is from the ' + section + ' register. The section and the machine name may not be printed on it.',
'Machines in this section: ' + machines.join(', ') + '.',
'For mc return exactly what is written in the machine column (for example "3", "03" or "PRESS 3"), or null if that cell is empty.'
].join('\n');
}


function callGemini_(b64, mime, models, prompt) {
var key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
if (!key) throw new Error('GEMINI_API_KEY is not set in Script Properties.');
models = models || CONFIG.fastModels;
prompt = prompt || PROMPT;

var payload = JSON.stringify({
contents: [{ parts: [
{ inline_data: { mime_type: mime || 'image/jpeg', data: b64 } },
{ text: prompt }
] }],
generationConfig: { temperature: 0, responseMimeType: 'application/json' }
});

var lastError = '';
var startedAt = Date.now();

for (var i = 0; i < models.length; i++) {
for (var attempt = 1; attempt <= 2; attempt++) {
if (Date.now() - startedAt > 200000) {
throw new Error('Gemini is too slow right now (over 3 minutes). Try again later. Last error: ' + lastError);
}

var res;
try {
res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent', {
method: 'post',
contentType: 'application/json',
headers: { 'x-goog-api-key': key },
payload: payload,
muteHttpExceptions: true
});
} catch (e) {
// timeout or network problem, no point waiting on this model again
lastError = models[i] + ' -> ' + String(e).slice(0, 120);
break;
}

var code = res.getResponseCode();
if (code === 200) {
var data = JSON.parse(res.getContentText());
var parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
return parts.map(function (p) { return p.text || ''; }).join('');
}

lastError = models[i] + ' -> ' + code + ': ' + res.getContentText().slice(0, 200);
if (code === 400 || code === 401 || code === 403) {
throw new Error('Gemini API error ' + lastError);
}
if (code === 503 || code === 429 || code === 500) {
if (attempt < 2) Utilities.sleep(3000);
continue;
}
break; // 404 or anything else, try the next model
}
}
throw new Error('Gemini is busy right now, please try again in a minute. Last error: ' + lastError);
}


function callClaude_(b64, mime, prompt) {
var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
if (!key) throw new Error('ANTHROPIC_API_KEY is not set in Script Properties.');
var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
method: 'post',
contentType: 'application/json',
headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
muteHttpExceptions: true,
payload: JSON.stringify({
model: CONFIG.claudeModel,
max_tokens: 4000,
messages: [{ role: 'user', content: [
{ type: 'image', source: { type: 'base64', media_type: mime || 'image/jpeg', data: b64 } },
{ type: 'text', text: prompt || PROMPT }
] }
});
});
if (res.getResponseCode() !== 200) {
throw new Error('Claude API error ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
}
return JSON.parse(res.getContentText()).content
.filter(function (b) { return b.type === 'text'; })
.map(function (b) { return b.text; })
.join('');
}


// ---- masters (item list, machine items, operators) ----

function loadMasters_() {
var ss = SpreadsheetApp.getActiveSpreadsheet();

function simple(name) { return String(name).toLowerCase().replace(/[^a-z0-9]/g, ''); }

// finds the tab even if the name has different capitals or spaces (Item Master, itemmaster)
function readTab(name, width) {
var sh = null;
ss.getSheets().forEach(function (s) {
if (!sh && simple(s.getName()) === simple(name)) sh = s;
});
if (!sh || sh.getLastRow() < 1) return [];
return sh.getRange(1, 1, sh.getLastRow(), width).getValues();
}
function tidy(code) {
return String(code || '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
}
function addOp(map, key, op) {
op = String(op || '').trim();
if (!op) return;
if (!map[key]) map[key] = [];
if (map[key].indexOf(op) < 0) map[key].push(op);
}

var todayText = '';
try { todayText = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'); } catch (e) { /* no date check */ }

var items = {};
var opBySecItem = {};
var opByMcItem = {};
var machine = {};
var pairs = 0;

var machineMap = {};
var mapCount = 0;
readTab('MachineMap', 2).forEach(function (r) {
var mc = canonMc_(r[0]);
var sec = String(r[1] || '').trim();
if (mc && sec) { machineMap[mc] = sec; mapCount++; }
});

// lists built into lists.gs
ITEM_LIST.forEach(function (code) { items[code] = true; });
MACHINE_ITEM_LIST.forEach(function (entry) {
var mc = canonMc_(entry[0]);
if (!machine[mc]) machine[mc] = {};
entry[1].forEach(function (code) {
if (!machine[mc][code]) pairs++;
machine[mc][code] = true;
items[code] = true;
});
});

// and whatever is in the tabs
// ItemMaster: A = item code, B = operation (optional), C = section (optional)
// operations from the built-in lists in lists.gs (ROLLING, DRILL). They are the most trusted source.
var explicitSecItem = {};
Object.keys(SECTION_OPS).forEach(function (sec) {
Object.keys(SECTION_OPS[sec]).forEach(function (op) {
SECTION_OPS[sec][op].split(/,+/).forEach(function (raw) {
var code = raw.toUpperCase();
if (!raw || core_(code) === null) return;
items[code] = true;
addOp(explicitSecItem, sec + '|' + itemKey_(code), op);
});
});
});

var opByItem = {};
readTab(CONFIG.itemTab, 3).forEach(function (r) {
var code = tidy(r[0]);
if (core_(code) === null) return;
items[code] = true;
var sec = String(r[2] || '').trim();
if (sec) addOp(opBySecItem, sec + '|' + itemKey_(code), r[1]);
else addOp(opByItem, itemKey_(code), r[1]);
});
// MachineItems: A = machine, B = item code, C = operation. One row per operation.
var feedByMcItem = {};
readTab(CONFIG.machineItemTab, 4).forEach(function (r) {
var mc = canonMc_(r[0]);
var code = tidy(r[1]);
if (!mc || core_(code) === null) return;
if (!machine[mc]) machine[mc] = {};
if (!machine[mc][code]) pairs++;
machine[mc][code] = true;
items[code] = true;
addOp(opByMcItem, mc + '|' + itemKey_(code), r[2]);
String(r[3] === undefined ? '' : r[3]).split(/[\/,\s]+/).forEach(function (f) {
var num = Number(f);
if (f !== '' && isFinite(num) && num > 0) {
var fk = mc + '|' + itemKey_(code);
if (!feedByMcItem[fk]) feedByMcItem[fk] = [];
if (feedByMcItem[fk].indexOf(num) < 0) feedByMcItem[fk].push(num);
}
});
addOp(opBySecItem, sectionFor_(mc, { machineMap: machineMap }) + '|' + itemKey_(code), r[2]);
});

var operators = [];
readTab(CONFIG.operatorTab, 1).forEach(function (r) {
var name = String(r[0]).toUpperCase().replace(/\s+/g, ' ').trim();
if (name && !/^OPERATORS?$/.test(name) && operators.indexOf(name) < 0) operators.push(name);
});

return {
items: Object.keys(items), machine: machine, operators: operators,
opBySecItem: opBySecItem, opByMcItem: opByMcItem, opByItem: opByItem, explicitSecItem: explicitSecItem, feedByMcItem: feedByMcItem, machineMap: machineMap,
today: todayText,
info: { items: Object.keys(items).length, machineItems: pairs, operators: operators.length, machines: mapCount }
};
}


// splits an item code or a part no into its number and suffix:
// AFL-4-1008 -> 1008 / "", AFL-4-309(A) -> 309 / "A", AFL-D-1167/T2 -> 1167 / "T2", "309(A)" -> 309 / "A"
function splitCode_(text) {
var s = String(text === null || text === undefined ? '' : text).toUpperCase().trim();
if (/^\(?AFL/.test(s)) {
s = s.replace(/^\(?AFL3?[-\s]*/, '').replace(/^[A-Z0-9][-\s]*/, '');
}
var m = s.match(/^\(?\s*(\d+)\s*(.*)$/);
if (!m) return null;
return { n: parseInt(m[1], 10), suf: m[2].replace(/[^A-Z0-9]/g, '') };
}

// just the number, null when the text is not an AFL item code
function core_(code) {
if (!/^\(?AFL/i.test(String(code || '').trim())) return null;
var p = splitCode_(code);
return p ? p.n : null;
}


var MACHINE_INDEX = null;
// letters the registers use for a machine, and the machine prefix they mean
(TM3 -> TRM-3, PE-2 / RL-2 -> ROLLING-2, DD-3 / PP-3 -> PRESS-3, D-1 -> DRILL-01)
var MACHINE_ALIAS = { TM: 'TRM', PE: 'ROLLING', RL: 'ROLLING', DD: 'PRESS', PP: 'PRESS', D: 'DRILL', DR: 'DRILL', TA: 'TAPPING' };

// machines of another section that are normally written on this section's register (T.A.1 = TAPPING-1 on the DRILL page)
var CROSS_OK = { 'DRILL': ['TAPPING'] };

// "BM 1" -> BM:1, "CA-02: ADDA" -> CA:2, "Milling 1" -> MILLING:1, "HF" -> HF:
function machineKey_(text) {
var t = String(text === null || text === undefined ? '' : text).toUpperCase().trim().replace(/:.*$/, '').replace(/([A-Z])\./g, '$1');
var m = t.match(/^([A-Z]+)[\s\-_.]*0*(\d*)$/);
if (!m) return null;
var letters = MACHINE_ALIAS[m[1]] || m[1];
return letters + ':' + (m[2] ? parseInt(m[2], 10) : '');
}

// gives the machine name spelled exactly like the M/C No dropdown (BM-01, ROLLING-2, Milling-1, CA-02: ADDA)
function canonMc_(raw) {
if (!MACHINE_INDEX) {
MACHINE_INDEX = {};
MACHINE_LIST.forEach(function (e) { var k = machineKey_(e[0]); if (k) MACHINE_INDEX[k] = e[0]; });
}
var text = String(raw === null || raw === undefined ? '' : raw).trim();
var key = machineKey_(text);
if (key && MACHINE_INDEX[key]) return MACHINE_INDEX[key];

// a machine that is not in the list yet: build the name from the prefix rule
var t = text.toUpperCase().replace(/([A-Z])\./g, '$1');
var m = t.match(/^([A-Z]+)[\s\-_.]*0*(\d+)$/);
if (!m) return t;
var letters = MACHINE_ALIAS[m[1]] || m[1];
if (MACHINE_INDEX[letters + ':']) return MACHINE_INDEX[letters + ':']; // HF-1 and GRINDING 2 are the one machine HF and GRINDING
var p = PREFIX[letters];
var n = m[2];
if (p && p.pad === 2) n = ('0' + n).slice(-Math.max(2, n.length));
return letters + '-' + n;
}


var MACHINE_SECTION = null;

// machine for a register page whose section is known. Registers write D-1, PE-2, DD-3, T.A.1, 0.1 or only 3,
// so the number is what counts. Letters are only trusted when they name a machine of another section.
function mcForSection_(raw, section) {
var text = String(raw === null || raw === undefined ? '' : raw).trim();
if (!text) return { mc: '', note: 'machine not written, type it' };

// a section with one machine only (HF, GRINDING): whatever is written, it is that machine
var machines = MACHINE_LIST.filter(function (e) { return e[1] === section; });
if (machines.length === 1) return { mc: machines[0][0], note: '' };

var rest = text.replace(/^(M\s*\/?\s*C\.?|MACHINE|NO\.?)[\s:.\-]*/i, '').trim();

// letters + number that name a real machine
var key = machineKey_(rest);
if (key) {
var named = canonMc_(rest);
if (/^TRM-/.test(named)) return { mc: named, note: '' }; // trimming machines are TRIMMING wherever they are written
var found = sectionFor_(named, null);
if (MACHINE_INDEX && MACHINE_INDEX[key]) {
if (found === section) return { mc: named, note: '' };
if ((CROSS_OK[section] || []).indexOf(named.split('-')[0]) >= 0) return { mc: named, note: '' };
return { mc: named, note: named + ' belongs to ' + found + ', not ' + section };
}
}

// otherwise take the last number in the text
var groups = rest.match(/\d+/g);
if (!groups) return { mc: '', note: 'machine "' + text + '" has no number, type it' };
var n = parseInt(groups[groups.length - 1], 10);

var inSection = machines.filter(function (e) {
var k = machineKey_(e[0]);
return k && k.split(':')[1] === String(n);
});
if (!inSection.length) return { mc: '', note: 'no machine ' + n + ' in ' + section + ', type it' };
if (inSection.length === 1) return { mc: inSection[0][0], note: '' };

// CA-02 and DRILL-02 both exist in DRILL: take the prefix that has the most machines
var counts = {};
machines.forEach(function (e) { var p = machineKey_(e[0]).split(':')[0]; counts[p] = (counts[p] || 0) + 1; });
inSection.sort(function (a, b) {
return counts[machineKey_(b[0]).split(':')[0]] - counts[machineKey_(a[0]).split(':')[0]];
});
return { mc: inSection[0][0], note: '' };
}


function sectionFor_(mc, m) {
if (!MACHINE_SECTION) {
MACHINE_SECTION = {};
MACHINE_LIST.forEach(function (e) { MACHINE_SECTION[e[0]] = e[1]; });
}
if (MACHINE_SECTION[mc]) return MACHINE_SECTION[mc];
if (m && m.machineMap && m.machineMap[mc]) return m.machineMap[mc];
var p = PREFIX[String(mc).split('-')[0]];
return p ? p.sec : '';
}


// ---- turning one raw row into a sheet row ----

// codes that differ from the wanted number in exactly one digit (1892 -> 1392, 587 -> 557). Those the machine or section already runs come first.
function nearCodes_(want, m, machineList, section) {
var s = String(want.n);
var seen = {};
var out = [];
m.items.forEach(function (c) {
var n2 = core_(c);
if (n2 === null || n2 === want.n || seen[c]) return;
var s2 = String(n2);
if (s2.length !== s.length) return;
var d = 0;
for (var i = 0; i < s.length; i++) if (s.charAt(i) !== s2.charAt(i)) d++;
if (d !== 1) return;
seen[c] = true;
var key = itemKey_(c);
var sectionKnows = (m.opBySecItem && m.opBySecItem[section + '|' + key]) || (m.explicitSecItem && m.explicitSecItem[section + '|' + key]);
var rank = machineList.indexOf(c) >= 0 ? 0 : (sectionKnows ? 1 : 2);
// digits that handwriting mixes up: 3/8, 5/6, 1/7, 0/6, 0/8, 2/7, 4/9, 5/8, 6/8
for (var j = 0; j < s.length; j++) {
if (s.charAt(j) !== s2.charAt(j) && /^(38|83|56|65|17|71|06|60|08|80|27|72|49|94|58|85|68|86)$/.test(s.charAt(j) + s2.charAt(j))) rank -= 0.5;
}
out.push({ c: c, rank: rank });
});
out.sort(function (a, b) { return a.rank - b.rank; });
return out.slice(0, 6).map(function (x) { return x.c; });
}

// code to suggest when the part is not in the master. If the master has the same number under another
// suffix, its prefix is used. Otherwise numbers below 1000 are AFL-4 and the rest AFL-D.
function guessCode_(want, raw, items) {
var prefix = want.n < 1000 ? 'AFL-4-' : 'AFL-D-';
var family = (items || []).filter(function (c) { return core_(c) === want.n; })[0];
var padded = want.n < 1000 ? ('00' + want.n).slice(-3) : String(want.n);
if (family) {
var m = String(family).match(/^\(?(AFL3?-[A-Z0-9]-)/i);
if (m) prefix = m[1].toUpperCase();
var d = String(family).match(/^\(?AFL3?-[A-Z0-9]-(\d+)/i);
if (d) padded = d[1];
}
var suffix = '';
if (want.suf) {
var text = String(raw || '');
if (text.indexOf('/') >= 0) suffix = '/' + want.suf;
else if (text.indexOf('(') >= 0) suffix = '(' + want.suf + ')';
else suffix = want.suf;
}
return prefix + padded + suffix;
}

function resolveItem_(mc, partNo, m, section) {
var want = splitCode_(partNo);
if (!want) return { code: '', cands: [], status: 'CHECK', note: 'part no unreadable' };

function sameNumber(list) { return list.filter(function (c) { return core_(c) === want.n; }); }
function sameVariant(list) {
return list.filter(function (c) {
var p = splitCode_(c);
return p && p.n === want.n && p.suf === want.suf;
});
}

// several codes with the same number (AFL-4-1075 and AFL-D-1075): the one
the section's own list knows wins
function preferSection(list) {
if (list.length < 2 || !section || !m.explicitSecItem) return list;
var fit = list.filter(function (c) { return m.explicitSecItem[section + '|' + itemKey_(c)]; });
return fit.length === 1 ? fit : list;
}

var machineList = Object.keys(m.machine[mc] || {});
var onMachine = sameVariant(machineList);

if (onMachine.length === 1) {
var others = sameNumber(machineList);
if (!want.suf && others.length > 1) {
// plain number written, but this machine also runs (A), (B) ... versions of it
return { code: onMachine[0], cands: others, status: 'CHECK', note: 'other variants on this machine, check suffix' };
}
return { code: onMachine[0], cands: [], status: 'OK' };
}
if (onMachine.length > 1) {
return { code: onMachine[0], cands: onMachine, status: 'CHECK', note: 'several codes for this part on this machine' };
}

var inMaster = preferSection(sameVariant(m.items));
if (inMaster.length >= 1) {
if (machineList.length) {
// exists in the master but this machine's list does not have it, could be a misread digit
var cands = inMaster.concat(machineList.filter(function (c) { return inMaster.indexOf(c) < 0; }));
return { code: inMaster[0], cands: cands, status: 'CHECK', note: 'not on this machine list, check part no' };
}
if (inMaster.length === 1) return { code: inMaster[0], cands: [], status: 'OK' };
return { code: inMaster[0], cands: inMaster, status: 'CHECK', note: 'several codes with this number' };
}

var close = sameNumber(m.items);
if (close.length) {
return { code: close[0], cands: close, status: 'CHECK', note: 'this variant is not in the master, pick the right one' };
}
var guess = guessCode_(want, partNo, m.items);
// if this machine has a list, offer it too in case the digits were misread
var near = nearCodes_(want, m, machineList, section);
var cands = [guess].concat(near);
machineList.forEach(function (c) { if (cands.indexOf(c) < 0) cands.push(c); });
return {
code: guess, cands: cands.length > 1 ? cands : [], status: 'NEW',
note: near.length ? 'new item or a misread digit, similar codes: ' + near.slice(0, 3).join(', ') : 'new item, confirm the code'
};
}

// words the registers use for the drill operations
var WORD_ALIAS = { tp: 'tapping', tap: 'tapping', rima: 'reamer', rimon: 'reamer', rimar: 'reamer', rimmer: 'reamer', ream: 'reamer', cs: 'counter', cnt: 'counter', dr: 'drill' };
var DRILL_WORD_OP = { reamer: 'dr_reamer', counter: 'dr_counter-1', tapping: 'dr_tapping-1', drill: 'drill-1' };

// picks one operation from the ones seen before for this machine and item, using what the register says
function pickOperation_(list, written) {
function compact(x) { return String(x).toLowerCase().replace(/[^a-z0-9]/g, ''); }
var w = compact(written);
if (!w) return list.length === 1 ? list[0] : null;
w = WORD_ALIAS[w] || w;

var exact = list.filter(function (o) { return compact(o) === w; });
if (exact.length === 1) return exact[0];

if (/^\d+$/.test(w)) {
var n = parseInt(w, 10);
var byNumber = list.filter(function (o) { var t = o.match(/(\d+)$/); return t && parseInt(t[1], 10) === n; });
if (byNumber.length === 1) return byNumber[0];
var noNumber = list.filter(function (o) { return !/\d$/.test(o); });
if (n === 1 && noNumber.length === 1 && list.length === 1) return noNumber[0];
return null;
}

var byEnd = list.filter(function (o) { return compact(o).slice(-w.length) === w; });
if (byEnd.length === 1) return byEnd[0];

// a word like "tapping", "counter" or "reamer" (with or without a number) that fits only one operation
if (w.length >= 3) {
var inside = list.filter(function (o) { return compact(o).indexOf(w) >= 0; });
if (inside.length === 1) return inside[0];
}
return null;
}


// true when the operation name is the fixed one of another section (FORGING, Trimming, rolling-1 ...)
function opBelongsElsewhere_(op, section) {
var low = String(op).toLowerCase();
return Object.keys(DEFAULT_OP).concat(Object.keys(OP_BASE)).some(function (sec) {
if (sec === section) return false;
if (DEFAULT_OP[sec] && DEFAULT_OP[sec].toLowerCase() === low) return true;
return !!OP_BASE[sec] && low.indexOf(OP_BASE[sec].toLowerCase()) === 0;
});
}


function itemKey_(code) {
return String(code === null || code === undefined ? '' : code).toUpperCase().replace(/\s+/g, '');
}


function resolveOperation_(mc, item, r, section, m) {
var cell = String(r.operation === null || r.operation === undefined ? '' : r.operation).trim();
var digits = cell.replace(/\D/g, '');
if (digits && parseInt(digits, 10) > 9) {
// an operation number is 1 or 2. A bigger number is a feed or a quantity read from the next column.
var copy = {};
Object.keys(r).forEach(function (k) { copy[k] = r[k]; });
copy.operation = null;
var res = resolveOperationCore_(mc, item, copy, section, m);
res.note = (res.note ? res.note + '; ' : '') + 'operation cell had "' + cell + '" (looks like a feed or qty), operation taken from the lists';
return res;
}
return resolveOperationCore_(mc, item, r, section, m);
}


function resolveOperationCore_(mc, item, r, section, m) {
// trimming is always the operation Trimming, even if old entries say something else
if (section === 'TRIMMING') return { op: 'Trimming', note: '' };
var written = String(r.operation === null || r.operation === undefined ? '' : r.operation).trim();
// this machine first, then the same section (another machine of it ran this item)
var key = itemKey_(item);
var list = (m.explicitSecItem && m.explicitSecItem[section + '|' + key]) || m.opByMcItem[mc + '|' + key] || m.opBySecItem[section + '|' + key] || [];

// an operation that is given for the item only, with no section: used when nothing better is known
var anySection = (m.opByItem && m.opByItem[key]) || [];

// 1. this machine and item were seen before
if (list.length) {
// the machine's own history settles which of several operations this item runs here (DRILL-01 956 = counter, DRILL-05 956 = cross)
var mcOps = m.opByMcItem[mc + '|' + key] || [];
var machineUsual = '';
if (list.length > 1 && mcOps.length && list !== mcOps) {
var narrowed = list.filter(function (o) { return mcOps.some(function (x) { return x.toLowerCase() === o.toLowerCase(); }); });
var weakWord = !written || /^(drill|dr|dd)$/.test(written.toLowerCase().replace(/[^a-z]/g, ''));
if (narrowed.length === 1 && (weakWord || !pickOperation_(list, written))) return { op: narrowed[0], note: '' };
if (narrowed.length === 1) machineUsual = narrowed[0];
if (narrowed.length > 1) list = narrowed;
}
var hit = pickOperation_(list, written);
if (hit && machineUsual && hit.toLowerCase() !== machineUsual.toLowerCase()) {
return { op: hit, note: 'register says ' + hit + ', but ' + mc + ' usually runs ' + machineUsual + ' for this item, check' };
}
if (hit) return { op: hit, note: '' };
var regNum = parseInt(written.replace(/\D/g, ''), 10);
if (list.length === 1 && OP_BASE[section] && written && !isNaN(regNum)) {
// rolling-2, traub-2: the register says which operation number was run
return { op: OP_BASE[section] + '-' + regNum, note: 'register shows operation ' + regNum + ', the item list has ' + list[0] };
}
if (list.length === 1) {
return { op: list[0], note: written ? 'register shows operation ' + written + ', the item list has ' + list[0] : '' };
}
return { op: list[0], note: 'pick the operation: ' + list.join(' / ') };
}

// 1b. the item list has an operation for this item but does not say for which section
if (!OP_BASE[section] && !DEFAULT_OP[section]) {
var fitting = anySection.filter(function (o) { return !opBelongsElsewhere_(o, section); });
if (fitting.length === 1) return { op: fitting[0], note: 'operation taken from the item list, check' };
}

// 1c. DRILL, item not in the list for this word: take the operation the register names (Rima -> dr_reamer)
if (section === 'DRILL' && written) {
var word = written.toLowerCase().replace(/[^a-z0-9]/g, '');
var kind = DRILL_WORD_OP[WORD_ALIAS[word] || word];
if (kind) return { op: kind, note: 'operation taken from the word "' + written + '", not in the item list, check' };
}

// 2. never seen: name + number from the register (rolling-2, traub-1 ...)
var base = OP_BASE[section];
if (base) {
var num = parseInt(written.replace(/\D/g, ''), 10);
return { op: base + '-' + (isNaN(num) ? 1 : num), note: (written && isNaN(num)) ? 'check operation' : '' };
}
if (DEFAULT_OP[section]) return { op: DEFAULT_OP[section], note: '' };
if (section === 'CLG' && /^[RF]$/i.test(written)) return { op: 'CLG-' + written.toUpperCase(), note: 'new for this item, check operation' };
// a bare number or empty text is no use as an operation name
return { op: /^[a-z]/i.test(written) ? written : '', note: 'operation not in master, check' };
}


// "1 1/2", "1½", "5.5", "1-1/2", "2:30", "90 min", "1h 30m" -> hours as a number.
// Returns {hours, note}. A note is set when the text was only a guess (like 11/2 meaning 1 1/2).
function parseHours_(value) {
if (value === null || value === undefined || value === '') return { hours: NaN, note: '' };
if (typeof value === 'number') return { hours: value, note: '' };

var t = String(value).trim();
if (!t) return { hours: NaN, note: '' };
t = t.replace(/\\\(|\\\)/g, '') // \( \) left over from copied maths notation
.replace(/\\frac\{(\d+)\}\{(\d+)\}/g, ' $1/$2 ')
.replace(/⁄/g, '/') // fraction slash
.replace(/(\d),(\d)/g, '$1.$2') // 5,5 -> 5.5
.replace(/\s+/g, ' ')
.trim();

var m;
var uni = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
if ((m = t.match(/^(\d+)?\s*([½¼¾⅓⅔⅛])$/))) {
return { hours: (m[1] ? Number(m[1]) : 0) + uni[m[2]], note: '' };
}
// whole number, a separator (space, - + &), then a fraction: 1 1/2, 1-1/2
if ((m = t.match(/^(\d+)\s*[-+&\s]\s*(\d+)\s*\/\s*(\d+)$/))) {
var den = Number(m[3]);
if (den > 0 && Number(m[2]) < den) return { hours: Number(m[1]) + Number(m[2]) / den, note: '' };
}
if ((m = t.match(/^(\d+)\s*\/\s*(\d+)$/))) {
var a2 = Number(m[1]), b2 = Number(m[2]);
if (b2 > 0 && a2 < b2) return { hours: a2 / b2, note: '' };
// 11/2 is most likely 1 1/2 (the space was lost): whole number + last digit over the bottom number
var digits = m[1];
if (b2 > 1 && digits.length >= 2 && Number(digits.slice(-1)) < b2) {
var whole = Number(digits.slice(0, -1)), top = Number(digits.slice(-1));
return { hours: whole + top / b2, note: 'read "' + t + '" as ' + whole + ' ' + top + '/' + b2 };
}
return { hours: a2 / b2, note: '' };
}
if ((m = t.match(/^(\d+(?:\.\d+)?)\s*h\w*\s*(\d+)\s*m\w*$/i))) return { hours: Number(m[1]) + Number(m[2]) / 60, note: '' };
if ((m = t.match(/^(\d+(?:\.\d+)?)\s*m(?:in\w*)?$/i))) return { hours: Number(m[1]) / 60, note: '' };
if ((m = t.match(/^(\d+(?:\.\d+)?)\s*h(?:r|rs|our|ours)?$/i))) return { hours: Number(m[1]), note: '' };
if ((m = t.match(/^(\d+):(\d{2})$/))) return { hours: Number(m[1]) + Number(m[2]) / 60, note: '' };
if ((m = t.match(/^(\d*\.?\d+)$/))) return { hours: Number(m[1]), note: '' };
// a number with a unit and a remark after it
if ((m = t.match(/^(\d+(?:\.\d+)?)(?:\s+(\d+)\s*\/\s*(\d+))?\s*(hours?|hrs?|hr|h|minutes?|mints?|mins?|min)\b/i))) {
var amount = Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
var inMinutes = m[4].charAt(0).toLowerCase() === 'm';
return { hours: inMinutes ? amount / 60 : amount, note: 'read "' + t.slice(0, 30) + '" as ' + amount + (inMinutes ? ' min' : ' h') };
}
// a fraction with a remark: "1/2 Setting"
if ((m = t.match(/^(\d+)\s*\/\s*(\d+)\s+[A-Za-z]/)) && Number(m[2]) > Number(m[1])) {
return { hours: Number(m[1]) / Number(m[2]), note: 'read "' + t.slice(0, 30) + '" as ' + m[1] + '/' + m[2] + ' h' };
}
return { hours: NaN, note: 'could not read the time "' + t + '"' };
}


// plan, downtime and run hours of one row. The text cells are used when they are there, the numbers otherwise.
function readTimes_(r) {
var notes = [];
function one(text, number) {
var p = parseHours_(text !== undefined && text !== null && text !== '' ? text : number);
if (p.note) notes.push(p.note);
return p.hours;
}

var plan = one(r.plan_hrs_text, r.plan_hrs);

var down = 0;
var parts = [];
if (r.down_detail && r.down_detail.length) {
r.down_detail.forEach(function (d) {
var h = one(d.hrs_text, d.hrs);
if (!isNaN(h)) { down += h; parts.push(d.col + ' ' + (Math.round(h * 100) / 100) + 'h'); }
});
} else {
var h2 = one(r.down_hrs_text, r.down_hrs);
if (!isNaN(h2)) down = h2;
}

var hasRun = r.run_hrs_text !== undefined && r.run_hrs_text !== null && r.run_hrs_text !== ''
|| (r.run_hrs !== null && r.run_hrs !== undefined && r.run_hrs !== '');
var run = hasRun ? one(r.run_hrs_text, r.run_hrs) : NaN;
if (hasRun && isNaN(run)) hasRun = false;

return { plan: plan, down: down, run: run, hasRun: hasRun, detail: parts.join(', '), notes: notes };
}


var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function isoDate_(y, mo, d) {
y = Number(y); mo = Number(mo); d = Number(d);
if (!(y >= 2000 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return '';
return y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
}

// The date cell is read as written (19/11/26 is 19 Nov 2026). An answer like 2019-11-26 is the same date
// read the wrong way round (year first), so day and year are swapped back.
function normalizeDate_(r, today) {
var thisYear = today ? Number(today.slice(0, 4)) : new Date().getFullYear();
var text = String(r.date_text === null || r.date_text === undefined ? '' : r.date_text).trim();
if (!text && r.date && !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date).trim())) text = String(r.date).trim();
var m;
if (text) {
if ((m = text.match(/^(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{2}|\d{4})$/))) {
var iso = isoDate_(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), m[2], m[1]);
if (iso) return { iso: iso, note: '' };
}
if ((m = text.match(/^(\d{1,2})\s*[\/\-.]\s*(\d{1,2})$/))) {
var iso2 = isoDate_(thisYear, m[2], m[1]);
if (iso2) return { iso: iso2, note: '' };
}
if ((m = text.match(/^(\d{1,2})\s*[-\s]?\s*([A-Za-z]{3})[a-z]*\.?\s*[-\s]?\s*(\d{2}|\d{4})?$/)) && MONTHS[m[2].toLowerCase()]) {
var year3 = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : thisYear;
var iso3 = isoDate_(year3, MONTHS[m[2].toLowerCase()], m[1]);
if (iso3) return { iso: iso3, note: '' };
}
}
var s = String(r.date === null || r.date === undefined ? '' : r.date).trim();
if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) {
if (Math.abs(Number(m[1]) - thisYear) <= 1) return { iso: s, note: '' };
var swapped = isoDate_(2000 + Number(m[3]), m[2], Number(m[1]) - 2000);
if (swapped && Math.abs(Number(swapped.slice(0, 4)) - thisYear) <= 1) {
return { iso: swapped, note: 'date read as ' + swapped + ' (the photo answer was ' + s + ')' };
}
return { iso: s, note: '' };
}
if (s) return { iso: '', note: 'date "' + s + '" not readable' };
return { iso: '', note: '' };
}


// days from date b to date a, both as yyyy-mm-dd
function daysBetween_(a, b) {
var pa = String(a).match(/^(\d{4})-(\d{2})-(\d{2})$/);
var pb = String(b).match(/^(\d{4})-(\d{2})-(\d{2})$/);
if (!pa || !pb) return NaN;
return Math.round((Date.UTC(+pa[1], +pa[2] - 1, +pa[3]) - Date.UTC(+pb[1], +pb[2] - 1, +pb[3])) / 86400000);
}


function resolveRow_(r, m, forced) {
var unsure = r.unsure || [];
var notes = [];
var status = 'OK';
(r.extra_notes || []).forEach(function (n) { status = 'CHECK'; notes.push(n); });

var dateInfo = normalizeDate_(r, m.today);
if (dateInfo.iso) r.date = dateInfo.iso;
if (dateInfo.note) { status = 'CHECK'; notes.push(dateInfo.note); }

var mcInfo = forced ? mcForSection_(r.mc, forced) : { mc: canonMc_(r.mc), note: '' };
var mc = mcInfo.mc;
if (mcInfo.note) { status = 'CHECK'; notes.push(mcInfo.note); }

var section = /^TRM-/.test(mc) ? 'TRIMMING' : (forced || sectionFor_(mc, m));
if (!section) { status = 'CHECK'; notes.push('machine not recognised'); }

var item = resolveItem_(mc, r.part_no, m, section);
if (item.status === 'NEW') status = 'NEW';
if (item.status === 'CHECK') status = 'CHECK';
if (item.note) notes.push(item.note);

var oper = resolveOperation_(mc, item.code, r, section, m);
if (oper.note) { status = 'CHECK'; notes.push(oper.note); }

var op = matchOperator_(r.operator, m.operators);
if (m.operators.length && !op.ok) { status = 'CHECK'; notes.push('operator not in list'); }
if (op.fixed) notes.push('operator read as ' + op.fixed);

var times = readTimes_(r);
var plan = times.plan;
var down = times.down;
var hasRun = times.hasRun;
var prodTime = 0;
if (hasRun) prodTime = Math.round(times.run * 60);
else if (!isNaN(plan)) prodTime = Math.round((plan - down) * 60);
if (times.notes.length) { status = 'CHECK'; times.notes.forEach(function (n) { notes.push(n); }); }
if (!prodTime || prodTime <= 0) { status = 'CHECK'; notes.push('check prod time'); }
else if (prodTime > 16 * 60) { status = 'CHECK'; notes.push('prod time is over 16 hours, check how it was written'); }

if (section && CONFIG.verifiedSections.indexOf(section) < 0) {
status = 'CHECK';
notes.push('section not tested yet, check prod time and qty');
}
if (r.qty === null || r.qty === undefined) { status = 'CHECK'; notes.push('qty missing'); }

var qtyNum = Number(r.qty);
var planQty = Number(r.plan_qty);
var effPct = (r.eff_pct === null || r.eff_pct === undefined || r.eff_pct === '') ? NaN : Number(r.eff_pct);
if (qtyNum > 0 && planQty > 0) {
if (Math.abs(qtyNum - planQty) <= planQty * 0.005 && (isNaN(effPct) || effPct < 97)) {
status = 'CHECK';
notes.push('qty is the same as plan qty, probably the wrong column');
}
if (!isNaN(effPct)) {
var calc = qtyNum / planQty * 100;
if (Math.abs(calc - effPct) > 2.5) {
status = 'CHECK';
notes.push('qty does not match the efficiency in the register (' + Math.round(calc) + '% vs ' + effPct + '%), about ' + Math.round(effPct / 100 * planQty) + ' would fit');
}
}
}
}
if (unsure.length) { status = 'CHECK'; notes.push('unsure: ' + unsure.join(', ')); }

// plan qty is feed x plan hours in the register, so the hours can be checked against it
var feedNum = Number(r.feed);
if (!hasRun && CONFIG.verifiedSections.indexOf(section) >= 0 && feedNum > 0 && planQty > 0 && plan > 0) {
var hoursFromQty = planQty / feedNum;
if (Math.abs(hoursFromQty - plan) > 0.3) {
status = 'CHECK';
notes.push('plan hrs ' + plan + ' does not match plan qty / feed (' + (Math.round(hoursFromQty * 10) / 10) + ' h), check the time');
}
}

// feed: a missing or odd value would show up as #NUM! or a wrong efficiency in the sheet
var feedValue = Number(r.feed);
if (r.feed === null || r.feed === undefined || r.feed === '' || isNaN(feedValue)) {
status = 'CHECK'; notes.push('feed missing, type it');
} else if (feedValue < 10 || feedValue > 100000) {
status = 'CHECK'; notes.push('feed ' + feedValue + ' looks wrong');
}

var seenFeeds = m.feedByMcItem && m.feedByMcItem[mc + '|' + itemKey_(item.code)];
if (seenFeeds && seenFeeds.length && !isNaN(feedValue) && feedValue > 0) {
var known = seenFeeds.some(function (f) { return Math.abs(f - feedValue) <= Math.max(1, f * 0.03); });
if (!known) {
status = 'CHECK';
notes.push('feed ' + feedValue + ' was not seen for this machine and item before (' + seenFeeds.slice(0, 3).join(' / ') + ')');
}
}
if (Number(r.qty) > 150000) { status = 'CHECK'; notes.push('qty ' + r.qty + ' is far too big, columns may be mixed up'); }

// a date that is in the future or too old is most likely a misread digit (14 read as 24)
if (m.today && r.date) {
var gap = daysBetween_(m.today, r.date);
if (isNaN(gap)) { status = 'CHECK'; notes.push('date not readable'); }
else if (gap < 0) { status = 'CHECK'; notes.push('date ' + r.date + ' is in the future'); }
else if (gap > CONFIG.dateWindowDays) { status = 'CHECK'; notes.push('date is ' + gap + ' days old, check it'); }
}

var downDetail = times.detail;

return {
section: section, mc: mc, shift: String(r.shift || '').toUpperCase(),
date: r.date,
item: item.code, cands: item.cands, operation: oper.op, feed: r.feed, operator: op.name, prodTime: prodTime, qty: (r.qty === null || r.qty === undefined) ? '' : r.qty,
planHrs: hasRun ? (Math.round(times.run * 100) / 100) + ' (run)' : (isNaN(plan) ? '' : plan), downHrs: Math.round(down * 100) / 100, downDetail: downDetail,
planQty: isNaN(planQty) ? '' : planQty, effPct: isNaN(effPct) ? '' : effPct,
partName: r.part_name || '', partNo: r.part_no,
status: status, notes: notes.join('; ')
};
}


function matchOperator_(name, operators) {
var typed = String(name || '').toUpperCase().replace(/\s+/g, ' ').trim();
if (!typed) return { name: '', ok: false };
if (operators.indexOf(typed) >= 0) return { name: typed, ok: true };

// two people on one machine: SUKBIR+RAMPAL, match each name on its own
var parts = typed.split(/\s*(?:\+|&|,|\bAND\b)\s*/).filter(Boolean);
if (parts.length > 1) {
var each = parts.map(function (p) { return matchOne_(p, operators); });
return {
name: each.map(function (x) { return x.name; }).join('+'),
ok: each.every(function (x) { return x.ok; })
};
}
return matchOne_(typed, operators);
}

// one name against the list, small spelling mistakes are fixed (SOMNIR -> SOMBIR)
function matchOne_(typed, operators) {
if (operators.indexOf(typed) >= 0) return { name: typed, ok: true };
var limit = typed.length <= 8 ? 1 : 2;
var best = null;
var bestDist = 99;
operators.forEach(function (o) {
if (o.charAt(0) !== typed.charAt(0)) return; // a different first letter is a different person
var d = distance_(typed, o);
if (d < bestDist) { bestDist = d; best = o; }
});
if (best && bestDist <= limit) return { name: best, ok: true, fixed: typed + ' -> ' + best };
return { name: typed, ok: false };
}


// edit distance between two strings
function distance_(a, b) {
var dp = [];
for (var i = 0; i <= a.length; i++) dp[i] = [i];
for (var j = 1; j <= b.length; j++) dp[0][j] = j;
for (i = 1; i <= a.length; i++) {
for (j = 1; j <= b.length; j++) {
var cost = a[i - 1] === b[j - 1] ? 0 : 1;
dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
}
}
return dp[a.length][b.length];
}


// ---- writing to the sheet ----

function norm_(s) {
return String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
}

// finds the header row and the column of each field by header name, changes nothing in the sheet
function findHeaders_(sh) {
var lastCol = Math.max(sh.getLastColumn(), 1);
var top = sh.getRange(1, 1, Math.min(5, Math.max(sh.getLastRow(), 1)), lastCol).getValues();

var headerRow = -1;
for (var i = 0; i < top.length; i++) {
if (top[i].some(function (v) { return norm_(v) === 'm/c no'; })) { headerRow = i + 1; break; }
}
if (headerRow < 0) return null;

var found = {};
top[headerRow - 1].forEach(function (v, idx) {
if (!found[norm_(v)]) found[norm_(v)] = idx + 1;
});

var map = {};
var missing = [];
Object.keys(HEADERS).forEach(function (k) {
var col = found[HEADERS[k]];
if (col) map[k] = col;
else if (k !== 'status') missing.push(HEADERS[k]);
});
return { map: map, missing: missing, headerRow: headerRow, lastCol: lastCol };
}


// same, for the Record tab: stops with a clear message and adds the Status column if it is not there
function headerMap_(sh) {
var h = findHeaders_(sh);
if (!h) throw new Error('Header row with "M/C No" not found in the first 5 rows of the Record tab.');
if (h.missing.length) throw new Error('Missing header(s) in the Record tab: ' + h.missing.join(', '));

if (!h.map.status && CONFIG.writeStatus) {
h.map.status = h.lastCol + 1;
if (h.map.status > sh.getMaxColumns()) sh.insertColumnAfter(sh.getMaxColumns());
sh.getRange(h.headerRow, h.map.status).setValue('Status');
}
return { map: h.map, headerRow: h.headerRow, lastCol: Math.max(h.lastCol, h.map.status || 0) };
}


// called from the page when Save is pressed
function saveRows(rows) {
var ss = CONFIG.recordSheetId ? SpreadsheetApp.openById(CONFIG.recordSheetId) : SpreadsheetApp.getActiveSpreadsheet();
var sh = ss.getSheetByName(CONFIG.recordTab);
if (!sh) throw new Error('Tab "' + CONFIG.recordTab + '" not found.');
var tz = ss.getSpreadsheetTimeZone();

var lock = LockService.getScriptLock();
lock.waitLock(20000);
try {
var hm = headerMap_(sh);
var m = hm.map;
var first = hm.headerRow + 1;

// next empty row = row after the last one that has a date
var last = Math.max(sh.getLastRow(), first);
var dates = sh.getRange(1, m.date, last, 1).getValues();
var r = last;
while (r >= first && !dates[r - 1][0]) r--;
var row = Math.max(r + 1, first);

// remember recent rows so the same entry is not saved twice
var seen = {};
var from = Math.max(first, row - CONFIG.dupLookback);
if (row > from) {
sh.getRange(from, 1, row - from, hm.lastCol).getValues().forEach(function (v) {
var d = v[m.date - 1];
var day = d instanceof Date ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : String(d);
seen[[day, v[m.shift - 1], v[m.mc - 1], v[m.item - 1], Number(v[m.qty - 1]), Number(v[m.prodTime - 1])].join('|')] = true;
});
}

var saved = 0, edited = 0, checks = 0, news = 0;
var skipped = [];

rows.forEach(function (x) {
var key = [x.date, x.shift, x.mc, x.item, Number(x.qty), Number(x.prodTime)].join('|');
if (seen[key]) {
skipped.push(x.mc + ' ' + x.shift + ' ' + x.item);
return;
}

var date;
try {
// parsed in the spreadsheet time zone so the day does not shift
date = Utilities.parseDate(String(x.date), tz, 'yyyy-MM-dd');
} catch (e) {
throw new Error('Date "' + x.date + '" is not valid (row ' + x.mc + ' ' + x.shift + '). Use the date box.');
}

var cells = [
[m.section, x.section], [m.mc, x.mc], [m.shift, x.shift],
[m.date, CONFIG.dateStyle === 'text' ? Utilities.formatDate(date, tz, 'd-MMM') : date],
[m.item, x.item], [m.operation, x.operation], [m.feed, numberOrBlank_(x.feed)],
[m.operator, x.operator], [m.prodTime, numberOrBlank_(x.prodTime)], [m.qty, numberOrBlank_(x.qty)]
];
if (m.status) cells.push([m.status, x.status + (x.notes ? ' | ' + x.notes : '')]);
writeCells_(sh, row, cells);
if (CONFIG.dateStyle !== 'text') sh.getRange(row, m.date).setNumberFormat('d-MMM');
// Feed (Master), Item Name and Eff% are formulas, so they are never written here

// not added to seen: two real runs of one machine in the same photo must both be saved
row++;
saved++;
if (x.edited) edited++;
if (x.status === 'CHECK') checks++;
if (x.status === 'NEW') news++;
});

logRun_(saved, skipped.length, edited, checks, news);
return { saved: saved, skipped: skipped };
} finally {
lock.releaseLock();
}
}


function numberOrBlank_(v) {
var n = Number(v);
return (v === '' || v === null || v === undefined || !isFinite(n)) ? '' : n;
}

// writes [column, value] pairs into one row, columns that sit next to each other go in a single call
function writeCells_(sh, row, cells) {
cells.sort(function (a, b) { return a[0] - b[0]; });
var i = 0;
while (i < cells.length) {
var j = i;
var values = [cells[i][1]];
while (j + 1 < cells.length && cells[j + 1][0] === cells[j][0] + 1) {
// Save run summary (append or update Log)
function logRun(runId, summary) {
const ss = getSpreadsheet();
let sh = ss.getSheetByName('Log');
if (!sh) {
sh = ss.insertSheet('Log');
sh.appendRow(['Run Id', 'Date', 'Sheet', 'Saved', 'Total Qty', 'Checks', 'Time']);
}
// If row exists, update it
const data = sh.getDataRange().getValues();
const idx = data.findIndex(r => r[0] === runId);
if (idx > -1) {
const row = [runId, summary.date, summary.sheet, summary.saved, summary.totalQty, summary.checks.join(','), summary.time];
sh.getRange(idx + 1, 1, 1, 7).setValues([row]);
return;
}
sh.appendRow([runId, summary.date, summary.sheet, summary.saved, summary.totalQty, summary.checks.join(','), summary.time]);
}
// ---- saveRunSummary ----
function saveRunSummary(runId, summary) {
return logRun(runId, summary);
}
}
