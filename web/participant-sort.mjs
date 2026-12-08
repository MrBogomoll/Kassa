export const participantSortFields = {
  name: { label: "Фамилия", directions: ["А–Я", "Я–А"] },
  payment: { label: "Оплата", directions: ["Сдавшие первыми", "Не сдавшие первыми"] },
  rate: { label: "Ставка взноса", directions: ["От большей ставки", "От меньшей ставки"] },
  membership: { label: "Состав", directions: ["Сначала в составе", "Сначала вне состава"] }
};

export const defaultParticipantSort = [{ field: "name", reverse: false }];
const participantNames = new Intl.Collator("ru", { sensitivity: "base" });

export function readParticipantSort(value) {
  try {
    const rules = JSON.parse(value);
    if (Array.isArray(rules) && rules.length &&
        rules.every(rule => rule && Object.hasOwn(participantSortFields, rule.field) && typeof rule.reverse === "boolean") &&
        new Set(rules.map(rule => rule.field)).size === rules.length) return rules;
  } catch { /* An unavailable or outdated preference does not affect the list. */ }
  return defaultParticipantSort;
}

export function prioritizeParticipantSort(rules, field) {
  const reverse = rules.find(rule => rule.field === field)?.reverse ?? false;
  return [{ field, reverse }, ...rules.filter(rule => rule.field !== field)];
}

export function reversePrimaryParticipantSort([first, ...others]) {
  return [{ ...first, reverse: !first.reverse }, ...others];
}

export function contributionRank(expected, covered) {
  if (!expected) return null;
  if (covered >= expected) return 0;
  return covered > 0 ? 1 : 2;
}

export function sortParticipants(items, rules, sortValues) {
  return items.map(item => ({ item, values: sortValues(item) })).sort((a, b) => {
    for (const { field, reverse } of rules) {
      const left = a.values[field], right = b.values[field];
      if (left === right) continue;
      if (left == null) return 1;
      if (right == null) return -1;
      const order = field === "name" ? participantNames.compare(left, right) : field === "rate" ? right - left : left - right;
      if (order) return reverse ? -order : order;
    }
    return 0;
  }).map(({ item }) => item);
}
