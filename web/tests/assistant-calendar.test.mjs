import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let vite
let calendar
let tools
let orchestrate
let googleWorker
let GoogleWorkerError

before(async () => {
  vite = await createServer({
    configFile: false, envDir: false, root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom',
  })
  calendar = await vite.ssrLoadModule('/src/ai/calendar.ts')
  tools = await vite.ssrLoadModule('/src/ai/tools.ts')
  orchestrate = await vite.ssrLoadModule('/src/ai/orchestrate.ts')
  googleWorker = (await vite.ssrLoadModule('/src/google/workerClient.ts')).googleWorker
  GoogleWorkerError = (await vite.ssrLoadModule('/src/google/workerResponse.ts')).GoogleWorkerError
})
after(async () => { await vite?.close() })

function mockWorker({ connected = true, calendarImpl, statusImpl }) {
  const origStatus = googleWorker.status
  const origCalendar = googleWorker.calendar
  googleWorker.status = statusImpl ?? (async () => ({ connected }))
  googleWorker.calendar = calendarImpl ?? (async () => ({ calendars: [{ calendarId: 'c', calendarName: 'Cal', events: [] }], pagination: { hasMore: false, nextCursor: null } }))
  return () => { googleWorker.status = origStatus; googleWorker.calendar = origCalendar }
}

/* ----------------------- intent + app-controlled tools ----------------------- */

test('calendar operations only trigger on explicit user request', () => {
  assert.equal(calendar.detectCalendarIntent('What is photosynthesis?'), null)
  assert.equal(calendar.detectCalendarIntent('Summarize my notes'), null)
  assert.equal(calendar.detectCalendarIntent('Check my calendar'), 'get_calendar_events')
  assert.equal(calendar.detectCalendarIntent('What do I have tomorrow?'), 'get_calendar_events')
  assert.equal(calendar.detectCalendarIntent('Show me my schedule this week'), 'get_calendar_events')
  assert.equal(calendar.detectCalendarIntent('When is my next meeting?'), 'get_calendar_events')
  assert.equal(calendar.detectCalendarIntent('Do I have any free time on Friday?'), 'get_calendar_availability')
  assert.equal(calendar.detectCalendarIntent('Am I free at 3pm?'), 'get_calendar_availability')
  assert.equal(calendar.detectCalendarIntent('Help me create a study plan around my upcoming classes'), 'get_calendar_events')
})

test('app-controlled tool registry exposes read-only Calendar tools; no create/update/delete', () => {
  const names = tools.ASSISTANT_TOOLS.map((t) => t.name)
  assert.ok(names.includes('get_calendar_events'))
  assert.ok(names.includes('get_calendar_availability'))
  for (const t of tools.ASSISTANT_TOOLS) {
    assert.equal(t.readOnly, true)
    assert.equal(t.requiresCloud, true)
    assert.doesNotMatch(t.name, /create|update|delete|insert|modify|invite/)
  }
  assert.equal(tools.getTool('get_calendar_events').name, 'get_calendar_events')
  assert.equal(tools.getTool('definitely-not-a-tool'), undefined)
})

test('tool arguments are validated before execution', () => {
  assert.equal(tools.validateCalendarToolArgs(null).ok, false)
  assert.equal(tools.validateCalendarToolArgs({}).ok, false)
  assert.equal(tools.validateCalendarToolArgs({ timeMin: 'x', timeMax: 'y' }).ok, false)
  assert.equal(tools.validateCalendarToolArgs({ timeMin: '2026-01-02T00:00:00Z', timeMax: '2026-01-01T00:00:00Z' }).ok, false)
  assert.equal(tools.validateCalendarToolArgs({ timeMin: '2026-01-01T00:00:00Z', timeMax: '2026-12-31T00:00:00Z' }).ok, false) // range too large
  const ok = tools.validateCalendarToolArgs({ timeMin: '2026-01-01T00:00:00Z', timeMax: '2026-01-02T00:00:00Z', timeZone: 'UTC' })
  assert.equal(ok.ok, true)
})

/* ----------------------- connected / disconnected / auth ----------------------- */

