/**
 * Application-controlled AI tool/action layer.
 *
 * The model NEVER receives credentials, arbitrary endpoints, or permission to
 * call anything directly. The app detects supported intents, validates
 * arguments, enforces that the requester is the authenticated user, executes
 * existing authorized services, and returns only minimal results. No event
 * creation/modification/deletion/invitations. Calendar ops run only when the
 * user explicitly requests them. No fabricated tool calls.
 */

import type { CalendarRange } from './calendar'

export type AssistantToolName =
  | 'get_calendar_events'
  | 'get_calendar_availability'
  | 'get_classroom_courses'
  | 'get_classroom_coursework'
  | 'get_classroom_submissions'

export interface ToolDefinition {
  name: AssistantToolName
  description: string
  /** JSON-schema-ish parameter spec (app-validated; not relying on model tool calling). */
  parameters: {
    type: 'object'
    properties: Record<string, { type: string; description: string }>
    required: string[]
  }
  /** Requires cloud inference + internet + user-requested + authorized account. */
  requiresCloud: boolean
  /** Read-only. */
  readOnly: true
}

export const ASSISTANT_TOOLS: ToolDefinition[] = [
  {
    name: 'get_calendar_events',
    description: 'Read the authenticated user’s Google Calendar events in a requested date range (read-only). Only when the user asks about their schedule.',
    parameters: {
      type: 'object',
      properties: {
        timeMin: { type: 'string', description: 'ISO start instant (inclusive).' },
        timeMax: { type: 'string', description: 'ISO end instant (exclusive).' },
        timeZone: { type: 'string', description: 'IANA time zone.' },
      },
      required: ['timeMin', 'timeMax'],
    },
    requiresCloud: true,
    readOnly: true,
  },
  {
    name: 'get_calendar_availability',
    description: 'Compute free time for the authenticated user within a date range from their Google Calendar (read-only). Only when the user asks about availability.',
    parameters: {
      type: 'object',
      properties: {
        timeMin: { type: 'string', description: 'ISO start instant.' },
        timeMax: { type: 'string', description: 'ISO end instant.' },
        timeZone: { type: 'string', description: 'IANA time zone.' },
      },
      required: ['timeMin', 'timeMax'],
    },
    requiresCloud: true,
    readOnly: true,
  },
  {
    name: 'get_classroom_courses',
    description: 'Read the authenticated user’s active Google Classroom courses (read-only). Only when the user asks about their Classroom courses.',
    parameters: { type: 'object', properties: {}, required: [] },
    requiresCloud: true,
    readOnly: true,
  },
  {
    name: 'get_classroom_coursework',
    description: 'Read the authenticated user’s Google Classroom coursework/assignments and due dates (read-only). Only when the user asks about assignments or coursework.',
    parameters: { type: 'object', properties: {}, required: [] },
    requiresCloud: true,
    readOnly: true,
  },
  {
    name: 'get_classroom_submissions',
    description: 'Read the authenticated user’s own Google Classroom submission state for their coursework (read-only). Only when the user asks what they submitted or what is missing.',
    parameters: { type: 'object', properties: {}, required: [] },
    requiresCloud: true,
    readOnly: true,
  },
]

export function getTool(name: string): ToolDefinition | undefined {
  return ASSISTANT_TOOLS.find((t) => t.name === name)
}

const MAX_RANGE_MS = 62 * 86400000

/** Validate app-generated tool args before executing. Rejects junk. */
export function validateCalendarToolArgs(args: unknown): { ok: true; value: { timeMin: string; timeMax: string; timeZone?: string } } | { ok: false; error: string } {
  if (typeof args !== 'object' || args === null) return { ok: false, error: 'Calendar request arguments are invalid.' }
  const { timeMin, timeMax, timeZone } = args as Record<string, unknown>
  if (typeof timeMin !== 'string' || typeof timeMax !== 'string') return { ok: false, error: 'timeMin and timeMax are required ISO strings.' }
  const min = Date.parse(timeMin); const max = Date.parse(timeMax)
  if (Number.isNaN(min) || Number.isNaN(max)) return { ok: false, error: 'timeMin/timeMax must be valid ISO timestamps.' }
  if (max <= min) return { ok: false, error: 'timeMax must be after timeMin.' }
  if (max - min > MAX_RANGE_MS) return { ok: false, error: 'Calendar range is too large; use a narrower range.' }
  if (timeZone !== undefined && typeof timeZone !== 'string') return { ok: false, error: 'timeZone must be a string.' }
  return { ok: true, value: { timeMin, timeMax, timeZone: typeof timeZone === 'string' ? timeZone : undefined } }
}

/** Convert a CalendarRange into validated tool args. */
export function calendarRangeToToolArgs(range: CalendarRange): { timeMin: string; timeMax: string; timeZone: string } {
  return { timeMin: range.timeMin, timeMax: range.timeMax, timeZone: range.timeZone }
}

/** Honest reason a tool can't run. */
export type ToolBlockReason = 'not-connected' | 'auth-expired' | 'insufficient-scope' | 'offline' | 'not-authorized' | 'cloud-required' | 'not-requested' | 'unknown'
