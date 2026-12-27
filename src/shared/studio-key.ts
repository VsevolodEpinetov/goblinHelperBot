/**
 * Ключ имени студии для сведения написаний между голосованиями, ядром и тредом
 * предложений. В итогах прошлых лет одна студия встречается как `Comet Lord`,
 * `Comet Lord Miniatures`, `RNEStudio Tribes` и `RN Estudio Tribes`, а однажды
 * `Мiniatureland` с кириллической «М». Ключ это всё сводит; для показа людям он
 * не годится, только для сравнения.
 */

// Кириллица, неотличимая на глаз от латиницы: так набирают с русской раскладки.
const LOOKALIKES: Readonly<Record<string, string>> = {
  а: 'a',
  в: 'b',
  е: 'e',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  і: 'i',
};

/** Сокращения и двойные написания, которые люди и источники ставят вместо полного имени. */
const SPELLINGS: ReadonlyArray<readonly string[]> = [
  ['Dragon Trappers Lodge', 'The Dragon Trappers Lodge', 'Dragon Trapper Lodge', 'DTL', 'The DTL'],
  ['Vermilion Miniatures', 'Vermillion Miniatures'],
  ['Archvillain Games', 'AVG'],
  ['Avatars of War', 'AOW'],
  ['Crippled God Foundry', 'CGF'],
  ['One Page Rules', 'OPR'],
  ['Mini Monster Mayhem', 'MMM'],
  ['White Werewolf Tavern', 'WWT'],
];

const TAIL = /(miniatures|miniature|minis|mini|studios|studio|patreon|games|game)$/;

function plainKey(name: string): string {
  let key = name
    .toLowerCase()
    .replace(/[а-яёі]/g, (letter) => LOOKALIKES[letter] ?? letter)
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9а-яё]/g, '');
  // Хвост снимаем, пока что-то остаётся: `Bad Roll Games` → `badroll`, но `Games` → `games`.
  for (let pass = 0; pass < 3; pass += 1) {
    const shorter = key.replace(TAIL, '');
    if (!shorter || shorter === key) break;
    key = shorter;
  }
  return key;
}

const groupOf = new Map(
  SPELLINGS.flatMap((group) => group.map((name) => [plainKey(name), group] as const)),
);

export function studioKey(name: string): string {
  const key = plainKey(name);
  const [main] = groupOf.get(key) ?? [];
  return main ? plainKey(main) : key;
}

/** Другие написания студии: по ним её ищут в админке и мини-апке. */
export function otherSpellings(name: string): string[] {
  return (groupOf.get(plainKey(name)) ?? []).filter((spelling) => spelling !== name);
}
