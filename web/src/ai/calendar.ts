/**
 * Google Calendar tool helpers.
 *
 * Application-controlled orchestration: the model never sees credentials or
 * arbitrary endpoints. Calendar data is retrieved only for explicit
 * user-requested operations, for the authenticated user, via the existing
 * Google Integrations worker (read-only scopes). No event create/update/delete.
 *
 * Pure module (no network). Retrieval executor lives in
 * `src/firebase/calendarTool.ts`.
 */

import { Temporal } from '@js-temporal/polyfill'

export interface CalendarEventStartEnd {
  date?: string
  dateTime?: string
  timeZone?: string
}

export interface CalendarEvent {
  id?: string
  summary?: string
  description?: string
  location?: string
  start?: CalendarEventStartEnd
  end?: CalendarEventStartEnd
  /** Worker adds these. */
  calendarName?: string
  calendarId?: string
}

export type CalendarIntent = 'get_calendar_events' | 'get_calendar_availability' | null

export interface CalendarRange {
  timeMin: string // ISO instant
  timeMax: string // ISO instant
  timeZone: string
  label: string
}

/** Existing Overseer Google Calendar integration uses read-only scopes. */
export const CALENDAR_REQUIRED_SCOPES = ['calendar.events.readonly', 'calendar.calendarlist.readonly'] as const

/** Cap how much calendar context is provided to the model. */
export const CALENDAR_MAX_EVENTS = 40
export const CALENDAR_MAX_RANGE_DAYS = 62

const CALENDAR_HINTS = [
  'calendar', 'schedule', 'scheduled', 'meeting', 'meetings', 'appointment', 'appointments',
  'agenda', 'free time', 'free slot', 'free slots', 'availability', 'available', 'busy',
  'what do i have', "what's on", 'whats on', 'my day', 'my week', 'upcoming', 'next class',
  'next meeting', 'next appointment', 'class schedule', 'office hours', 'study plan around',
  'time slot', 'time slots', 'am i free', 'when am i', 'do i have',
]

const AVAILABILITY_HINTS = ['free', 'available', 'availability', 'am i free', 'free time', 'free slot', 'open slot', 'spare time', 'gap', 'time for']

/**
 * Application-controlled intent detection (NOT model-initiated). Calendar
 * operations run only when the user clearly asks. Conservative: defaults to no
 * calendar operation.
 */
export function detectCalendarIntent(text: string): CalendarIntent {
  const t = ` ${text.toLowerCase()} `
  const calendarHit = CALENDAR_HINTS.some((h) => t.includes(h))
  if (!calendarHit) return null
  const availabilityHit = AVAILABILITY_HINTS.some((h) => t.includes(h))
  return availabilityHit ? 'get_calendar_availability' : 'get_calendar_events'
}

/** Connect instructions point to Overseer's existing Google Integration settings. */
export const CALENDAR_CONNECT_INSTRUCTIONS = 'Connect Google Calendar in Overseer under Settings → Google Calendar (you’ll authorize read-only access). No extra Google API key is needed.'

function resolveTimeZone(timeZone?: string): string {
  if (timeZone) {
    try { Temporal.Now.zonedDateTimeISO(timeZone); return timeZone } catch { /* fall through */ }
  }
  try { return Temporal.Now.timeZoneId() } catch { return 'UTC' }
}

function startOfDay(date: Temporal.PlainDate, timeZone: string): string {
  return date.toZonedDateTime({ timeZone, plainTime: Temporal.PlainTime.from('00:00') }).toInstant().toString()
}
function endOfDay(date: Temporal.PlainDate, timeZone: string): string {
  return date.toZonedDateTime({ timeZone, plainTime: Temporal.PlainTime.from('23:59:59.999') }).toInstant().toString()
}

const WEEKDAYS: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 }

/**
 * Parse a natural-language date range for a calendar query. Supports today,
 * tomorrow, yesterday, this week, next week, next N days, weekdays, "next
 * meeting" (→ today..+14d), explicit YYYY-MM-DD, "next month". Timezone-correct
 * day boundaries in `timeZone`. Unknown → today.
 */
