const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('the business name "Turas Lubtha" gets its accent; other names are left alone', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO settings (key, value) VALUES ('dealer_name', 'Turas Lubtha') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('brand_name', 'Maple Motors') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  createApp(db, { noTimers: true });
  const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k).value;
  assert.equal(get('dealer_name'), 'Turas Lúbtha');
  assert.equal(get('brand_name'), 'Maple Motors');
});
