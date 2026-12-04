const crypto = require('crypto');
const env = require('../config/env');

const PREFIX = 'enc:';

function getKey() {
  return crypto.createHash('sha256').update(String(env.jwt.secret)).digest();
}

/**
 * Encrypts a staff password using AES-256-GCM so authorized admins can retrieve it later.
 */
function encryptStaffPassword(plainText) {
  if (!plainText) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts a stored staff password back to plain text for authorized Admin/Super Admin views.
 */
function decryptStaffPassword(stored) {
  if (!stored) return null;
  if (!String(stored).startsWith(PREFIX)) {
    return String(stored);
  }
  try {
    const parts = String(stored).slice(PREFIX.length).split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getKey(),
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

module.exports = {
  encryptStaffPassword,
  decryptStaffPassword,
};
