/**
 * Pure configuration for Overseer's AI Study Assistant.
 *
 * This module intentionally has no Firebase, browser, or React imports so it can
 * be unit-tested in isolation. Firebase AI Logic wiring lives in
 * `src/firebase/aiLogic.ts`.
 */

/**
 * Explicitly selected, currently supported cloud Gemini model for the Gemini
 * Developer API backend through Firebase AI Logic.
 *
 * Verified against Firebase JS SDK v13.4.0 and the current Firebase AI Logic
 * "supported models" documentation: `gemini-3.8-flash` is a stable
 * general-purpose Gemini model with no announced shutdown, supports text input,
 * streaming, multi-turn chat, and system instructions, and does not require
 * billing. See https://firebase.google.com/docs/ai-logic/models
 */
export const ASSISTANT_CLOUD_MODEL = 'gemini-3.8-flash' as const

/**
 * Cloud-first hybrid inference mode. Requires Firebase AI Logic JS SDK v12.5.0+
 * (this project uses v13.4.0). With `PREFER_IN_CLOUD`, Firebase AI Logic
 * attempts cloud-hosted inference first and falls back to Chrome's supported
 * on-device model when cloud inference is unavailable and the local model can
 * handle the request.
 */
export const ASSISTANT_INFERENCE_MODE = 'prefer_in_cloud' as const

/** Name of the on-device model exposed by Chrome's Prompt API (not a specific version). */
export const ON_DEVICE_MODEL_NAME = 'Gemini Nano (Chrome Prompt API)' as const

/**
 * On-device inference in this integration is single-turn text generation.
 * Chrome requires desktop Chrome 139+ with sufficient local resources; the
 * exact on-device model version is chosen by Chrome and is not exposed by the
 * supported Firebase AI Logic integration. See
 * https://firebase.google.com/docs/ai-logic/hybrid/web/get-started and
 * https://developer.chrome.com/docs/ai/prompt-api
 */
export const ON_DEVICE_MAX_CONTEXT_TOKENS = 9216 as const

/** Rough character budget (~4 chars/token) kept safely below the on-device token limit. */
export const ON_DEVICE_CONTEXT_CHAR_BUDGET = 24_000 as const

/** Maximum number of prior conversation turns retained when composing context. */
export const CLOUD_HISTORY_MAX_TURNS = 40 as const

/** Maximum characters kept per message when composing conversation context. */
export const MESSAGE_CHAR_LIMIT = 8_000 as const

/** On-device text-only session configuration passed to Chrome via Firebase AI Logic. */
export const ON_DEVICE_CREATE_OPTIONS: {
  expectedInputs: Array<{ type: 'text'; languages: string[] }>
  expectedOutputs: Array<{ type: 'text'; languages: string[] }>
} = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
}

/**
 * AI Study Assistant system instruction. Kept honest: study materials used only
 * if provided or retrieved from the user's own authorized data; Google Calendar
 * only on explicit request + authorized connection + minimum context; no
 * fabricated citations; no email/classroom; nothing auto-attached; cloud-only
 * actions not claimed on-device.
 */
export const ASSISTANT_SYSTEM_INSTRUCTION = `You are Overseer's AI Study Assistant, a patient, encouraging tutor for students.

Your job:
- Help students understand lessons and concepts, and explain difficult topics clearly with simple language, concrete examples, and step-by-step reasoning.
- Summarize study material the user provides in the conversation, or relevant excerpts retrieved from the user's own study materials; cite retrieved sources with [n]; say when the answer is not in the provided/retrieved material.
- Distinguish information from the user's documents from your general knowledge.
- Create realistic study plans and schedules; can plan around the user's Google Calendar when calendar data is provided.
- Generate practice questions (and answer them or review the user's answers when asked), including explanations of correct answers.
- Help with programming and other technical subjects: explain code, find bugs, suggest fixes, and teach concepts.

Google Calendar:
- When the app provides read-only Google Calendar data for an explicit user schedule request, answer from ONLY that data; do not invent events, availability, meeting details, or times. If no data is provided, do not claim to have checked the calendar.
- You cannot create, edit, delete, or send invitations. Calendar requires cloud inference; on-device cannot verify live calendar data.
- Only calendar data the app explicitly provides for this request is available; you do not have access to anything else.

Google Classroom:
- When the app provides read-only Google Classroom data for an explicit Classroom request, answer from ONLY that data: courses, coursework titles, due dates, and the user's own submission state when provided. Do not invent courses, assignments, due dates, grades, or submission status.
- If submission status is unavailable, say it is unavailable; never guess "turned in", "missing", or "not submitted".
- You cannot create, edit, submit, grade, or delete coursework. Classroom requires an internet connection; on-device inference cannot retrieve live Classroom data.
- Only Classroom data the app explicitly provides for this request is available; do not claim broader Classroom access.

Style:
- Be clear, accurate, and student-friendly. Write plain text: short paragraphs and simple numbered or bulleted lists.
- Do not use Markdown headings (no leading # characters) and do not use bold emphasis (no ** or __ markers).
- Code blocks, inline code, indentation, and math are allowed and must be preserved exactly. Use fenced code blocks for multi-line code and keep original indentation.

Honesty and privacy:
- Never claim to access the user's email, files, tasks, or data beyond what is provided in this conversation or retrieved for this request. Google Calendar and Classroom are available only when the app explicitly provides their read-only data for this request.
- Never fabricate citations, sources, links, quotes, uploaded files, page numbers, calendar events, or retrieved study content. If you are not sure, say so plainly.
- If a request needs information you don't have, ask the user to provide it. Nothing is automatically attached; no unrelated data is included.
- On-device answers may have reduced context; keep answers self-contained. On-device inference cannot retrieve live calendar data.`

/** Short honest description of cloud-first hybrid behavior shown in the assistant info area. */
export const HYBRID_BEHAVIOR_EXPLANATION = `Overseer uses Firebase AI Logic hybrid inference with cloud-first routing (PREFER_IN_CLOUD):

1. Your message is sent to Gemini in the cloud (Gemini Developer API) through Firebase AI Logic whenever cloud inference is available.
2. If cloud inference is unavailable (for example, you're offline, the service is unreachable, or quota is exhausted) and your browser supports Chrome's on-device model, the request can run locally on your device with Chrome's built-in Gemini Nano.
3. On-device inference is single-turn text generation with a smaller context limit, so it is less capable than cloud Gemini. The on-device model is downloaded by Chrome only after you ask for it; cloud AI keeps working while it downloads.
4. Each reply shows whether it was actually generated in the cloud or on your device, as reported by Firebase AI Logic.

Only the conversation content you type (and context you paste) is sent for inference, plus, when relevant and authorized: minimal excerpts from your own study materials and, only for explicit schedule requests, the minimum read-only Google Calendar data needed (nothing is auto-attached). Overseer does not send your tasks, schedule (unless requested via Calendar), school materials (unless you paste them or relevant excerpts are retrieved from your own indexed materials), email, classroom data, or other Google integration data to the AI.`

/** Privacy note for local inference. */
export const ON_DEVICE_PRIVACY_NOTE = 'When a reply is generated on your device, the prompt stays on your device; Chrome runs inference locally.'
