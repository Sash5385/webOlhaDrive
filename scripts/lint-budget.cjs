// Межа помилок ESLint у src: CI падає, якщо помилок стало БІЛЬШЕ за BUDGET.
// Нові помилки не проходять, а старі (переважно підготовка до React Compiler) чистимо поступово.
// Коли помилок стало менше — зменшіть BUDGET до нового числа (скрипт підкаже).
const { execFileSync } = require('child_process')
const BUDGET = 89

let out
try { out = execFileSync('npx', ['eslint', 'src', '-f', 'json'], { encoding: 'utf8', maxBuffer: 64 << 20 }) }
catch (e) { out = e.stdout } // eslint повертає код 1, коли є помилки — це очікувано
const files = JSON.parse(out)
const errs = files.flatMap(f => f.messages.filter(m => m.severity === 2).map(m => ({ ...m, file: f.filePath })))
console.log(`ESLint src: ${errs.length} помилок (межа ${BUDGET})`)
if (errs.length > BUDGET) {
  // підказка: файли з помилками, щоб легше знайти нову
  const byFile = {}
  for (const e of errs) byFile[e.file.split('/src/')[1]] = (byFile[e.file.split('/src/')[1]] || 0) + 1
  console.log(byFile)
  console.error(`✗ Помилок більше за межу на ${errs.length - BUDGET} — виправте нові (npx eslint src).`)
  process.exit(1)
}
if (errs.length < BUDGET) console.log(`Можна зменшити BUDGET у scripts/lint-budget.cjs до ${errs.length}.`)
