'use strict';

const { randomBytes } = require('node:crypto');
const QRCode = require('qrcode');

function parseAmount(input) {
  const match = /^(\d{1,10})(?:[,.](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

function field(id, value) {
  const length = Buffer.byteLength(value, 'utf8');
  if (length > 99) throw new Error('Campo BR Code muito longo');
  return id + String(length).padStart(2, '0') + value;
}

function crc16(value) {
  let crc = 0xffff;
  for (const byte of Buffer.from(value, 'utf8')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function createCharge(cents, key, txid = randomBytes(12).toString('hex').toUpperCase()) {
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 999999999999) throw new Error('Valor inválido');
  if (!/^\+55\d{11}$/.test(key)) throw new Error('Chave telefônica Pix não configurada');
  if (!/^[A-Za-z0-9]{1,25}$/.test(txid)) throw new Error('TXID inválido');
  const amount = Math.trunc(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
  const base = field('00', '01')
    + field('26', field('00', 'br.gov.bcb.pix') + field('01', key))
    + field('52', '0000') + field('53', '986') + field('54', amount)
    + field('58', 'BR') + field('59', 'EDUARDO NELSON') + field('60', 'FLORIANOPOLIS')
    + field('62', field('05', txid)) + '6304';
  return { txid, amount, payload: base + crc16(base) };
}

function createChargeHandler({ group, allowed = [], key, allowAllMembers = false, normalizeJid = jid => jid }) {
  const operators = new Set(allowed.map(normalizeJid).filter(Boolean));
  // Limita reprocessamento do mesmo evento durante a vida do processo.
  const processed = new Set();
  return async function handle({ socket, msg, text, type }) {
    const command = /^\/c(?:\s+(.*))?$/i.exec(String(text || '').trim());
    const id = msg.key?.id;
    if (!group || msg.key?.remoteJid !== group || !command) return false;
    if (type !== 'notify' || !id || msg.key?.fromMe || processed.has(id)) return true;
    const authors = [msg.key.participant, msg.key.participantAlt].filter(Boolean);
    if (!authors.length || (!allowAllMembers && !authors.some(jid => operators.has(normalizeJid(jid))))) return true;
    const cents = parseAmount(command[1] || '');
    if (cents === null) {
      await socket.sendMessage(group, { text: 'Uso: /c 60 ou /c 0,01. Informe um valor positivo.' }, { quoted: msg });
      return true;
    }
    processed.add(id);
    if (processed.size > 2000) processed.delete(processed.values().next().value);
    try {
      const charge = createCharge(cents, key);
      const qr = await QRCode.toBuffer(charge.payload, { type: 'png', width: 440, margin: 4 });
      await socket.sendMessage(group, {
        image: qr,
        caption: `Cobrança Pix de R$ ${charge.amount.replace('.', ',')}\nRecebedor: Eduardo Nelson\nTXID: ${charge.txid}\n\nPix copia e cola:\n${charge.payload}`
      }, { quoted: msg });
    } catch (error) {
      processed.delete(id);
      throw error;
    }
    return true;
  };
}

module.exports = { parseAmount, crc16, createCharge, createChargeHandler };
