/**
 * Application-controlled tool/action orchestration for the AI Study Assistant.
 *
 * Pure planning + context composition; actual Calendar retrieval is injected
 * (`deps.getCalendarEvents`) so this is testable. The model never calls tools
 * itself; the app runs supported operations and passes only minimal results.
 *
 * Preserves existing hybrid PREFER_IN_CLOUD + actual inferenceSource; nothing
 * here claims on-device performed a Calendar operation or RAG retrieval.
 */

import { detectCalendarIntent, parseCalendarRange, type CalendarIntent, type CalendarRange, CALENDAR_CONNECT_INSTRUCTIONS } from './calendar'
import { detectClassroomIntent, CLASSROOM_CONNECT_INSTRUCTIONS, type ClassroomIntent } from './classroom'
import { buildRetrievedContext, retrieve, type SourceChunk, type SourceCitation } from './rag'
import { calendarRangeToToolArgs } from './tools'
import type { CalendarToolOutcome } from '../firebase/calendarTool'
import type { ClassroomToolOutcome } from '../firebase/classroomTool'

export interface PreparedTurn {
  /** User message + minimal retrieved context appended (model never sees credentials). */
  augmentedUserMessage: string
  /** Citations for retrieved study materials. */
  citations: SourceCitation[]
  /** Whether any study-material chunks were retrieved + included. */
  usedStudyMaterials: boolean
  /** Calendar tool outcome, if a calendar operation ran. */
  calendar: { intent: CalendarIntent; outcome: CalendarToolOutcome | null; range: CalendarRange | null } | null
  /** Classroom tool outcome, if a Classroom operation ran. */
  classroom: { intent: ClassroomIntent; outcome: ClassroomToolOutcome | null } | null
  /** If set, respond WITHOUT calling the model (honest short-circuit message). */
  shortCircuitMessage: string | null
  /** Human-readable tool status for UI. */
  toolNotes: string[]
}

export interface OrchestrationContext {
  /** Whether internet is available. */
  online: boolean
  /** Whether user is on... app-controlled; calendar requires cloud + online. */
  timeZone?: string
  now?: Date
  /** Current user's own study-material chunks (already indexed). */
  studyChunks: SourceChunk[]
  /** Injected calendar tool executor (app-controlled). */
  getCalendarEvents?: (toolName: 'get_calendar_events' | 'get_calendar_availability', args: unknown, range: CalendarRange, online: boolean) => Promise<CalendarToolOutcome>
  /** Injected Classroom tool executor (app-controlled, read-only). */
  getClassroomData?: (toolName: Exclude<ClassroomIntent, null>, online: boolean) => Promise<ClassroomToolOutcome>
  /** Calendar connection hint from app (does NOT imply we can skip checks). */
  calendarConnected?: boolean
  /** Classroom connection hint from app (does NOT imply we can skip checks). */
  classroomConnected?: boolean
}

const CALENDAR_REQUIRES_CLOUD_MESSAGE =
  'Reading your live Google Calendar requires cloud inference and an internet connection. ' +
  'On-device (Gemini Nano) can’t retrieve or verify live calendar data. ' +
  'Use cloud AI while online. ' + CALENDAR_CONNECT_INSTRUCTIONS

const CLASSROOM_REQUIRES_ONLINE_MESSAGE =
  'Reading your live Google Classroom requires an internet connection. ' +
  'On-device inference can’t retrieve or verify live Classroom data. Use cloud AI while online. ' +
  CLASSROOM_CONNECT_INSTRUCTIONS

const STUDY_MATERIAL_PREAMBLE =
  'The user asked about their own study materials. Use ONLY the retrieved excerpts below when answering; cite them with [n]; ' +
  'if the answer is not in the retrieved material, say you could not find it. Distinguish statements from these documents from general knowledge.'

const STUDY_MATERIAL_NONE_FOUND =
  'I couldn’t find anything in your indexed study materials matching that. I only retrieved documents you can access; I won’t invent content or citations.'

/**
 * Build a prepared turn. App-controlled; no model tool calls.
 */
