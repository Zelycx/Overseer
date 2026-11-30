/**
 * Calendar tool executor. Application-controlled; uses the EXISTING Google
 * Integrations worker + existing Google Calendar OAuth (read-only scopes).
 * No second OAuth flow, no Google API key to the browser, no token exposure.
 * Retrieves only the requested range for the AUTHENTICATED user. No event
 * create/update/delete. Only called when the user explicitly requests it.
 */

import { googleWorker } from '../google/workerClient'
import { GoogleWorkerError, paginationInfo, workerErrorInfo, mergeCalendarItems } from '../google/workerResponse'
import type { CalendarEvent, CalendarRange } from '../ai/calendar'
import { CALENDAR_CONNECT_INSTRUCTIONS, CALENDAR_MAX_EVENTS, computeAvailability, formatAvailabilityContextForModel, formatCalendarContextForModel } from '../ai/calendar'
import { validateCalendarToolArgs } from '../ai/tools'

export type CalendarConnection = 'connected' | 'not-connected' | 'unknown'

export interface CalendarStatus {
  connection: CalendarConnection
  accountEmail?: string | null
  grantedScopes?: string | null
  message?: string
}

export type CalendarToolOutcome =
  | { ok: true; kind: 'events' | 'availability'; contextText: string; eventCount: number; range: CalendarRange; truncated: boolean }
  | { ok: false; reason: 'not-connected' | 'auth-expired' | 'insufficient-scope' | 'offline' | 'cloud-required' | 'invalid-request' | 'rate-limited' | 'worker-unavailable' | 'unknown'; message: string }

/** Check existing Calendar connection. Reuses googleWorker.status; no new OAuth. */
export async function getCalendarConnectionStatus(): Promise<CalendarStatus> {
  try {
    const s = await googleWorker.status('calendar')
    return { connection: s.connected ? 'connected' : 'not-connected', accountEmail: s.accountEmail ?? null, grantedScopes: s.grantedScopes ?? null }
  } catch (cause) {
    const msg = calendarErrorMessage(cause)
    return { connection: 'unknown', message: msg.message }
  }
}

function calendarErrorMessage(cause: unknown): { reason: CalendarToolOutcome extends never ? never : 'auth-expired' | 'insufficient-scope' | 'not-connected' | 'rate-limited' | 'worker-unavailable' | 'unknown'; message: string } {
  if (cause instanceof GoogleWorkerError) {
    if (cause.code === 'NOT_CONNECTED' || cause.status === 401 && cause.code !== 'APP_CHECK' ) {
      // 401 from worker = Firebase auth OR revoked Google token; surface reconnect.
      if (cause.message.toLowerCase().includes('connect') || cause.code === 'NOT_CONNECTED') return { reason: 'not-connected', message: `${CALENDAR_CONNECT_INSTRUCTIONS}` }
      return { reason: 'auth-expired', message: 'Google Calendar authorization has expired or was revoked. Reconnect Google Calendar in Overseer settings.' }
    }
    if (cause.status === 403) return { reason: 'insufficient-scope', message: 'Google Calendar access is denied or missing a required permission. Reconnect Google Calendar and grant read-only calendar access.' }
    if (cause.status === 429) return { reason: 'rate-limited', message: 'Google Calendar is rate-limiting requests. Try again in a moment.' }
    if (cause.status >= 500 || cause.status === 401) return { reason: 'worker-unavailable', message: 'The Google integration service could not complete the request. Try again.' }
    return { reason: 'unknown', message: cause.message || 'Google Calendar request failed.' }
  }
  if (cause instanceof Error && /network|fetch|offline/i.test(cause.message)) return { reason: 'worker-unavailable', message: 'Could not reach the Google integration service. Check your connection.' }
  return { reason: 'unknown', message: cause instanceof Error ? cause.message : 'Google Calendar request failed.' }
}

async function collectCalendarEvents(range: CalendarRange): Promise<{ events: CalendarEvent[]; truncated: boolean }> {
  // Reuse existing worker pagination; merge by provider ids; cap count.
  let cursor: string | null = null
  let accumulated: Array<{ calendarId: string; event: CalendarEvent }> = []
  let truncated = false
  const maxPages = 5
  for (let page = 0; page < maxPages; page += 1) {
    const result = await googleWorker.calendar(range.timeMin, range.timeMax, cursor)
    const incoming = result.calendars.flatMap((c) => c.events.map((event) => ({ calendarId: c.calendarId, event: { ...event, calendarName: c.calendarName, calendarId: c.calendarId } })))
    accumulated = mergeCalendarItems(accumulated, incoming, true)
    const info = paginationInfo(result)
    const pageError = workerErrorInfo(result)
    if (pageError) break
    if (!info?.hasMore || !info.nextCursor) { cursor = null; break }
    cursor = info.nextCursor
    if (accumulated.length >= CALENDAR_MAX_EVENTS * 4) { truncated = true; break }
  }
  // honor partial page error transparently (don't claim complete)
  truncated = truncated || accumulated.length > CALENDAR_MAX_EVENTS
  const events = accumulated.slice(0, CALENDAR_MAX_EVENTS * 2).map((a) => a.event)
  return { events, truncated }
}

/**
 * get_calendar_events / get_calendar_availability executor.
 * `online` + `connected` enforced; args validated; range from app.
 */
export async function runCalendarTool(
  toolName: 'get_calendar_events' | 'get_calendar_availability',
  args: unknown,
  opts: { online: boolean; range: CalendarRange },
): Promise<CalendarToolOutcome> {
  if (!opts.online) return { ok: false, reason: 'offline', message: 'Google Calendar needs an internet connection. On-device inference can’t retrieve live calendar data while offline.' }

  const validated = validateCalendarToolArgs(args)
  if (!validated.ok) return { ok: false, reason: 'invalid-request', message: validated.error }

  // enforce connection + authorization
  const status = await getCalendarConnectionStatus()
  if (status.connection === 'not-connected') return { ok: false, reason: 'not-connected', message: CALENDAR_CONNECT_INSTRUCTIONS }
  if (status.connection === 'unknown') return { ok: false, reason: 'worker-unavailable', message: status.message ?? 'Could not verify Google Calendar connection.' }

  const range: CalendarRange = { ...opts.range, timeMin: validated.value.timeMin, timeMax: validated.value.timeMax, timeZone: validated.value.timeZone ?? opts.range.timeZone }

  try {
    const { events, truncated } = await collectCalendarEvents(range)
    if (toolName === 'get_calendar_availability') {
      const slots = computeAvailability(events, Date.parse(range.timeMin), Date.parse(range.timeMax), range.timeZone)
      return { ok: true, kind: 'availability', contextText: formatAvailabilityContextForModel(slots, range, events.length), eventCount: events.length, range, truncated }
    }
    return { ok: true, kind: 'events', contextText: formatCalendarContextForModel(events, range), eventCount: events.length, range, truncated }
  } catch (cause) {
    const { reason, message } = calendarErrorMessage(cause)
    return { ok: false, reason, message }
  }
}
