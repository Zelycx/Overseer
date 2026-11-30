/**
 * Google Classroom tool executor (read-only). Application-controlled.
 *
 * Reuses the EXISTING authorized Classroom integration (googleWorker + existing
 * OAuth + Google Integrations worker + authenticated Firebase user).
 * No second OAuth; no tokens to model; no assignment write/grade/submit.
 *
 * Coursework and submission state require the read-only
 * `classroom.coursework.me.readonly` scope. Existing connections may have been
 * granted before that scope was added, so this layer checks the recorded
 * scopes and asks the user to reconnect instead of guessing submission state.
 */

import { googleWorker } from '../google/workerClient'
import { GoogleWorkerError, paginationInfo, workerErrorInfo, mergeClassroomCourses } from '../google/workerResponse'
import {
  CLASSROOM_CONNECT_INSTRUCTIONS,
  CLASSROOM_SCOPE_REAUTH,
  formatCourseworkForModel,
  formatCoursesForModel,
  type ClassroomCourse,
  type ClassroomCourseWork,
} from '../ai/classroom'

export const CLASSROOM_COURSEWORK_SCOPE = 'https://www.googleapis.com/auth/classroom.coursework.me.readonly'
const MAX_SUBMISSION_LOOKUPS = 40

export type ClassroomToolOutcome =
  | { ok: true; kind: 'courses' | 'coursework' | 'submissions'; contextText: string; count: number; submissionStatusAvailable: boolean }
  | { ok: false; reason: 'not-connected' | 'auth-expired' | 'insufficient-scope' | 'offline' | 'cloud-required' | 'rate-limited' | 'worker-unavailable' | 'unknown'; message: string }

export type ClassroomConnection = 'connected' | 'not-connected' | 'unknown'

export async function getClassroomConnectionStatus(): Promise<{ connection: ClassroomConnection; accountEmail?: string | null; grantedScopes?: string | null; message?: string }> {
  try {
    const s = await googleWorker.status('classroom')
    return { connection: s.connected ? 'connected' : 'not-connected', accountEmail: s.accountEmail ?? null, grantedScopes: s.grantedScopes ?? null }
  } catch (cause) {
    return { connection: 'unknown', message: cause instanceof Error ? cause.message : 'Could not verify Google Classroom connection.' }
  }
}

/** True only when the recorded grant includes the read-only coursework scope. */
export function hasClassroomCourseworkScope(grantedScopes: string | null | undefined): boolean {
  return !!grantedScopes && grantedScopes.split(/\s+/).filter(Boolean).includes(CLASSROOM_COURSEWORK_SCOPE)
}

type ClassroomRecord = { course: ClassroomCourse; courseWork: ClassroomCourseWork[]; announcements: Array<{ id?: string; text?: string; creationTime?: string }>; courseWorkMaterials?: Array<{ id?: string }> }

async function collectClassroom(): Promise<{ records: ClassroomRecord[]; truncated: boolean }> {
  let cursor: string | null = null
  let accumulated: ClassroomRecord[] = []
  let truncated = false
  for (let page = 0; page < 5; page += 1) {
    const result = await googleWorker.classroom(cursor)
    accumulated = mergeClassroomCourses<ClassroomCourse, ClassroomCourseWork, { id?: string }>(accumulated, result.courses, true)
    const info = paginationInfo(result)
    if (workerErrorInfo(result)) break
    if (!info?.hasMore || !info.nextCursor) break
    cursor = info.nextCursor
    if (accumulated.length >= 50) { truncated = true; break }
  }
  return { records: accumulated, truncated }
}

function classroomError(cause: unknown): { reason: 'auth-expired' | 'insufficient-scope' | 'not-connected' | 'rate-limited' | 'worker-unavailable' | 'unknown'; message: string } {
  if (cause instanceof GoogleWorkerError) {
    if (cause.status === 403) {
      const scope = /scope|permission/i.test(cause.message)
      return { reason: 'insufficient-scope', message: scope ? CLASSROOM_SCOPE_REAUTH : 'Google Classroom access is denied. Reconnect Google Classroom in Overseer Settings.' }
    }
    if (cause.status === 401) return { reason: 'auth-expired', message: 'Google Classroom authorization has expired or was revoked. Reconnect Google Classroom in Overseer Settings.' }
    if (cause.status === 409) return { reason: 'not-connected', message: CLASSROOM_CONNECT_INSTRUCTIONS }
    if (cause.status === 429) return { reason: 'rate-limited', message: 'Google Classroom is rate-limiting requests. Try again in a moment.' }
    if (cause.status >= 500) return { reason: 'worker-unavailable', message: 'The Google integration service could not complete the request. Try again.' }
    return { reason: 'unknown', message: cause.message || 'Google Classroom request failed.' }
  }
  return { reason: 'unknown', message: cause instanceof Error ? cause.message : 'Google Classroom request failed.' }
}

