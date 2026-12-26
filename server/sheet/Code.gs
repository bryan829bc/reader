/**
 * 朗讀 Reader 家人密碼表（Google Sheets Apps Script）
 *
 * The sheet keeps each family member's 4-digit Reader passcode. Bryan can type or change a
 * passcode here; the Mac mini picks it up within about 5 minutes (straight away when that
 * person next tries to log in). A passcode someone sets or changes in the app is written here too.
 *
 * Setup (once): Extensions > Apps Script, paste this file, Save, run `setup`, allow access,
 * then Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone), copy the URL,
 * and use the sheet menu 「朗讀 Reader」>「整 Mac 接駁碼」.
 * Nothing secret is in this file: the shared secret is made by `setup` and kept in Script Properties.
 */
var SHEET = '密碼';
var HEAD = ['名', '帳戶', '密碼（4 位數字）', '最後改', '改自', 'updatedMs'];
var FAMILY = [['Alvin', 'alvin'], ['Heidi', 'heidi'], ['Bryan', 'bryan'], ['Samantha', 'samantha'], ['Zac', 'zac'], ['Anna', 'anna']];
var COL = { name: 1, id: 2, pin: 3, when: 4, src: 5, ms: 6 };

function onOpen() {
  SpreadsheetApp.getUi().createMenu('朗讀 Reader')
    .addItem('整 Mac 接駁碼', 'showConnectCode')
    .addItem('檢查密碼格式', 'checkAll')
    .addToUi();
}

function setup() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(SHEET) || ss.insertSheet(SHEET, 0);
  sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold').setBackground('#e8eefc');
  sh.getRange(2, COL.pin, 200, 1).setNumberFormat('@');                 // plain text: keeps 0 at the front
  var ids = sh.getRange(2, COL.id, Math.max(1, sh.getLastRow()), 1).getValues().map(function (r) { return String(r[0]); });
  FAMILY.forEach(function (f) { if (ids.indexOf(f[1]) < 0) sh.appendRow([f[0], f[1], '', '', '', '']); });
  sh.getRange(2, COL.pin, 200, 1).setNumberFormat('@');
  sh.hideColumns(COL.ms);
  sh.setFrozenRows(1);
  sh.setColumnWidth(COL.name, 120); sh.setColumnWidth(COL.pin, 150); sh.setColumnWidth(COL.when, 150);
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('SECRET')) p.setProperty('SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  var def = ss.getSheetByName('Sheet1') || ss.getSheetByName('工作表1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);
  SpreadsheetApp.getUi && safeAlert('設定好咗 ✅\n\n下一步：「部署」>「新增部署」> 網頁應用程式（執行身分：我；存取權：所有人），複製網址，再用頂部選單「朗讀 Reader」>「整 Mac 接駁碼」。');
}

function safeAlert(msg) { try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); } }