export function parseCalendarRange(text: string, now: Date = new Date(), timeZone?: string): CalendarRange {
  const tz = resolveTimeZone(timeZone)
  const t = text.toLowerCase()
  const base = Temporal.Instant.from(now.toISOString()).toZonedDateTimeISO(tz).toPlainDate()

  let start = base
  let end = base
  let label = 'today'

  const isoMatch = t.match(/\b(\d{4}-\d{2}-\d{2})\b/)
  if (isoMatch) {
    start = Temporal.PlainDate.from(isoMatch[1]); end = start; label = isoMatch[1]
  } else if (/\btomorrow\b/.test(t)) {
    start = base.add({ days: 1 }); end = start; label = 'tomorrow'
  } else if (/\byesterday\b/.test(t)) {
    start = base.subtract({ days: 1 }); end = start; label = 'yesterday'
  } else if (/\bnext\s+week\b/.test(t)) {
    const weekday = base.dayOfWeek // 1=Mon..7=Sun
    const daysToNextMonday = 8 - weekday
    start = base.add({ days: daysToNextMonday })
    end = start.add({ days: 6 }); label = 'next week'
  } else if (/\bthis\s+week\b/.test(t) || /\bthis\s+friday\b/.test(t) || /\bthis\s+weekend\b/.test(t)) {
    // start of week (Monday) .. end of week (Sunday)
    start = base.subtract({ days: base.dayOfWeek - 1 })
    end = start.add({ days: 6 }); label = 'this week'
    if (/\bthis\s+weekend\b/.test(t)) { start = base.add({ days: (6 - base.dayOfWeek + 7) % 7 }); end = start.add({ days: 1 }); label = 'this weekend' }
    if (/\bthis\s+friday\b/.test(t)) { end = start.add({ days: 4 }); label = 'this week' }
  } else if (/\bnext\s+month\b/.test(t)) {
    start = base.with({ day: 1 }).add({ months: 1 }); end = start.with({ day: 1 }).add({ months: 1 }).subtract({ days: 1 }); label = 'next month'
  } else if (/\bnext\s+meeting\b|\bnext\s+appointment\b|\bnext\s+class\b|\bupcoming\b/.test(t)) {
    start = base; end = base.add({ days: 14 }); label = 'next 14 days'
  } else {
    const daysMatch = t.match(/\bnext\s+(\d{1,2})\s+days?\b/) ?? t.match(/\b(\d{1,2})\s+days?\b/)
    if (daysMatch) { end = base.add({ days: Math.min(365, Math.max(1, parseInt(daysMatch[1], 10))) }); label = `next ${daysMatch[1]} days` }
    else {
      // specific weekday this week/next occurrence
      for (const [name, wd] of Object.entries(WEEKDAYS)) {
        if (new RegExp(`\\b${name}\\b`).test(t)) {
          const targetTemporalWd = ((wd + 6) % 7) + 1 // JS Sun=0 → Temporal 1..7 Mon..Sun
          let delta = (targetTemporalWd - base.dayOfWeek + 7) % 7
          if (new RegExp(`\\bnext\\s+${name}\\b`).test(t) || delta === 0 && /\bnext\b/.test(t)) delta += 7
          start = base.add({ days: delta }); end = start; label = name; break
        }
      }
    }
  }

  // clamp range
  let diffDays = end.since(start, { largestUnit: 'day' }).days
  if (diffDays < 0) { const tmp = start; start = end; end = tmp; diffDays = -diffDays }
  if (diffDays > CALENDAR_MAX_RANGE_DAYS) end = start.add({ days: CALENDAR_MAX_RANGE_DAYS })

  return { timeMin: startOfDay(start, tz), timeMax: endOfDay(end, tz), timeZone: tz, label }
}

export interface BusyInterval { start: number; end: number }

function eventMs(e: CalendarEventStartEnd | undefined, isStart: boolean, fallbackTz: string): number | null {
  if (!e) return null
  if (e.dateTime) { const n = Date.parse(e.dateTime); return Number.isNaN(n) ? null : n }
  if (e.date) {
    try {
      const d = Temporal.PlainDate.from(e.date)
      const tz = e.timeZone ?? fallbackTz
      return d.toZonedDateTime({ timeZone: tz, plainTime: isStart ? Temporal.PlainTime.from('00:00') : Temporal.PlainTime.from('23:59:59.999') }).toInstant().epochMilliseconds
    } catch { return null }
  }
  return null
}

