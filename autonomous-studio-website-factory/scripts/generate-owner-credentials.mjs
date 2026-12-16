import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const rl = readline.createInterface({ input, output });
try {
  const password = await rl.question('New owner password (minimum 16 characters): ');
  if (password.length < 16) throw new Error('Use at least 16 characters.');
  const salt = crypto.randomBytes(32);
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const sessionSecret = crypto.randomBytes(48).toString('base64url');
  console.log('\nSet these in Vercel Environment Variables (Preview + Production):\n');
  console.log('OWNER_PASSWORD_SALT=' + salt.toString('hex'));
  console.log('OWNER_PASSWORD_HASH=' + hash);
  console.log('SESSION_SECRET=' + sessionSecret);
  console.log('\nSave the password in a password manager. Do not paste these values into source files or Git.');
} finally {
  rl.close();
}