test('connected account successfully retrieves authorized events (minimum fields, no tokens)', async () => {
  const restore = mockWorker({
    connected: true,
    calendarImpl: async () => ({
      calendars: [{ calendarId: 'c', calendarName: 'My Cal', events: [{ id: 'e1', summary: 'CS lecture', location: 'Room 1', start: { dateTime: '2026-12-01T09:00:00Z', timeZone: 'UTC' }, end: { dateTime: '2026-12-01T10:00:00Z', timeZone: 'UTC' } }] }],
      pagination: { hasMore: false, nextCursor: null },
    }),
  })
  try {
    const calTool = await vite.ssrLoadModule('/src/firebase/calendarTool.ts')
    const range = calendar.parseCalendarRange('today', new Date('2026-11-30T12:00:00Z'), 'UTC')
    const out = await calTool.runCalendarTool('get_calendar_events', { timeMin: range.timeMin, timeMax: range.timeMax, timeZone: 'UTC' }, { online: true, range })
    assert.equal(out.ok, true)
    assert.equal(out.kind, 'events')
    assert.equal(out.eventCount, 1)
    assert.match(out.contextText, /CS lecture/)
    assert.doesNotMatch(JSON.stringify(out), /refresh.?token|access.?token|Bearer|client.?secret/i)
  } finally { restore() }
})

test('disconnected account produces a helpful connection message, not a generic refusal', async () => {
  const restore = mockWorker({ connected: false })
  try {
    const calTool = await vite.ssrLoadModule('/src/firebase/calendarTool.ts')
    const range = calendar.parseCalendarRange('today', new Date(), 'UTC')
    const out = await calTool.runCalendarTool('get_calendar_events', { timeMin: range.timeMin, timeMax: range.timeMax }, { online: true, range })
    assert.equal(out.ok, false)
    assert.equal(out.reason, 'not-connected')
    assert.match(out.message, /Connect Google Calendar|Settings/i)
    assert.doesNotMatch(out.message, /cannot access personal calendar|not able to access/i)
  } finally { restore() }
})

test('expired or invalid authorization is handled', async () => {
  const restore = mockWorker({ connected: true, calendarImpl: async () => { throw new GoogleWorkerError(401, 'UNAUTHENTICATED', 'Google authorization expired', {}) } })
  try {
    const calTool = await vite.ssrLoadModule('/src/firebase/calendarTool.ts')
    const range = calendar.parseCalendarRange('today', new Date(), 'UTC')
    const out = await calTool.runCalendarTool('get_calendar_events', { timeMin: range.timeMin, timeMax: range.timeMax }, { online: true, range })
    assert.equal(out.ok, false)
    assert.ok(['auth-expired', 'not-connected', 'worker-unavailable'].includes(out.reason), out.reason)
    assert.match(out.message, /reconnect|expired|revoked|authorization/i)
  } finally { restore() }
})

test('missing permissions (403) is explained', async () => {
  const restore = mockWorker({ connected: true, calendarImpl: async () => { throw new GoogleWorkerError(403, 'FORBIDDEN', 'missing scope', {}) } })
  try {
    const calTool = await vite.ssrLoadModule('/src/firebase/calendarTool.ts')
    const range = calendar.parseCalendarRange('today', new Date(), 'UTC')
    const out = await calTool.runCalendarTool('get_calendar_events', { timeMin: range.timeMin, timeMax: range.timeMax }, { online: true, range })
    assert.equal(out.ok, false)
    assert.equal(out.reason, 'insufficient-scope')
    assert.match(out.message, /permission|scope|denied/i)
  } finally { restore() }
})

test('offline calendar request is honest', async () => {
  const calTool = await vite.ssrLoadModule('/src/firebase/calendarTool.ts')
  const range = calendar.parseCalendarRange('today', new Date(), 'UTC')
  const out = await calTool.runCalendarTool('get_calendar_events', { timeMin: range.timeMin, timeMax: range.timeMax }, { online: false, range })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'offline')
  assert.match(out.message, /internet|offline/i)
})

/* ----------------------- date range + time zones + pagination ----------------------- */