function showConnectCode() {
  var ui = SpreadsheetApp.getUi(), p = PropertiesService.getScriptProperties();
  if (!p.getProperty('SECRET')) setup();
  var r = ui.prompt('整 Mac 接駁碼', '貼上部署之後嘅「網頁應用程式」網址（https://script.google.com/macros/s/…/exec）：', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var url = r.getResponseText().trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { ui.alert('網址唔啱：要係 script.google.com/macros/s/…/exec 嗰條。'); return; }
  var code = Utilities.base64EncodeWebSafe(JSON.stringify({ u: url, s: p.getProperty('SECRET') })).replace(/=+$/, '');
  var html = HtmlService.createHtmlOutput(
    '<p style="font:15px sans-serif">複製下面成段，喺 Mac「終端機」行安裝指令時貼上：</p>' +
    '<textarea id="c" style="width:100%;height:110px;font:13px monospace" readonly>' + code + '</textarea>' +
    '<p><button onclick="var t=document.getElementById(\'c\');t.select();document.execCommand(\'copy\');this.textContent=\'已複製 ✅\'">複製</button></p>' +
    '<p style="font:13px sans-serif;color:#666">呢段碼可以讀同改大家嘅密碼，唔好傳畀人。</p>').setWidth(460).setHeight(260);
  ui.showModalDialog(html, 'Mac 接駁碼');
}

/* ---- Bryan edits a passcode by hand ---- */
function onEdit(e) {
  var sh = e.range.getSheet(); if (sh.getName() !== SHEET) return;
  var r0 = e.range.getRow(), c0 = e.range.getColumn(), nr = e.range.getNumRows(), nc = e.range.getNumColumns();
  if (c0 > COL.pin || c0 + nc - 1 < COL.pin) return;
  for (var row = Math.max(2, r0); row < r0 + nr; row++) fixPin(sh, row, '表');
}
function fixPin(sh, row, src) {
  var cell = sh.getRange(row, COL.pin), v = String(cell.getDisplayValue()).trim();
  if (/^\d{1,3}$/.test(v)) { v = ('0000' + v).slice(-4); cell.setNumberFormat('@').setValue(v); cell.setNote('前面嘅 0 被試算表食咗，已經補返。'); }
  if (v === '') { cell.setBackground(null).setNote(''); return; }
  if (!/^\d{4}$/.test(v)) { cell.setBackground('#ffd6d6').setNote('要 4 個數字，例如 0427。呢格未生效。'); return; }
  cell.setBackground(null); if (!cell.getNote().match(/補返/)) cell.setNote('');
  var now = new Date();
  sh.getRange(row, COL.when).setValue(Utilities.formatDate(now, 'Asia/Hong_Kong', 'dd/MM/yyyy HH:mm'));
  sh.getRange(row, COL.src).setValue(src === '表' ? 'Google 表' : 'App');
  sh.getRange(row, COL.ms).setValue(now.getTime());
}
function checkAll() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET); var bad = [];
  for (var row = 2; row <= sh.getLastRow(); row++) {
    var v = String(sh.getRange(row, COL.pin).getDisplayValue()).trim();
    if (v && !/^\d{4}$/.test(v)) bad.push(sh.getRange(row, COL.name).getValue());
  }
  safeAlert(bad.length ? '以下嘅密碼唔係 4 個數字，未生效：' + bad.join('、') : '全部密碼格式啱 ✅');
}

/* ---- the Mac mini talks to the sheet (needs the secret) ---- */
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function okSecret(s) { var k = PropertiesService.getScriptProperties().getProperty('SECRET'); return k && s && s === k; }
function rows() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET); var n = sh.getLastRow() - 1; if (n < 1) return [];
  return sh.getRange(2, 1, n, HEAD.length).getDisplayValues().map(function (r, i) {
    return { row: i + 2, name: r[0], id: String(r[1]).trim().toLowerCase(), pin: String(r[2]).trim(), ms: Number(r[5]) || 0 };
  }).filter(function (x) { return x.id; });
}
function doGet(e) { return out({ ok: true, app: 'reader-pins' }); }   // nothing secret over GET: the Mac uses POST
function doPost(e) {
  var b = {}; try { b = JSON.parse(e.postData.contents); } catch (err) { return out({ error: 'json' }); }
  if (!okSecret(b.s)) return out({ error: 'secret' });
  if (b.a === 'ping') return out({ ok: true });
  if (b.a === 'list') return out({ ok: true, users: rows().map(function (x) { return { id: x.id, name: x.name, pin: /^\d{4}$/.test(x.pin) ? x.pin : '', ms: x.ms }; }) });
  if (b.a !== 'set' || !/^\d{4}$/.test(String(b.pin)) || !b.id) return out({ error: 'bad' });
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var sh = SpreadsheetApp.getActive().getSheetByName(SHEET), all = rows(), hit = all.filter(function (x) { return x.id === String(b.id); })[0];
    var ms = Number(b.ms) || Date.now();
    if (hit && hit.ms > ms) return out({ ok: true, kept: 'sheet newer' });     // Bryan changed it after: keep his
    var row = hit ? hit.row : sh.getLastRow() + 1;
    if (!hit) sh.getRange(row, 1, 1, 2).setValues([[b.name || b.id, b.id]]);
    sh.getRange(row, COL.pin).setNumberFormat('@').setValue(String(b.pin)).setBackground(null).setNote('');
    sh.getRange(row, COL.when).setValue(Utilities.formatDate(new Date(ms), 'Asia/Hong_Kong', 'dd/MM/yyyy HH:mm'));
    sh.getRange(row, COL.src).setValue('App');
    sh.getRange(row, COL.ms).setValue(ms);
    return out({ ok: true });
  } finally { lock.releaseLock(); }
}