export async function prepareTurn(userText: string, ctx: OrchestrationContext): Promise<PreparedTurn> {
  const toolNotes: string[] = []
  let calendar: PreparedTurn['calendar'] = null
  let classroom: PreparedTurn['classroom'] = null
  let shortCircuitMessage: string | null = null

  const sections: string[] = []

  /* ---- RAG: retrieve relevant study-material chunks for THIS user's question ---- */
  const rag = buildRetrievedContext(retrieve(userText, ctx.studyChunks, 4))
  const usedStudyMaterials = rag.citations.length > 0
  if (usedStudyMaterials) {
    sections.push(`${STUDY_MATERIAL_PREAMBLE}\n\nRetrieved excerpts:\n\n${rag.contextText}`)
    toolNotes.push(`Retrieved ${rag.citations.length} excerpt(s) from your study materials.`)
  }

  /* ---- Calendar: app-controlled, only when explicitly requested ---- */
  const intent = detectCalendarIntent(userText)
  if (intent) {
    const range = parseCalendarRange(userText, ctx.now ?? new Date(), ctx.timeZone)
    if (!ctx.online) {
      calendar = { intent, outcome: { ok: false, reason: 'offline', message: CALENDAR_REQUIRES_CLOUD_MESSAGE }, range }
      // Honest short-circuit: don't let a local model pretend it checked the calendar.
      shortCircuitMessage = CALENDAR_REQUIRES_CLOUD_MESSAGE
      toolNotes.push('Calendar requires cloud inference + internet.')
    } else if (ctx.calendarConnected === false) {
      const outcome: CalendarToolOutcome = { ok: false, reason: 'not-connected', message: CALENDAR_CONNECT_INSTRUCTIONS }
      calendar = { intent, outcome, range }
      shortCircuitMessage = CALENDAR_CONNECT_INSTRUCTIONS
      toolNotes.push('Google Calendar is not connected.')
    } else if (!ctx.getCalendarEvents) {
      const outcome: CalendarToolOutcome = { ok: false, reason: 'unknown', message: CALENDAR_REQUIRES_CLOUD_MESSAGE }
      calendar = { intent, outcome, range }
      shortCircuitMessage = CALENDAR_REQUIRES_CLOUD_MESSAGE
    } else {
      toolNotes.push('Checking Google Calendar…')
      const outcome = await ctx.getCalendarEvents(intent, calendarRangeToToolArgs(range), range, ctx.online)
      calendar = { intent, outcome, range }
      if (outcome.ok) {
        sections.push(`The app retrieved read-only Google Calendar data (not from the model). Use ONLY this data; do not invent events/availability.\n\n${outcome.contextText}`)
        toolNotes.push(outcome.kind === 'availability' ? `Calendar: ${outcome.eventCount} event(s); computed availability.` : `Calendar: ${outcome.eventCount} event(s).`)
      } else {
        // auth/connection/offline/etc. → honest short-circuit, no model fabrication
        shortCircuitMessage = outcome.message
        toolNotes.push(`Calendar: ${outcome.message}`)
      }
    }
  }

  /* ---- Classroom: app-controlled, read-only, only when requested ---- */
  const classroomIntent = detectClassroomIntent(userText)
  if (classroomIntent) {
    if (!ctx.online) {
      classroom = { intent: classroomIntent, outcome: { ok: false, reason: 'offline', message: CLASSROOM_REQUIRES_ONLINE_MESSAGE } }
      shortCircuitMessage ??= CLASSROOM_REQUIRES_ONLINE_MESSAGE
      toolNotes.push('Google Classroom requires an internet connection.')
    } else if (ctx.classroomConnected === false) {
      const outcome: ClassroomToolOutcome = { ok: false, reason: 'not-connected', message: CLASSROOM_CONNECT_INSTRUCTIONS }
      classroom = { intent: classroomIntent, outcome }
      shortCircuitMessage ??= CLASSROOM_CONNECT_INSTRUCTIONS
      toolNotes.push('Google Classroom is not connected.')
    } else if (!ctx.getClassroomData) {
      const outcome: ClassroomToolOutcome = { ok: false, reason: 'unknown', message: CLASSROOM_CONNECT_INSTRUCTIONS }
      classroom = { intent: classroomIntent, outcome }
      shortCircuitMessage ??= CLASSROOM_CONNECT_INSTRUCTIONS
    } else {
      toolNotes.push('Checking Google Classroom…')
      const outcome = await ctx.getClassroomData(classroomIntent, ctx.online)
      classroom = { intent: classroomIntent, outcome }
      if (outcome.ok) {
        sections.push(`The app retrieved read-only Google Classroom data (not from the model). Use ONLY this data; do not invent courses, assignments, due dates, grades, or submission status.\n\n${outcome.contextText}`)
        const label = outcome.kind === 'courses' ? 'Course' : outcome.kind === 'submissions' ? 'Assignment' : 'Coursework'
        toolNotes.push(`Classroom: ${outcome.count} ${label.toLowerCase()} item(s)${outcome.kind === 'submissions' ? `; submission data ${outcome.submissionStatusAvailable ? 'available' : 'not available'}` : ''}.`)
      } else {
        shortCircuitMessage ??= outcome.message
        toolNotes.push(`Classroom: ${outcome.message}`)
      }
    }
  }

  const augmentedUserMessage = sections.length ? `${userText}\n\n---\n${sections.join('\n\n---\n')}` : userText

  return {
    augmentedUserMessage,
    citations: rag.citations,
    usedStudyMaterials,
    calendar,
    classroom,
    shortCircuitMessage,
    toolNotes,
  }
}

export { STUDY_MATERIAL_NONE_FOUND, CALENDAR_REQUIRES_CLOUD_MESSAGE, CLASSROOM_REQUIRES_ONLINE_MESSAGE }


