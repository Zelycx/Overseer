/**
 * Google Classroom (read-only) helpers. Pure. Application-controlled.
 *
 * Reuses the EXISTING authorized Google Classroom integration (googleWorker +
 * existing OAuth + Google Integrations worker). No second OAuth. No credentials
 * to the model. No assignment create/edit/submit/grade/delete.
 *
 * Submission status is reported ONLY when actual API data is available; it is
 * never invented. Currently the existing worker returns course + coursework;
 * full studentSubmissions require `classroom.coursework.me.readonly` + a worker
 * route — when absent, submission status is `unknown` and said so.
 */

export type ClassroomIntent =
  | 'get_classroom_courses'
  | 'get_classroom_coursework'
  | 'get_classroom_submissions'
  | null

export const CLASSROOM_REQUIRED_SCOPES = ['classroom.courses.readonly', 'classroom.coursework.me.readonly'] as const
export const CLASSROOM_CURRENT_SCOPES = ['classroom.courses.readonly', 'classroom.announcements.readonly', 'classroom.courseworkmaterials.readonly', 'classroom.coursework.me.readonly'] as const

export const CLASSROOM_CONNECT_INSTRUCTIONS = 'Connect Google Classroom in Overseer under Settings → Google Classroom (you’ll authorize read-only access). No extra Google API key is needed.'
export const CLASSROOM_SCOPE_REAUTH = 'Google Classroom is missing a required permission. Reconnect Google Classroom in Overseer Settings and grant read-only coursework access (classroom.coursework.me.readonly).'

export const CLASSROOM_MAX_COURSES = 25
export const CLASSROOM_MAX_COURSEWORK = 60

export interface ClassroomCourse { id?: string; name?: string; section?: string; room?: string; courseState?: string }
export interface ClassroomCourseWork {
  id?: string
  title?: string
  description?: string
  state?: string
  dueDate?: { year?: number; month?: number; day?: number }
  dueTime?: { hours?: number; minutes?: number }
  courseId?: string
  alternateLink?: string
  // submission fields are only used when actually present; never invented
  submission?: ClassroomSubmission | null
}
export type SubmissionState = 'TURNED_IN' | 'RETURNED' | 'RECLAIMED_BY_STUDENT' | 'NOT_SUBMITTED' | 'MISSING' | 'unknown'
export interface ClassroomSubmission { state?: string; late?: boolean; id?: string }

const CLASSROOM_HINTS = [
  'classroom', 'google classroom', 'my todos', 'my to-dos', 'to-do', 'to-do list', 'todo', 'todos',
  'assignment', 'assignments', 'coursework', 'course work', 'due soon', 'overdue', 'missing work',
  'turned in', 'not submitted', 'have i submitted', 'submission status', 'what assignments', 'upcoming coursework',
]

/** App-controlled intent detection; conservative. */
export function detectClassroomIntent(text: string): ClassroomIntent {
  const t = ` ${text.toLowerCase()} `
  const classroom = /\bclassroom\b/.test(t) || CLASSROOM_HINTS.some((h) => t.includes(h))
  if (!classroom) return null
  // assignments/submission phrasing → coursework/submissions; plain "check my classroom" → courses+coursework
  const submission = /\b(submitted|turned in|returned|missing|not submitted|submission|already submitted|have i)\b/.test(t)
  if (submission) return 'get_classroom_submissions'
  const coursework = /\b(assignment|assignments|todo|todos|to-do|to-dos|due|overdue|coursework|course work|homework|upcoming)\b/.test(t)
  if (coursework) return 'get_classroom_coursework'
  // "check my classroom to-dos" style → coursework
  if (/\btodos?\b|\bto-?dos?\b/.test(t)) return 'get_classroom_coursework'
  return 'get_classroom_courses'
}

/* ----------------------------- due dates ----------------------------- */

export function dueDateMillis(w: ClassroomCourseWork, timeZone = 'UTC'): number | null {
  const d = w.dueDate
  if (!d || d.year == null || d.month == null || d.day == null) return null
  const h = w.dueTime?.hours ?? 23
  const m = w.dueTime?.minutes ?? 59
  // due date is in the course's local time; approximate with UTC; report tz honestly. Never invent.
  const ms = Date.UTC(d.year, d.month - 1, d.day, h, m, 0)
  void timeZone
  return Number.isNaN(ms) ? null : ms
}

