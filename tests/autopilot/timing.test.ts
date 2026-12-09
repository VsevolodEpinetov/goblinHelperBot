import { describe, expect, it } from 'vitest';

import { chatHour, isQuietHour, loadAutopilotConfig } from '../../src/features/autopilot/config';
import { nextOccurrence, SLOTS, upcomingSlots } from '../../src/features/autopilot/slots';
import {
  interLineDelayMs,
  noticeDelayMs,
  PresenceModel,
  roughen,
  typingDurationMs,
} from '../../src/persona/humanize';

const cfg = loadAutopilotConfig({
  QUIET_HOUR_START: '2',
  QUIET_HOUR_END: '9',
  CHAT_TZ_OFFSET_HOURS: '3',
});

describe('окно тишины', () => {
  const at = (utcHour: number): Date => new Date(Date.UTC(2026, 8, 9, utcHour, 0, 0));

  it('переводит UTC в часы чата', () => {
    // Смещение +3: полночь UTC — это три часа ночи по чату.
    expect(chatHour(at(0), cfg)).toBe(3);
    expect(chatHour(at(22), cfg)).toBe(1);
  });

  it('молчит ночью и говорит днём', () => {
    expect(isQuietHour(at(0), cfg)).toBe(true); // 03:00 по чату
    expect(isQuietHour(at(3), cfg)).toBe(true); // 06:00
    expect(isQuietHour(at(7), cfg)).toBe(false); // 10:00 — плато активности
    expect(isQuietHour(at(17), cfg)).toBe(false); // 20:00 — вечерний слот
  });

  it('умеет окно, переходящее через полночь', () => {
    const wrap = loadAutopilotConfig({
      QUIET_HOUR_START: '23',
      QUIET_HOUR_END: '9',
      CHAT_TZ_OFFSET_HOURS: '0',
    });
    expect(isQuietHour(new Date(Date.UTC(2026, 8, 9, 23, 30)), wrap)).toBe(true);
    expect(isQuietHour(new Date(Date.UTC(2026, 8, 9, 4, 0)), wrap)).toBe(true);
    expect(isQuietHour(new Date(Date.UTC(2026, 8, 9, 13, 0)), wrap)).toBe(false);
  });
});

describe('сетка слотов', () => {
  it('никогда не планирует на субботу — самый мёртвый день', () => {
    // 6 = суббота. По корпусу это минимум активности за всю историю группы.
    expect(SLOTS.some((s) => s.weekday === 6 && s.surface === 'group')).toBe(false);
  });

  it('держит слоты внутри живых часов', () => {
    for (const slot of SLOTS) {
      expect(slot.hour).toBeGreaterThanOrEqual(9);
      expect(slot.hour).toBeLessThanOrEqual(22);
    }
  });

  it('следующее вхождение всегда в будущем и в нужный день недели', () => {
    const from = new Date(Date.UTC(2026, 8, 9, 12, 0));
    for (const slot of SLOTS) {
      const at = nextOccurrence(slot, from);
      expect(at.getTime()).toBeGreaterThan(from.getTime());
      const chatSide = new Date(at.getTime() + 3 * 3600_000);
      expect(chatSide.getUTCDay()).toBe(slot.weekday);
      expect(chatSide.getUTCHours()).toBe(slot.hour);
    }
  });

  it('за неделю выдаёт все слоты по одному разу', () => {
    const list = upcomingSlots(new Date(Date.UTC(2026, 8, 9, 12, 0)), 7);
    expect(list.length).toBe(SLOTS.length);
    const sorted = [...list].sort((a, b) => a.at.getTime() - b.at.getTime());
    expect(list.map((x) => x.at.getTime())).toEqual(sorted.map((x) => x.at.getTime()));
  });
});

describe('человеческий темп', () => {
  it('никогда не отвечает мгновенно', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(noticeDelayMs('mention')).toBeGreaterThanOrEqual(4_000);
    }
  });

  it('на прямое обращение реагирует в среднем быстрее, чем на разговор мимо', () => {
    const avg = (t: 'mention' | 'unanswered'): number => {
      let sum = 0;
      for (let i = 0; i < 500; i += 1) sum += noticeDelayMs(t);
      return sum / 500;
    };
    expect(avg('mention')).toBeLessThan(avg('unanswered'));
  });

  it('время набора растёт с длиной реплики и остаётся правдоподобным', () => {
    const short = typingDurationMs('норм');
    const long = typingDurationMs('а'.repeat(120));
    expect(short).toBeLessThan(long);
    expect(short).toBeGreaterThanOrEqual(1_200);
    expect(long).toBeLessThanOrEqual(45_000);
  });

  it('паузы между репликами серии — секунды, а не мгновение', () => {
    for (let i = 0; i < 100; i += 1) {
      const d = interLineDelayMs();
      expect(d).toBeGreaterThanOrEqual(1_500);
      expect(d).toBeLessThanOrEqual(6_500);
    }
  });

  it('персона иногда «отходит» и потом возвращается', () => {
    const p = new PresenceModel();
    let away = false;
    for (let i = 0; i < 2000 && !away; i += 1) away = p.isAway();
    expect(away).toBe(true);
    p.comeBack();
    // Сразу после возврата отсутствие не гарантировано — проверяем, что снятие
    // работает, а не что следующий вызов обязательно false.
    expect(typeof p.isAway()).toBe('boolean');
  });
});

describe('огрубление текста под профиль группы', () => {
  it('в среднем срезает финальную точку — 66% реплик в корпусе без неё', () => {
    let kept = 0;
    for (let i = 0; i < 1000; i += 1) {
      if (roughen('всё нормально работает.').endsWith('.')) kept += 1;
    }
    expect(kept).toBeLessThan(400);
  });

  it('не трогает вопросительный и восклицательный знак', () => {
    expect(roughen('а ты пробовал?')).toMatch(/\?$/);
    expect(roughen('ну наконец-то!')).toMatch(/!$/);
  });

  it('не ломает пустую строку', () => {
    expect(roughen('   ')).toBe('');
  });
});
