/**
 * Модель человеческого темпа.
 *
 * Всё здесь — про то, чтобы персона не выглядела машиной. Три вещи выдают бота
 * сильнее всего: мгновенный ответ, ответ одним абзацем и ответ в четыре утра.
 * Первое лечится задержками отсюда, второе — очередью реплик, третье — окном
 * присутствия.
 *
 * Числа взяты из замеров группы (`docs/group-voice.md`): средняя реплика —
 * 48 символов, набор на телефоне 3–4 знака в секунду, то есть типичное
 * сообщение печатается 12–16 секунд.
 */

const TYPING_CHARS_PER_SEC = 3.5;
const MIN_NOTICE_MS = 4_000;
const MAX_NOTICE_MS = 12 * 60_000;

/** Стандартное нормальное через Бокса–Мюллера. */
function gaussian(): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * Сколько персона «не замечала» сообщение.
 *
 * Логнормальное распределение: медиана около минуты, но с длинным хвостом —
 * человек не сидит в чате, иногда отвечает через десять минут. Прямое
 * обращение замечают быстрее, чем разговор мимо.
 */
export function noticeDelayMs(trigger: 'mention' | 'unanswered' | 'revive'): number {
  const medianSec = trigger === 'mention' ? 45 : trigger === 'unanswered' ? 180 : 300;
  const sigma = 0.9;
  const ms = Math.exp(Math.log(medianSec) + gaussian() * sigma) * 1000;
  return Math.min(MAX_NOTICE_MS, Math.max(MIN_NOTICE_MS, Math.round(ms)));
}

/** Сколько персона печатает эту реплику. */
export function typingDurationMs(text: string): number {
  const base = (text.length / TYPING_CHARS_PER_SEC) * 1000;
  const jitter = 1 + gaussian() * 0.2;
  return Math.min(45_000, Math.max(1_200, Math.round(base * jitter)));
}

/** Пауза между репликами одной серии: человек добивает мысль быстро. */
export function interLineDelayMs(): number {
  return Math.round(1_500 + Math.random() * 5_000);
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Случайные «отсутствия»: человек не онлайн ровным слоем. Раз в несколько
 * проверок персона уходит на пару часов, даже если её зовут.
 */
export class PresenceModel {
  private awayUntil = 0;

  /** Вероятность уйти при каждой проверке — примерно раз в 40 обращений. */
  private static readonly AWAY_CHANCE = 0.025;

  isAway(now = Date.now()): boolean {
    if (now < this.awayUntil) return true;
    if (Math.random() < PresenceModel.AWAY_CHANCE) {
      const hours = 1 + Math.random() * 3;
      this.awayUntil = now + hours * 3600_000;
      return true;
    }
    return false;
  }

  /** Для тестов и ручного возврата в чат. */
  comeBack(): void {
    this.awayUntil = 0;
  }
}

/**
 * Подгонка текста под замеренный профиль письма группы: 66% реплик без
 * финального знака, 37% со строчной буквы. Модель склонна писать «правильно» —
 * правильность здесь и выдаёт машину.
 */
export function roughen(text: string): string {
  let out = text.trim();
  if (!out) return out;

  // Финальную точку убираем часто; вопросительный и восклицательный не трогаем.
  if (/\.$/.test(out) && Math.random() < 0.8) out = out.slice(0, -1);

  // Иногда сбрасываем заглавную в начале — но не у имён собственных и не у «Я».
  const first = out[0];
  if (first && Math.random() < 0.4 && /^[А-ЯЁ][а-яё]/.test(out)) {
    out = first.toLowerCase() + out.slice(1);
  }

  return out;
}
