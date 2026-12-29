/** One function in each of twelve languages, and every line a bug hunt may show in place of the original. */
export const MUTATION_SAMPLES: ReadonlyArray<readonly [path: string, text: string, changed: readonly string[]]> = [
  ["a.ts", `/** Tries at most 5 times. */
export function retry(work: () => boolean, waits: number[]): boolean {
  let tries = 0;
  for (let at = 0; at < waits.length; at++) {
    if (work() && waits[at] !== undefined) return true;
    if (!waits[at + 1]) break;
    tries += 1;
  }
  return tries < 5 ? retry(work, waits.slice(tries - 1)) : false;
}
`, [
    "3 wrong-constant: let tries = 1;",
    "4 flipped-comparison: for (let at = 0; at > waits.length; at++) {",
    "4 off-by-one: for (let at = 0; at <= waits.length; at++) {",
    "4 off-by-one: for (let at = 1; at < waits.length; at++) {",
    "5 negated-condition: if (work() && waits[at] === undefined) return true;",
    "5 wrong-constant: if (work() && waits[at] !== undefined) return false;",
    "6 off-by-one: if (!waits[at - 1]) break;",
    "9 flipped-comparison: return tries > 5 ? retry(work, waits.slice(tries - 1)) : false;",
    "9 off-by-one: return tries < 5 ? retry(work, waits.slice(tries + 1)) : false;",
    "9 wrong-constant: return tries < 50 ? retry(work, waits.slice(tries - 1)) : false;",
  ]],
  ["a.py", `def find(names, wanted, limit=10):
    """Looks through 10 names at most."""
    if wanted is None:
        return None
    if not names:
        return []
    for at in range(len(names)):
        if names[at] == wanted and at <= limit:
            return names[at] if wanted in names else None
    return names[len(names) - 1]
`, [
    "3 negated-condition: if wanted is not None:",
    "5 negated-condition: if names:",
    "7 off-by-one: for at in range(1, len(names)):",
    "8 flipped-comparison: if names[at] == wanted and at >= limit:",
    "8 negated-condition: if names[at] != wanted and at <= limit:",
    "9 negated-condition: return names[at] if wanted not in names else None",
    "10 off-by-one: return names[len(names) + 1]",
  ]],
  ["a.go", `package a

// Trim cuts a list to its limit.
func Trim(list []string, limit int) ([]string, error) {
	if limit <= 0 {
		return nil, errLimit
	}
	if len(list) > limit {
		return list[:limit], nil
	}
	return list, nil
}
`, [
    "5 flipped-comparison: if limit >= 0 {",
    "5 off-by-one: if limit < 0 {",
    "8 flipped-comparison: if len(list) < limit {",
  ]],
  ["a.rs", `/// Reads the next byte, if there is one.
fn next(buffer: &[u8], at: usize) -> Option<u8> {
    if at >= buffer.len() {
        return None;
    }
    if buffer.is_empty() {
        return None;
    }
    Some(buffer[buffer.len() - 1])
}
`, [
    "3 flipped-comparison: if at <= buffer.len() {",
    "3 off-by-one: if at > buffer.len() {",
    "6 negated-condition: if !buffer.is_empty() {",
    "9 off-by-one: Some(buffer[buffer.len() + 1])",
  ]],
  ["a.rb", `def allowed?(age, limit)
  return false if age.nil?
  if age >= limit
    return true
  end
  false
end
`, [
    "2 wrong-constant: return true if age.nil?",
    "3 flipped-comparison: if age <= limit",
    "3 off-by-one: if age > limit",
    "4 wrong-constant: return false",
  ]],
  ["a.sh", `check() {
  if [ -z "$1" ]; then
    return 1
  fi
  if [ "$2" -lt 3 ]; then
    echo low
  fi
}
`, [
    `2 negated-condition: if [ -n "$1" ]; then`,
    `5 flipped-comparison: if [ "$2" -gt 3 ]; then`,
  ]],
  ["a.c", `static int count(const char *text, int size) {
    int found = 0;
    for (int at = 0; at < size; at++) {
        if (text[at] == ' ') found++;
    }
    return found;
}
`, [
    "2 wrong-constant: int found = 1;",
    "3 flipped-comparison: for (int at = 0; at > size; at++) {",
    "3 off-by-one: for (int at = 0; at <= size; at++) {",
    "3 off-by-one: for (int at = 1; at < size; at++) {",
    `4 negated-condition: if (text[at] != ' ') found++;`,
  ]],
  ["a.java", `class A {
    boolean isOpen(int hour, int limit) {
        if (hour < 0 || hour > limit) {
            return false;
        }
        return hour != 12;
    }
}
`, [
    "3 flipped-comparison: if (hour > 0 || hour > limit) {",
    "3 flipped-comparison: if (hour < 0 || hour < limit) {",
    "3 off-by-one: if (hour < 0 || hour >= limit) {",
    "4 wrong-constant: return true;",
    "6 negated-condition: return hour == 12;",
  ]],
  ["a.php", `<?php
function total(array $rows, $limit) {
    $sum = 0;
    foreach ($rows as $row) {
        if ($sum >= $limit) { break; }
        $sum += $row;
    }
    return $sum;
}
`, [
    "3 wrong-constant: $sum = 1;",
    "5 flipped-comparison: if ($sum <= $limit) { break; }",
  ]],
  ["a.kt", `fun pick(items: List<Int>, limit: Int): Int {
    if (items.isEmpty()) return 0
    if (items.size > limit) return limit
    return items[items.size - 1]
}
`, [
    "2 negated-condition: if (!items.isEmpty()) return 0",
    "3 flipped-comparison: if (items.size < limit) return limit",
    "4 off-by-one: return items[items.size + 1]",
  ]],
  ["a.swift", `func pick(items: [Int], limit: Int) -> Int {
    if items.isEmpty { return 0 }
    if items.count > limit { return limit }
    return items[items.count - 1]
}
`, [
    "3 flipped-comparison: if items.count < limit { return limit }",
    "4 off-by-one: return items[items.count + 1]",
  ]],
  ["a.cs", `class A {
    bool Fits(string text, int max) {
        if (text == null) return false;
        return text.Length <= max;
    }
}
`, [
    "3 negated-condition: if (text != null) return false;",
    "4 flipped-comparison: return text.Length >= max;",
    "4 off-by-one: return text.Length < max;",
  ]],
  // An empty list has nothing in it, whatever the check before says.
  ["b.ts", `export function typeOf(key: string, names: string[], rows: string[]): string {
  if (names.length > 0 && names.includes(key)) return "name";
  if (rows.length > 0) {
    for (const row of rows) key += row;
  }
  return rows.length > 0 ? key : "none";
}
`, [
    "2 flipped-comparison: if (names.length < 0 && names.includes(key)) return \"name\";",
    "3 flipped-comparison: if (rows.length < 0) {",
    "6 flipped-comparison: return rows.length < 0 ? key : \"none\";",
    "6 off-by-one: return rows.length >= 0 ? key : \"none\";",
  ]],
];
