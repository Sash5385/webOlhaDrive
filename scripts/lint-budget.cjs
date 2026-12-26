// Межа помилок ESLint у src і functions ПО КОЖНОМУ ФАЙЛУ (scripts/lint-baseline.json).
// CI падає, якщо в будь-якому файлі помилок стало більше, ніж у базовій лінії, або з'явився новий файл з помилками —
// так нову помилку не «сховає» виправлена стара в іншому місці.
// Після виправлень: node scripts/lint-budget.cjs --update — зменшує базову лінію (збільшувати вручну не можна).
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const BASE = path.join(__dirname, 'lint-baseline.json')
const update = process.argv.includes('--update')

let out
try { out = execFileSync('npx', ['eslint', 'src', 'functions/*.js', '-f', 'json'], { encoding: 'utf8', maxBuffer: 64 << 20 }) }
catch (e) { out = e.stdout } // eslint повертає код 1, коли є помилки — це очікувано
const now = {}
for (const f of JSON.parse(out)) {
  const n = f.messages.filter(m => m.severity === 2).length
  if (n) now[path.relative(process.cwd(), f.filePath)] = n
}
const base = fs.existsSync(BASE) ? JSON.parse(fs.readFileSync(BASE, 'utf8')) : {}
const total = o => Object.values(o).reduce((a, b) => a + b, 0)

const worse = Object.entries(now).filter(([f, n]) => n > (base[f] || 0))
console.log(`ESLint src+functions: ${total(now)} помилок (базова лінія ${total(base)})`)
if (worse.length) {
  for (const [f, n] of worse) console.error(`✗ ${f}: ${n} (було ${base[f] || 0}) — нові помилки: npx eslint ${f}`)
  process.exit(1)
}
const better = Object.keys(base).filter(f => (now[f] || 0) < base[f])
if (better.length) {
  if (update) {
    fs.writeFileSync(BASE, JSON.stringify(Object.fromEntries(Object.entries(now).sort()), null, 2) + '\n')
    console.log('Базову лінію зменшено:', better.join(', '))
  } else console.log(`Помилок поменшало (${better.join(', ')}) — оновіть: node scripts/lint-budget.cjs --update`)
}
