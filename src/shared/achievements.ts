export const ACHIEVEMENT_KEYS = [
  'sbp_payment',
  'years_of_service',
  'raid_leader',
  'raid_regular',
  'chat_voice',
  'ks_hunter',
  'collector',
  'veteran',
] as const;

export type AchievementKey = (typeof ACHIEVEMENT_KEYS)[number];

interface AchievementDefinition {
  displayName: string;
  description: string;
}

export const ACHIEVEMENTS: Record<AchievementKey, AchievementDefinition> = {
  sbp_payment: {
    displayName: 'Знаток людских банков',
    description:
      'Право платить через СБП/перевод с подтверждением скриншотом. Назначается админом вручную.',
  },
  years_of_service: {
    displayName: 'Старожил',
    description: 'Постоянный участник; даёт 50% скидку на подписку.',
  },
  // Дальше — трофеи, которые бот выдаёт сам (features/achievements/auto.ts).
  raid_leader: {
    displayName: 'Рейдовик',
    description: 'Довёл до конца 5 своих рейдов. Выдаётся автоматически.',
  },
  raid_regular: {
    displayName: 'Завсегдатай',
    description: 'Сходил в 10 рейдов. Выдаётся автоматически.',
  },
  chat_voice: {
    displayName: 'Голос логова',
    description: '1 000 засчитанных сообщений в группе. Выдаётся автоматически.',
  },
  ks_hunter: {
    displayName: 'Охотник за кикстартерами',
    description: 'Взял 10 кикстартеров. Выдаётся автоматически.',
  },
  collector: {
    displayName: 'Коллекционер',
    description: '36 месяцев в архиве. Выдаётся автоматически.',
  },
  veteran: {
    displayName: 'Ветеран',
    description: '36 месяцев подряд без перерыва. Выдаётся автоматически.',
  },
};

export function isKnownAchievement(key: string): key is AchievementKey {
  return (ACHIEVEMENT_KEYS as readonly string[]).includes(key);
}

export function canPayViaSbp(userAchievements: readonly string[]): boolean {
  return userAchievements.includes('sbp_payment');
}

export function hasYearsOfService(userAchievements: readonly string[]): boolean {
  return userAchievements.includes('years_of_service');
}