function submissionFailureCode(code: string): { reason: 'auth-expired' | 'insufficient-scope' | 'rate-limited' | 'worker-unavailable' | 'unknown'; message: string } {
  if (code === 'GOOGLE_CLASSROOM_SCOPE_REQUIRED' || code === 'GOOGLE_PERMISSION_DENIED') return { reason: 'insufficient-scope', message: CLASSROOM_SCOPE_REAUTH }
  if (code === 'GOOGLE_RATE_LIMITED') return { reason: 'rate-limited', message: 'Google Classroom is rate-limiting requests. Try again in a moment.' }
  if (code === 'GOOGLE_UPSTREAM_UNAVAILABLE' || code === 'GOOGLE_NETWORK_ERROR') return { reason: 'worker-unavailable', message: 'Google Classroom is temporarily unavailable. Try again in a moment.' }
  if (code === 'GOOGLE_REAUTH_REQUIRED') return { reason: 'auth-expired', message: 'Google Classroom authorization has expired or was revoked. Reconnect Google Classroom in Overseer Settings.' }
  return { reason: 'unknown', message: 'Google Classroom could not return submission status. Try again.' }
}

/**
 * get_classroom_courses / get_classroom_coursework / get_classroom_submissions.
 * `online` enforced; authenticated user; read-only; minimal.
 */
export async function runClassroomTool(
  toolName: 'get_classroom_courses' | 'get_classroom_coursework' | 'get_classroom_submissions',
  opts: { online: boolean; timeZone?: string; now?: number },
): Promise<ClassroomToolOutcome> {
  if (!opts.online) return { ok: false, reason: 'offline', message: 'Google Classroom needs an internet connection. On-device inference can’t retrieve live Classroom data while offline.' }

  const status = await getClassroomConnectionStatus()
  if (status.connection === 'not-connected') return { ok: false, reason: 'not-connected', message: CLASSROOM_CONNECT_INSTRUCTIONS }
  if (status.connection === 'unknown') return { ok: false, reason: 'worker-unavailable', message: status.message ?? 'Could not verify Google Classroom connection.' }

  const tz = opts.timeZone ?? 'UTC'
  const now = opts.now ?? Date.now()

  try {
    const { records } = await collectClassroom()
    const courses = records.map((r) => r.course)
    const courseNames = new Map<string, string>()
    for (const c of courses) if (c.id) courseNames.set(c.id, c.name ?? '')

    if (toolName === 'get_classroom_courses') {
      return { ok: true, kind: 'courses', contextText: `Google Classroom courses for the authenticated user:\n${formatCoursesForModel(courses)}`, count: courses.length, submissionStatusAvailable: false }
    }

    // Coursework itself also requires the read-only coursework scope.
    if (!hasClassroomCourseworkScope(status.grantedScopes)) {
      return { ok: false, reason: 'insufficient-scope', message: CLASSROOM_SCOPE_REAUTH }
    }

    const coursework: ClassroomCourseWork[] = []
    for (const r of records) {
      for (const w of r.courseWork ?? []) coursework.push({ ...w, courseId: w.courseId ?? r.course.id })
    }

    if (toolName === 'get_classroom_submissions') {
      const lookups = coursework
        .filter((w): w is ClassroomCourseWork & { id: string; courseId: string } => typeof w.id === 'string' && typeof w.courseId === 'string')
        .slice(0, MAX_SUBMISSION_LOOKUPS)

      if (lookups.length > 0) {
        const result = await googleWorker.classroomSubmissions(lookups.map((w) => ({ courseId: w.courseId, courseWorkId: w.id })))
        const error = workerErrorInfo(result)
        if (error && result.submissions.length === 0) {
          const mapped = submissionFailureCode(error.code)
          return { ok: false, reason: mapped.reason, message: mapped.message }
        }
        const byWork = new Map(result.submissions.map((s) => [`${s.courseId}:${s.courseWorkId}`, s]))
        for (const item of coursework) {
          const submission = item.id && item.courseId ? byWork.get(`${item.courseId}:${item.id}`) : undefined
          if (submission) item.submission = { id: submission.id, state: submission.state, late: submission.late }
        }
      }

      const withSubmissions = coursework.filter((w) => w.submission != null).length
      const body = formatCourseworkForModel(coursework, courseNames, now, tz)
      const note = withSubmissions === 0
        ? '\n\nNote: no submission state was returned for these assignments. Reporting assignment timing/state only; not claiming turned-in/missing without data.'
        : withSubmissions < coursework.length
          ? `\n\nNote: submission state is available for ${withSubmissions} of ${coursework.length} assignments; the rest are reported as “submission status not available”.`
          : ''
      return { ok: true, kind: 'submissions', contextText: `Google Classroom coursework + submission status (read-only, authenticated user only):\n${body}${note}`, count: coursework.length, submissionStatusAvailable: withSubmissions > 0 }
    }

    return { ok: true, kind: 'coursework', contextText: `Google Classroom coursework for the authenticated user (read-only; no invented assignments/due dates/status):\n${formatCourseworkForModel(coursework, courseNames, now, tz)}`, count: coursework.length, submissionStatusAvailable: coursework.some((w) => w.submission != null) }
  } catch (cause) {
    const { reason, message } = classroomError(cause)
    return { ok: false, reason, message }
  }
}
