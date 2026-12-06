'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseAmount, crc16, createCharge, createChargeHandler } = require('./src/cobranca-pix');

const key = '+5511999999999';
const group = '100@g.us';
const operator = '10@s.whatsapp.net';

test('valores exatos, TXID único e CRC16', () => {
  assert.equal(crc16('123456789'), '29B1');
  const cases = [['60', 6000, '60.00'], ['150', 15000, '150.00'], ['0,01', 1, '0.01']];
  for (const [input, cents, amount] of cases) {
    assert.equal(parseAmount(input), cents);
    const charge = createCharge(cents, key);
    assert.equal(charge.amount, amount);
    assert.ok(charge.payload.includes('54' + String(amount.length).padStart(2, '0') + amount));
    assert.ok(charge.payload.includes('0524' + charge.txid));
    assert.equal(charge.payload.slice(-4), crc16(charge.payload.slice(0, -4)));
    assert.notEqual(charge.txid, createCharge(cents, key).txid);
  }
  for (const invalid of ['0', '-1', '1e3', '0,001', '60 extra', 'Infinity']) assert.equal(parseAmount(invalid), null);
});

test('modo aberto aceita participantes apenas no grupo configurado', async () => {
  const calls = [];
  const socket = { sendMessage: async jid => calls.push(jid) };
  const run = createChargeHandler({ group, allowAllMembers: true, key });
  const event = (remoteJid, participant) => ({
    socket, msg: { key: { remoteJid, participant, id: 'open1' } }, text: '/c 60', type: 'notify'
  });
  assert.equal(await run(event('200@g.us', operator)), false);
  await run(event(group));
  assert.equal(calls.length, 0);
  await run(event(group, operator));
  assert.deepEqual(calls, [group]);
});

test('isolamento de grupo e participante, QR e deduplicação', async () => {
  const sent = [];
  const socket = { sendMessage: async (jid, content) => sent.push([jid, content]) };
  const run = createChargeHandler({ group, allowed: [operator], key });
  const event = (remoteJid, participant, text = '/c 0,01', type = 'notify') => ({
    socket, msg: { key: { remoteJid, participant, id: 'm1' } }, text, type
  });
  assert.equal(await run(event('200@g.us', operator)), false);
  assert.equal(await run(event(group, operator, '/pix 60')), false);
  assert.equal(await run(event(group, '99@s.whatsapp.net')), true);
  assert.equal(await run(event(group, operator, '/c 0,01', 'append')), true);
  assert.equal(sent.length, 0);
  await run(event(group, operator));
  await run(event(group, operator));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], group);
  assert.equal(sent[0][1].image.subarray(1, 4).toString(), 'PNG');
  assert.match(sent[0][1].caption, /R\$ 0,01/);
});
