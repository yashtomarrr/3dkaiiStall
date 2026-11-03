/**
 * 3dkaii Stall Tool — Google Apps Script backend.
 *
 * Paste this into Extensions → Apps Script of your Google Sheet, change SYNC_KEY,
 * then Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).
 *
 * Protocol (every request must carry the sync key):
 *   GET  ?action=ping&key=…                 → { ok, serverTime }
 *   GET  ?action=pull&key=…&since=<iso>     → { ok, serverTime, data: { Products:[…], … } }
 *   POST (text/plain) { key, action:'push', records:[{ table, id, updatedAt, … }] }
 *                                           → { ok, serverTime, results:[{ table, id, status }] }
 *
 * Every record is upserted by id (retries never duplicate). The newer updatedAt wins.
 * syncedAt is stamped by the server so phones with wrong clocks still pull correctly.
 */

var SYNC_KEY = 'change-me-to-a-long-random-secret';

var TABLES = ['Products', 'Events', 'Sales', 'Expenses', 'Sellers', 'Days'];
var BASE_HEADERS = ['id', 'updatedAt', 'deleted', 'syncedAt'];

function doGet(e) {
  var p = (e && e.parameter) || {};
  return handle_(p.action, p.key, p);
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_json' });
  }
  return handle_(body.action, body.key, body);
}

function handle_(action, key, args) {
  if (!key || String(key) !== SYNC_KEY) return json_({ ok: false, error: 'bad_key' });
  try {
    if (action === 'ping') return json_({ ok: true, serverTime: now_(), tables: TABLES });
    if (action === 'pull') return json_(pull_(String(args.since || '')));
    if (action === 'push') return json_(push_(args.records || []));
    return json_({ ok: false, error: 'unknown_action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/** Run once from the editor if you want the tabs created before the first sync. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  TABLES.forEach(function (t) { sheet_(ss, t); });
}

function push_(records) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var stamp = now_();
    var results = [];
    var byTable = {};
    records.forEach(function (r) {
      if (!r || !r.id || TABLES.indexOf(r.table) < 0) return;
      (byTable[r.table] = byTable[r.table] || []).push(r);
    });

    Object.keys(byTable).forEach(function (t) {
      var sh = sheet_(ss, t);
      var headers = headers_(sh);
      var headerCount = headers.length;
      byTable[t].forEach(function (r) {
        Object.keys(r).forEach(function (k) {
          if (k !== 'table' && headers.indexOf(k) < 0) headers.push(k);
        });
      });
      if (sh.getMaxColumns() < headers.length) {
        sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
      }
      if (headers.length > headerCount) {
        sh.getRange(1, 1, 1, headers.length).setNumberFormat('@').setValues([headers]);
      }

      var lastRow = sh.getLastRow();
      var rows = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, headers.length).getDisplayValues() : [];
      var index = {};
      rows.forEach(function (row, i) { if (row[0]) index[row[0]] = i; });
      var updCol = headers.indexOf('updatedAt');
      var changed = {};
      var appended = [];

      byTable[t].forEach(function (r) {
        var i = index[r.id];
        var row;
        if (i === undefined) {
          row = headers.map(function () { return ''; });
          index[r.id] = rows.length;
          rows.push(row);
          appended.push(rows.length - 1);
        } else {
          row = rows[i];
          if (row[updCol] && String(row[updCol]) > String(r.updatedAt || '')) {
            results.push({ table: t, id: r.id, status: 'stale' });
            return;
          }
          if (appended.indexOf(i) < 0) changed[i] = true;
        }
        headers.forEach(function (h, c) {
          if (h === 'syncedAt') row[c] = stamp;
          else if (Object.prototype.hasOwnProperty.call(r, h)) row[c] = cell_(r[h]);
          else if (row[c] === undefined) row[c] = '';
        });
        results.push({ table: t, id: r.id, status: 'ok' });
      });

      Object.keys(changed).forEach(function (i) {
        i = Number(i);
        sh.getRange(i + 2, 1, 1, headers.length).setNumberFormat('@').setValues([rows[i]]);
      });
      if (appended.length) {
        var block = appended.map(function (i) { return rows[i]; });
        sh.getRange(appended[0] + 2, 1, block.length, headers.length).setNumberFormat('@').setValues(block);
      }
    });

    SpreadsheetApp.flush();
    return { ok: true, serverTime: stamp, results: results };
  } finally {
    lock.releaseLock();
  }
}

function pull_(since) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var serverTime = now_();
    var data = {};
    TABLES.forEach(function (t) {
      var sh = sheet_(ss, t);
      var lastRow = sh.getLastRow();
      var lastCol = sh.getLastColumn();
      data[t] = [];
      if (lastRow < 2) return;
      var values = sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
      var headers = values[0];
      var syncCol = headers.indexOf('syncedAt');
      for (var r = 1; r < values.length; r++) {
        var row = values[r];
        if (!row[0]) continue;
        if (since && syncCol >= 0 && row[syncCol] < since) continue;
        var obj = {};
        headers.forEach(function (h, c) { if (h) obj[h] = row[c]; });
        data[t].push(obj);
      }
    });
    return { ok: true, serverTime: serverTime, data: data };
  } finally {
    lock.releaseLock();
  }
}

function sheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, BASE_HEADERS.length).setNumberFormat('@').setValues([BASE_HEADERS]);
    sh.setFrozenRows(1);
  } else if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, BASE_HEADERS.length).setNumberFormat('@').setValues([BASE_HEADERS]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function headers_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), 1);
  return sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0].filter(function (h) { return h !== ''; });
}

function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function now_() {
  return new Date().toISOString();
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
