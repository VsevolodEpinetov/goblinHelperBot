#!/usr/bin/env node
/**
 * Разовый интерактивный логин MTProto-аккаунта. Печатает StringSession,
 * который надо положить в .env.
 *
 *   node scripts/mtproto-login.mjs persona   → PERSONA_SESSION
 *   node scripts/mtproto-login.mjs scout     → SCOUT_SESSION
 *
 * api_id и api_hash берутся из TELEGRAM_API_ID / TELEGRAM_API_HASH.
 * Получить их: my.telegram.org → API development tools.
 *
 * Сессия — это полный доступ к аккаунту. Не коммить, не пересылать.
 */

import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const { TelegramClient } = await import('telegram');
const { StringSession } = await import('telegram/sessions/index.js');

const role = process.argv[2];
if (role !== 'persona' && role !== 'scout') {
  console.error('usage: node scripts/mtproto-login.mjs <persona|scout>');
  process.exit(1);
}

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH;
if (!apiId || !apiHash) {
  console.error(
    'TELEGRAM_API_ID и TELEGRAM_API_HASH обязательны (my.telegram.org → API development tools)',
  );
  process.exit(1);
}

const rl = createInterface({ input: stdin, output: stdout });
const ask = (q) => rl.question(q);

const client = new TelegramClient(new StringSession(''), apiId, apiHash, { connectionRetries: 5 });

console.log(
  role === 'scout'
    ? '\nЛогин РАЗВЕДЧИКА. Это должен быть ОТДЕЛЬНЫЙ номер, не личный.\n'
    : '\nЛогин ПЕРСОНЫ. Это аккаунт «Гоблин Шеф» (@glavgoblin) — тот, чьим голосом будет говорить бот.\n',
);

await client.start({
  phoneNumber: () => ask('Номер телефона (в формате +7...): '),
  password: () => ask('Пароль двухфакторки (если есть, иначе Enter): '),
  phoneCode: () => ask('Код из Telegram: '),
  onError: (err) => console.error(err),
});

const session = client.session.save();
const varName = role === 'scout' ? 'SCOUT_SESSION' : 'PERSONA_SESSION';

console.log(`\n✅ Готово. Добавь в .env строку:\n\n${varName}=${session}\n`);
console.log('Эта строка — полный доступ к аккаунту. В git её не клади.\n');

await rl.close();
await client.disconnect();
process.exit(0);
