#!/usr/bin/env node
// CLI задач, созданный панелью «Мои проекты»; читает и пишет docs/plan/tasks.json напрямую.
import { readFileSync, writeFileSync, mkdirSync, existsSync, openSync, closeSync, unlinkSync, statSync, renameSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = resolve(process.cwd())
const file = join(root, 'docs', 'plan', 'tasks.json')
const progress = join(root, 'docs', 'plan', 'progress.md')

function fail(message) {
  console.error(message)
  process.exit(1)
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function acquireLock() {
  const lock = file + '.lock'
  const started = Date.now()
  for (;;) {
    try {
      const fd = openSync(lock, 'wx')
      closeSync(fd)
      return lock
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try {
        const info = statSync(lock)
        if (Date.now() - info.mtimeMs > 10000) {
          unlinkSync(lock)
          continue
        }
      } catch {
        /* блокировка только что освобождена */
      }
      if (Date.now() - started > 4000) fail('Файл задач изменяется другим процессом, повторите позже')
      sleep(80)
    }
  }
}

function releaseLock(lock) {
  try {
    unlinkSync(lock)
  } catch {
    /* уже освобождено */
  }
}

function load() {
  if (!existsSync(file)) fail('docs/plan/tasks.json не найден — сначала создайте план задач в панели')
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    fail('docs/plan/tasks.json — невалидный JSON')
  }
}

function save(plan) {
  plan.updatedAt = new Date().toISOString()
  mkdirSync(dirname(file), { recursive: true })
  const temp = file + '.tmp'
  writeFileSync(temp, JSON.stringify(plan, null, 2) + '\n', 'utf8')
  renameSync(temp, file)
}

function log(line) {
  mkdirSync(dirname(progress), { recursive: true })
  const header = existsSync(progress) ? '' : '# Прогресс разработки\n'
  const entry = header + '\n- ' + new Date().toISOString() + ' ' + line + '\n'
  writeFileSync(progress, existsSync(progress) ? readFileSync(progress, 'utf8') + entry : entry, 'utf8')
}

function find(plan, id) {
  const task = plan.tasks.find((item) => item.id === id)
  if (!task) fail('Задача не найдена: ' + id)
  return task
}

function percent(plan) {
  const done = plan.tasks.filter((task) => task.status === 'done').length
  return plan.tasks.length === 0 ? 0 : Math.round((done / plan.tasks.length) * 100)
}

function ready(plan) {
  const done = new Set(plan.tasks.filter((task) => task.status === 'done').map((task) => task.id))
  return plan.tasks.filter((task) => task.status === 'todo' && task.deps.every((dep) => done.has(dep)))
}

const [command, ...args] = process.argv.slice(2)
const json = args.includes('--json')
const noteIndex = args.indexOf('--note')
const note = noteIndex === -1 ? '' : args.slice(noteIndex + 1).filter((part) => !part.startsWith('--')).join(' ')
const positional = args.filter((part, index) => !part.startsWith('--') && (noteIndex === -1 || index < noteIndex))
const mutating = ['start', 'done', 'block', 'add'].includes(command)
const lock = mutating ? acquireLock() : null
const plan = ['init'].includes(command) ? null : load()

switch (command) {
  case 'list':
    if (!plan) fail('Файл задач не найден')
    if (json) console.log(JSON.stringify(plan.tasks, null, 2))
    else for (const task of plan.tasks) console.log(task.id + ' [' + task.status + '] ' + task.title)
    break
  case 'next': {
    if (!plan) fail('Файл задач не найден')
    const next = ready(plan)[0]
    if (!next) fail('Нет задач, которые можно начать (возможно, все выполнены или заблокированы зависимостями)')
    if (json) console.log(JSON.stringify({ id: next.id, title: next.title, description: next.description, acceptance: next.acceptance, deps: next.deps }, null, 2))
    else console.log(next.id + ' ' + next.title)
    break
  }
  case 'start':
  case 'doing': {
    if (!plan) fail('Файл задач не найден')
    const task = find(plan, positional[0])
    task.status = 'doing'
    task.updatedAt = new Date().toISOString()
    save(plan)
    log('Начало: ' + task.id + ' ' + task.title + (note ? ': ' + note : ''))
    console.log('Задача начата: ' + task.id)
    break
  }
  case 'done': {
    if (!plan) fail('Файл задач не найден')
    const task = find(plan, positional[0])
    const pending = task.deps.filter((dep) => plan.tasks.find((item) => item.id === dep)?.status !== 'done')
    if (pending.length > 0) fail('Не завершены предшествующие задачи: ' + pending.join(', '))
    task.status = 'done'
    task.updatedAt = new Date().toISOString()
    if (note) task.notes.push({ at: new Date().toISOString(), text: note })
    save(plan)
    log('Завершено: ' + task.id + ' ' + task.title + (note ? ': ' + note : ''))
    console.log('Задача завершена: ' + task.id + ', общий прогресс ' + percent(plan) + '%')
    break
  }
  case 'block': {
    if (!plan) fail('Файл задач не найден')
    const task = find(plan, positional[0])
    task.status = 'blocked'
    task.updatedAt = new Date().toISOString()
    if (note) task.notes.push({ at: new Date().toISOString(), text: note })
    save(plan)
    log('Блокировка: ' + task.id + ' ' + task.title + (note ? ': ' + note : ''))
    console.log('Задача отмечена как заблокированная: ' + task.id)
    break
  }
  case 'add': {
    if (!plan) fail('Файл задач не найден')
    const depIndex = args.indexOf('--deps')
    const deps = depIndex === -1
      ? []
      : (args[depIndex + 1] ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '')
    const priorityIndex = args.indexOf('--priority')
    const priority = priorityIndex === -1 ? 'P1' : (args[priorityIndex + 1] ?? 'P1')
    if (!['P0', 'P1', 'P2'].includes(priority)) fail('Приоритет может быть только P0/P1/P2')
    const skip = new Set()
    for (const flag of ['--note', '--deps', '--priority']) {
      const index = args.indexOf(flag)
      if (index === -1) continue
      skip.add(index)
      let cursor = index + 1
      while (cursor < args.length && !args[cursor].startsWith('--')) {
        skip.add(cursor)
        cursor += 1
      }
    }
    const title = args.filter((part, index) => !part.startsWith('--') && !skip.has(index)).join(' ').trim()
    if (!title) fail('Использование: plan.mjs add "Название задачи" [--deps T1,T2] [--priority P1]')
    for (const dep of deps) {
      if (!plan.tasks.some((task) => task.id === dep)) fail('Зависимая задача не существует: ' + dep)
    }
    const used = new Set(plan.tasks.map((task) => task.id))
    let number = 1
    while (used.has('T' + number)) number += 1
    const id = 'T' + number
    plan.tasks.push({ id, title, description: '', status: 'todo', deps, priority, owner: '', acceptance: [], notes: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    save(plan)
    console.log('Добавлена ' + id + ' ' + title + (deps.length > 0 ? ' (зависит от ' + deps.join(',') + ')' : ''))
    break
  }
  case 'progress': {
    if (!plan) fail('Файл задач не найден')
    const counts = { todo: 0, doing: 0, blocked: 0, done: 0 }
    for (const task of plan.tasks) counts[task.status] += 1
    console.log('Прогресс ' + percent(plan) + '% · готово ' + counts.done + '/' + plan.tasks.length + ' · в работе ' + counts.doing + ' · заблокировано ' + counts.blocked + ' · к выполнению ' + counts.todo)
    break
  }
  case 'show': {
    if (!plan) fail('Файл задач не найден')
    const task = find(plan, positional[0])
    console.log(JSON.stringify(task, null, 2))
    break
  }
  default:
    console.log('Использование: node scripts/plan.mjs <list|next|start|done|block|add|progress|show> [аргументы] [--json] [--note описание]')
}

if (lock) releaseLock(lock)