test('correct date range is requested', async () => {
  const seen = []
  const restore = mockWorker({ connected: true, calendarImpl: async (timeMin, timeMax) => { seen.push({ timeMin, timeMax }); return { calendars: [{ calendarId: 'c', calendarName: 'Cal', events: [] }], pagination: { hasMore: false, nextCursor: null } } } })
  try {
    const calTool = await vite.ssrLoadModule('/src/firebase/calendarTool.ts')
    const range = calendar.parseCalendarRange('tomorrow', new Date('2026-11-30T12:00:00Z'), 'UTC')
    await calTool.runCalendarTool('get_calendar_events', { timeMin: range.timeMin, timeMax: range.timeMax, timeZone: 'UTC' }, { online: true, range })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].timeMin, range.timeMin)
    assert.equal(seen[0].timeMax, range.timeMax)
    // tomorrow 2026-12-01 full day in UTC
    assert.ok(seen[0].timeMin.startsWith('2026-12-01T00:00:00'))
    assert.ok(seen[0].timeMax.startsWith('2026-12-01T23:59:59'))
  } finally { restore() }
})

test('natural-language ranges parse; time zones handled; range clamped', () => {
  const now = new Date('2026-11-30T12:00:00Z') // Monday
  const today = calendar.parseCalendarRange('today', now, 'UTC')
  assert.ok(today.timeMin.startsWith('2026-11-30T00:00:00'))
  const tomorrow = calendar.parseCalendarRange('what do I have tomorrow', now, 'UTC')
  assert.ok(tomorrow.timeMin.startsWith('2026-12-01T00:00:00'))
  const week = calendar.parseCalendarRange('this week', now, 'UTC')
  assert.ok(week.timeMin.startsWith('2026-11-30T00:00:00'))
  assert.ok(week.timeMax.startsWith('2026-12-06T23:59:59'))
  const friday = calendar.parseCalendarRange('do I have any free time on friday', now, 'UTC')
  assert.ok(friday.timeMin.startsWith('2026-12-04T00:00:00'), friday.timeMin)
  const nextDays = calendar.parseCalendarRange('next 5 days', now, 'UTC')
  assert.ok(nextDays.timeMax.startsWith('2026-12-05T23:59:59'), nextDays.timeMax)
  // explicit ISO
  const iso = calendar.parseCalendarRange('what is on 2026-12-25', now, 'UTC')
  assert.ok(iso.timeMin.startsWith('2026-12-25T00:00:00'))
  // timezone honored (America/New_York vs UTC boundaries differ)
  const ny = calendar.parseCalendarRange('today', now, 'America/New_York')
  assert.equal(ny.timeZone, 'America/New_York')
  // invalid tz falls back, never throws
  const bad = calendar.parseCalendarRange('today', now, 'Not/AZone')
  assert.ok(typeof bad.timeMin === 'string')
  // range clamped
  const huge = calendar.parseCalendarRange('next 900 days', now, 'UTC')
  const span = Date.parse(huge.timeMax) - Date.parse(huge.timeMin)
  assert.ok(span <= (calendar.CALENDAR_MAX_RANGE_DAYS + 1) * 86400000 + 2000)
})

test('pagination is handled (merged across pages)', async () => {
  let calls = 0
  const restore = mockWorker({
    connected: true,
    calendarImpl: async (_min, _max, cursor) => {
      calls += 1
      if (!cursor) return { calendars: [{ calendarId: 'c', calendarName: 'Cal', events: [{ id: 'e1', summary: 'A', start: { dateTime: '2026-12-01T09:00:00Z' }, end: { dateTime: '2026-12-01T10:00:00Z' } }] }], pagination: { hasMore: true, nextCursor: 'CUR' } }
      return { calendars: [{ calendarId: 'c', calendarName: 'Cal', events: [{ id: 'e2', summary: 'B', start: { dateTime: '2026-12-02T09:00:00Z' }, end: { dateTime: '2026-12-02T10:00:00Z' } }] }], pagination: { hasMore: false, nextCursor: null } }
    },
  })
  try {
    const calTool = await vite.ssrLoadModule('/src/firebase/calendarTool.ts')
    const range = calendar.parseCalendarRange('this week', new Date('2026-11-30T12:00:00Z'), 'UTC')
    const out = await calTool.runCalendarTool('get_calendar_events', { timeMin: range.timeMin, timeMax: range.timeMax }, { online: true, range })
    assert.equal(out.ok, true)
    assert.ok(calls >= 2, `calls=${calls}`)
    assert.equal(out.eventCount, 2)
    assert.match(out.contextText, /A/); assert.match(out.contextText, /B/)
  } finally { restore() }
})

