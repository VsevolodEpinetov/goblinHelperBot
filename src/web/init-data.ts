import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Проверка подписи Telegram Mini App.
 *
 * Телеграм подписывает строку initData ключом, выведенным из токена бота.
 * Подпись доказывает только то, что данные пришли от телеграма и не менялись —
 * она НЕ доказывает свежесть, поэтому отдельно проверяется auth_date, а
 * одноразовость обеспечивает вызывающий код (гасит hash в Redis).
 *
 * Ничего отсюда нельзя логировать: initData — действующий пропуск.
 */

export interface TelegramUser {
  id: number;
  username?: string;
  firstName?: string;
  lastName?: string;
  languageCode?: string;
  isPremium?: boolean;
}

export type InitDataCheck =
  | { ok: true; user: TelegramUser; hash: string; authDate: Date }
  | { ok: false; reason: 'empty' | 'malformed' | 'bad_signature' | 'stale' | 'no_user' };

/** Ключ подписи: HMAC-SHA256 от токена бота с фиксированной «солью» телеграма. */
export function deriveSecret(botToken: string): Buffer {
  return createHmac('sha256', 'WebAppData').update(botToken).digest();
}

/**
 * Строка для проверки: все поля кроме hash, отсортированы по имени и склеены
 * через перевод строки. Порядок задан телеграмом и не может быть другим.
 */
function dataCheckString(params: URLSearchParams): string {
  const pairs: string[] = [];
  for (const [key, value] of params) {
    if (key === 'hash') continue;
    pairs.push(`${key}=${value}`);
  }
  return pairs.sort().join('\n');
}

function parseUser(raw: string | null): TelegramUser | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const source = parsed as Record<string, unknown>;
    if (typeof source.id !== 'number') return null;
    return {
      id: source.id,
      username: typeof source.username === 'string' ? source.username : undefined,
      firstName: typeof source.first_name === 'string' ? source.first_name : undefined,
      lastName: typeof source.last_name === 'string' ? source.last_name : undefined,
      languageCode: typeof source.language_code === 'string' ? source.language_code : undefined,
      isPremium: source.is_premium === true,
    };
  } catch {
    return null;
  }
}

export interface CheckOptions {
  initData: string;
  secret: Buffer;
  /** Насколько старой может быть подпись. По умолчанию десять минут. */
  maxAgeMs?: number;
  now?: Date;
}

export function checkInitData(options: CheckOptions): InitDataCheck {
  const { initData, secret, maxAgeMs = 10 * 60 * 1000, now = new Date() } = options;

  if (!initData) return { ok: false, reason: 'empty' };

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  const hash = params.get('hash');
  const authDateRaw = params.get('auth_date');
  if (!hash || !authDateRaw) return { ok: false, reason: 'malformed' };

  const expected = createHmac('sha256', secret).update(dataCheckString(params)).digest('hex');
  const given = Buffer.from(hash, 'hex');
  const mine = Buffer.from(expected, 'hex');
  // Длины сравниваем до timingSafeEqual: он бросает исключение на разных размерах.
  if (given.length !== mine.length || !timingSafeEqual(given, mine)) {
    return { ok: false, reason: 'bad_signature' };
  }

  const authSeconds = Number(authDateRaw);
  if (!Number.isFinite(authSeconds)) return { ok: false, reason: 'malformed' };
  const authDate = new Date(authSeconds * 1000);
  const age = now.getTime() - authDate.getTime();
  // Отрицательный возраст — часы клиента впереди наших; допускаем минуту расхождения.
  if (age > maxAgeMs || age < -60_000) return { ok: false, reason: 'stale' };

  // Из inline-режима и из канала телеграм присылает receiver/chat без user.
  // Подставлять id из тела запроса нельзя — такой вход просто закрываем.
  const user = parseUser(params.get('user'));
  if (!user) return { ok: false, reason: 'no_user' };

  return { ok: true, user, hash, authDate };
}