export type WorkTiming = 'upcoming' | 'overdue' | 'no-due-date' | 'today'
export type SubmissionStatus = SubmissionState

/** Timing from actual dueDate vs now. NOT a claim about submission. */
export function workTiming(w: ClassroomCourseWork, now: number = Date.now(), timeZone = 'UTC'): WorkTiming {
  const due = dueDateMillis(w, timeZone)
  if (due == null) return 'no-due-date'
  if (due < now) return 'overdue'
  const dayMs = 86400000
  if (Math.floor(due / dayMs) === Math.floor(now / dayMs)) return 'today'
  return 'upcoming'
}

export function submissionState(w: ClassroomCourseWork): SubmissionState {
  const s = w.submission?.state
  if (s === 'TURNED_IN') return 'TURNED_IN'
  if (s === 'RETURNED') return 'RETURNED'
  if (s === 'RECLAIMED_BY_STUDENT') return 'RECLAIMED_BY_STUDENT'
  if (s === 'NOT_SUBMITTED') return 'NOT_SUBMITTED'
  if (s === 'MISSING') return 'MISSING'
  return 'unknown'
}

/** Human "status" combining ACTUAL due-date timing + ACTUAL submission when known. Never invents. */
export function workStatusLabel(w: ClassroomCourseWork, now: number = Date.now(), timeZone = 'UTC'): string {
  const timing = workTiming(w, now, timeZone)
  const sub = submissionState(w)
  const timingLabel = timing === 'overdue' ? 'overdue' : timing === 'upcoming' ? 'upcoming' : timing === 'today' ? 'due today' : 'no due date'
  if (sub === 'unknown') return `${timingLabel}; submission status not available`
  if (sub === 'TURNED_IN') return `${timingLabel}; turned in`
  if (sub === 'RETURNED') return `${timingLabel}; returned`
  if (sub === 'RECLAIMED_BY_STUDENT') return `${timingLabel}; reclaimed (not currently turned in)`
  if (sub === 'NOT_SUBMITTED') return `${timingLabel}; not submitted`
  if (sub === 'MISSING') return `${timingLabel}; missing`
  return `${timingLabel}; submission status not available`
}

/** Sort coursework by due date (no-due-date last). */
export function sortCoursework(list: ClassroomCourseWork[]): ClassroomCourseWork[] {
  return [...list].sort((a, b) => {
    const da = dueDateMillis(a); const db = dueDateMillis(b)
    if (da == null && db == null) return 0
    if (da == null) return 1
    if (db == null) return -1
    return da - db
  })
}

/** Minimal model context. No grades invented; no full account dump. */
export function formatCourseworkForModel(list: ClassroomCourseWork[], courses: Map<string, string>, now: number = Date.now(), timeZone = 'UTC'): string {
  const shown = sortCoursework(list).slice(0, CLASSROOM_MAX_COURSEWORK)
  if (shown.length === 0) return 'No Google Classroom coursework found for the authenticated user in accessible courses.'
  const lines = shown.map((w) => {
    const course = w.courseId ? courses.get(w.courseId) : undefined
    const due = dueDateMillis(w, timeZone)
    const dueStr = due != null ? new Date(due).toISOString().slice(0, 10) : 'no due date'
    const title = w.title?.trim() || '(untitled)'
    return `- ${title}${course ? ` [${course}]` : ''} | ${w.state ?? 'state unknown'} | due ${dueStr} | ${workStatusLabel(w, now, timeZone)}`
  })
  return lines.join('\n')
}

export function formatCoursesForModel(courses: ClassroomCourse[]): string {
  const shown = courses.slice(0, CLASSROOM_MAX_COURSES)
  if (shown.length === 0) return 'No Google Classroom courses found for the authenticated user.'
  return shown.map((c) => `- ${c.name?.trim() || '(untitled)'}${c.section ? ` | ${c.section}` : ''}${c.courseState ? ` | ${c.courseState}` : ''}`).join('\n')
}
