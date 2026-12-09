import type { Knex } from 'knex';

/**
 * Migration 032 — роли, которые код выдаёт, а enum `userRole` из старого дампа не знает.
 *
 * Без них выдача падает с `invalid input value for enum "userRole"`: так на проде
 * ломалась кнопка «Дружба» (friend). Список — всё из KNOWN_ROLES, чего нет в дампе.
 * Как и 025, идёт вне транзакции: новое значение enum нельзя добавить в общей.
 */
export const config = { transaction: false };

const MISSING_ROLES = ['newbie', 'regular', 'plus', 'friend', 'alumni', 'selfBanned'];

export async function up(knex: Knex): Promise<void> {
  for (const role of MISSING_ROLES) {
    await knex.raw(`ALTER TYPE "userRole" ADD VALUE IF NOT EXISTS '${role}'`);
  }
}

export async function down(): Promise<void> {
  // Удалить значение из enum Postgres не умеет без пересоздания типа; лишние значения безвредны.
}