/* ----------------------- availability ----------------------- */

test('availability computes free time and never invents meetings', () => {
  const rangeStart = Date.parse('2026-12-04T09:00:00Z'); const rangeEnd = Date.parse('2026-12-04T17:00:00Z')
  const events = [
    { start: { dateTime: '2026-12-04T10:00:00Z' }, end: { dateTime: '2026-12-04T11:00:00Z' }, summary: 'Mtg' },
    { start: { dateTime: '2026-12-04T12:00:00Z' }, end: { dateTime: '2026-12-04T13:00:00Z' }, summary: 'Class' },
  ]
  const slots = calendar.computeAvailability(events, rangeStart, rangeEnd, 'UTC')
  assert.ok(slots.length >= 2)
  assert.ok(slots.some((s) => s.start === '2026-12-04T09:00:00.000Z'))
  assert.ok(slots.some((s) => s.end === '2026-12-04T17:00:00.000Z'))
  // no events → whole range free
  const allFree = calendar.computeAvailability([], rangeStart, rangeEnd, 'UTC')
  assert.equal(allFree.length, 1)
})

/* ----------------------- no unauthorized user access ----------------------- */

test('calendar retrieval uses the authenticated user via existing worker; no uid arg, no token to model', async () => {
  const workerClient = await readFile(new URL('../src/google/workerClient.ts', import.meta.url), 'utf8')
  const calTool = await readFile(new URL('../src/firebase/calendarTool.ts', import.meta.url), 'utf8')
  // Firebase ID token sent server-side; UID derived by worker; not passed by app; no Google token to browser/model.
  assert.match(workerClient, /user\.getIdToken\(\)/)
  assert.match(workerClient, /authorization.*Bearer/i)
  assert.doesNotMatch(workerClient, /refresh_token|access_token/i)
  assert.doesNotMatch(calTool, /refresh_token|access_token|client_secret/i)
  // runCalendarTool does not accept a uid / cannot read another user.
  assert.doesNotMatch(calTool, /uid|firebase_uid/i)
})

/* ----------------------- orchestration: no fabricated tool calls; requires cloud ----------------------- */

test('orchestration: calendar requires cloud + online; on-device does not claim Calendar', async () => {
  const now = new Date('2026-11-30T12:00:00Z')
  // offline
  const offline = await orchestrate.prepareTurn('Check my calendar tomorrow', { online: false, now, studyChunks: [], getCalendarEvents: async () => { throw new Error('should not run') } })
  assert.equal(offline.calendar.intent, 'get_calendar_events')
  assert.ok(offline.shortCircuitMessage)
  assert.match(offline.shortCircuitMessage, /cloud inference|internet|on-device|offline/i)
  assert.doesNotMatch(offline.augmentedUserMessage, /retrieved read-only Google Calendar data/)
  // disconnected
  const disconnected = await orchestrate.prepareTurn('what do I have today?', { online: true, now, studyChunks: [], calendarConnected: false })
  assert.ok(disconnected.shortCircuitMessage)
  assert.match(disconnected.shortCircuitMessage, /Connect Google Calendar|Settings/i)
})

test('orchestration: no calendar tool runs when not requested', async () => {
  let called = false
  const p = await orchestrate.prepareTurn('Explain normalization', { online: true, studyChunks: [], getCalendarEvents: async () => { called = true; throw new Error('x') } })
  assert.equal(p.calendar, null)
  assert.equal(called, false)
  assert.equal(p.shortCircuitMessage, null)
})

test('orchestration: no fabricated tool calls; auth failure is honest', async () => {
  const p = await orchestrate.prepareTurn('Check my calendar', {
    online: true, studyChunks: [],
    getCalendarEvents: async () => ({ ok: false, reason: 'auth-expired', message: 'Google Calendar authorization has expired or was revoked. Reconnect Google Calendar in Overseer settings.' }),
  })
  assert.ok(p.shortCircuitMessage)
  assert.match(p.shortCircuitMessage, /reconnect|expired|revoked/i)
  assert.doesNotMatch(p.augmentedUserMessage, /retrieved read-only Google Calendar data/)
})
