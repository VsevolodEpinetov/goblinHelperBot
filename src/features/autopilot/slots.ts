import { autopilotConfig, type Surface } from './config';

/**
 * Недельная сетка слотов.
 *
 * Часы и дни выведены из корпуса (`docs/group-voice.md` §2, §9), а не придуманы:
 * группа живёт по будням с плато 11:00–14:00, суббота — самый мёртвый день,
 * ночь 02:00–05:00 пустая. Канал реже и собраннее группы.
 */

export interface Slot {
  surface: Surface;
  /** 0 = воскресенье, как у Date#getUTCDay. */
  weekday: number;
  /** Час в локальном времени чата. */
  hour: number;
  name: string;
  brief: string;
}

export const SLOTS: Slot[] = [
  {
    surface: 'group',
    weekday: 1,
    hour: 11,
    name: 'улов недели',
    brief: `Что выкуплено и что приехало за неделю. Опирайся на события логова из входных
данных: закрытые рейды, новые кикстартеры, свежие релизы. Если событий нет — не выдумывай,
а сделай короткий пост-затравку про то, что сейчас в работе, и спроси, чего ждут.`,
  },
  {
    surface: 'group',
    weekday: 3,
    hour: 12,
    name: 'вопрос дня',
    brief: `Среда — самый активный день недели. Задай гоблинам вопрос, на который им
захочется ответить: про принтеры, смолы, покрас, неудачные печати, любимые студии.
Вопрос должен быть конкретным и с личным мнением, а не опросом ради опроса.`,
  },
  {
    surface: 'group',
    weekday: 4,
    hour: 20,
    name: 'разбор или гайд',
    brief: `Полезное: поддержки, смолы, настройки экспозиции, мойка, покрас для новичков,
организация библиотеки STL. Короткий практический совет от первого лица, а не статья.
Заканчивай приглашением поспорить — в этой группе любят поправить.`,
  },
  {
    surface: 'group',
    weekday: 5,
    hour: 13,
    name: 'лёгкое перед выходными',
    brief: `Мем, лор-зарисовка или байка из жизни логова. Пятница, никакой пользы не надо.
Смех в этой группе ценится наравне с полезностью: 😁 и 🤣 вместе почти догоняют 👍.`,
  },
  {
    surface: 'group',
    weekday: 0,
    hour: 19,
    name: 'итог недели',
    brief: `Короткий итог: что было, что дальше. Без пафоса и без списков на десять пунктов.
Три-четыре строки в духе «на неделе было вот это, дальше вот то».`,
  },
  {
    surface: 'channel',
    weekday: 2,
    hour: 12,
    name: 'канал: разбор или улов',
    brief: `Пост в публичный канал. Читают посторонние. Покажи ценность логова через
конкретику: что выкуплено, сколько это стоило бы поштучно, что внутри. Без прямой продажи.`,
  },
  {
    surface: 'channel',
    weekday: 6,
    hour: 12,
    name: 'канал: польза навынос',
    brief: `Вечнозелёный полезный пост для публичного канала: гайд или разбор, который
не устареет и который захочется переслать. Пересылаемость — главный канал роста.`,
  },
];

/** Ближайшее вхождение слота начиная с `from`. */
export function nextOccurrence(slot: Slot, from: Date): Date {
  const cfg = autopilotConfig();
  // Работаем в «часах чата», потом возвращаемся в UTC.
  const shifted = new Date(from.getTime() + cfg.chatTzOffsetHours * 3600_000);
  const result = new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
      slot.hour,
      0,
      0,
      0,
    ),
  );
  let dayDelta = (slot.weekday - result.getUTCDay() + 7) % 7;
  if (dayDelta === 0 && result <= shifted) dayDelta = 7;
  result.setUTCDate(result.getUTCDate() + dayDelta);
  return new Date(result.getTime() - cfg.chatTzOffsetHours * 3600_000);
}

/** Слоты, которые надо запланировать в ближайшие `days` суток. */
export function upcomingSlots(from: Date, days = 7): { slot: Slot; at: Date }[] {
  const limit = new Date(from.getTime() + days * 24 * 3600_000);
  return SLOTS.map((slot) => ({ slot, at: nextOccurrence(slot, from) }))
    .filter((s) => s.at <= limit)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}