export interface FreeSlot { start: string; end: string }

/** Compute free gaps within [rangeStart, rangeEnd] around busy events. */
export function computeAvailability(events: CalendarEvent[], rangeStart: number, rangeEnd: number, timeZone = 'UTC'): FreeSlot[] {
  const busy: BusyInterval[] = []
  for (const e of events) {
    const s = eventMs(e.start, true, timeZone)
    const en = eventMs(e.end, false, timeZone)
    if (s === null) continue
    const start = Math.max(rangeStart, s)
    const end = Math.min(rangeEnd, en ?? s + 30 * 60 * 1000)
    if (end > start) busy.push({ start, end })
  }
  busy.sort((a, b) => a.start - b.start)
  const merged: BusyInterval[] = []
  for (const b of busy) {
    const last = merged[merged.length - 1]
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end)
    else merged.push({ ...b })
  }
  const slots: FreeSlot[] = []
  let cursor = rangeStart
  for (const b of merged) {
    if (b.start > cursor) slots.push({ start: new Date(cursor).toISOString(), end: new Date(b.start).toISOString() })
    cursor = Math.max(cursor, b.end)
  }
  if (cursor < rangeEnd) slots.push({ start: new Date(cursor).toISOString(), end: new Date(rangeEnd).toISOString() })
  return slots
}

/** Minimal, readable event summary for the model. No credentials. */
export function formatEvent(e: CalendarEvent, timeZone = 'UTC'): string {
  const start = formatInstant(e.start, true, timeZone)
  const end = formatInstant(e.end, false, timeZone)
  const when = e.start?.date && !e.start.dateTime ? `${start} (all day)` : `${start} – ${end}`
  const parts = [e.summary?.trim() || '(untitled event)', when]
  if (e.location?.trim()) parts.push(`@ ${e.location.trim()}`)
  const tz = e.start?.timeZone ?? e.end?.timeZone
  if (tz) parts.push(`tz ${tz}`)
  if (e.calendarName?.trim()) parts.push(`[${e.calendarName.trim()}]`)
  return parts.join(' | ')
}

function formatInstant(e: CalendarEventStartEnd | undefined, _isStart: boolean, timeZone: string): string {
  if (!e) return 'unknown'
  if (e.date && !e.dateTime) return e.date
  if (e.dateTime) {
    try {
      return Temporal.Instant.from(e.dateTime).toZonedDateTimeISO(e.timeZone ?? timeZone).toPlainDateTime().toString({ smallestUnit: 'minute' })
    } catch { return e.dateTime }
  }
  return e.date ?? 'unknown'
}

/** Compose minimal calendar context for the model. */
export function formatCalendarContextForModel(events: CalendarEvent[], range: CalendarRange): string {
  const shown = events.slice(0, CALENDAR_MAX_EVENTS)
  const lines = shown.map((e) => `- ${formatEvent(e, range.timeZone)}`)
  const note = events.length > shown.length ? `\n(${events.length - shown.length} more events not shown; ask for a narrower range.)` : ''
  return `Google Calendar events for ${range.label} (${range.timeMin} .. ${range.timeMax}, tz ${range.timeZone}). ${shown.length === 0 ? 'No events in this range.' : ''}\n${lines.join('\n')}${note}`
}

/** Compose availability context for the model. */
export function formatAvailabilityContextForModel(slots: FreeSlot[], range: CalendarRange, busyCount: number): string {
  const lines = slots.slice(0, CALENDAR_MAX_EVENTS).map((s) => `- free ${s.start} .. ${s.end}`)
  return `Google Calendar availability for ${range.label} (${range.timeMin} .. ${range.timeMax}, tz ${range.timeZone}). ${busyCount} busy event(s). Free slots:\n${lines.length ? lines.join('\n') : '- no free slots in this range'}`
}
