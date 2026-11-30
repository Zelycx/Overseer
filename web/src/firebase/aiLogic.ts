/**
 * Firebase AI Logic integration for Overseer's AI Study Assistant.
 *
 * - Reuses the existing Firebase app initialization (`getFirebaseServices`);
 *   no duplicate Firebase app, no direct Gemini API client, no user-provided
 *   API keys, no secrets.
 * - Gemini Developer API backend (`GoogleAIBackend`) through Firebase AI Logic.
 * - Cloud-first hybrid inference: `InferenceMode.PREFER_IN_CLOUD`.
 * - Firebase AI Logic automatically attaches App Check and Auth tokens when
 *   those services are initialized on the same app; we do not weaken or
 *   bypass App Check.
 *
 * Firebase JS SDK v13.4.0. On-device fallback uses Chrome's Prompt API
 * (Gemini Nano) through Firebase AI Logic's built-in ChromeAdapter; no raw
 * Prompt API inference is implemented here.
 */

import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  type AI,
  type ChatSession,
  type Content,
  type GenerativeModel,
} from 'firebase/ai'
import {
  ASSISTANT_CLOUD_MODEL,
  ASSISTANT_SYSTEM_INSTRUCTION,
  ON_DEVICE_CREATE_OPTIONS,
} from '../ai/assistantConfig'
import { composeCloudHistory, type AssistantChatMessage, type ChatLike } from '../ai/assistantMessages'
import { getFirebaseServices } from './client'

/** Re-export so callers don't need to import the SDK directly. */
export const ASSISTANT_INFERENCE_MODE = InferenceMode.PREFER_IN_CLOUD

let cachedAI: AI | null = null
let cachedModel: GenerativeModel | null = null

function requireAI(): AI {
  if (cachedAI) return cachedAI
  const { app } = getFirebaseServices()
  cachedAI = getAI(app, { backend: new GoogleAIBackend() })
  return cachedAI
}

/**
 * The hybrid `PREFER_IN_CLOUD` model. `inCloudParams` carries the explicitly
 * selected stable cloud Gemini model + system instruction; `onDeviceParams`
 * carries a text-only Chrome session + the same system instruction via
 * `initialPrompts`. Top-level model config is intentionally not set (the SDK
 * warns it would be ignored in hybrid mode).
 */
export function getAssistantModel(): GenerativeModel {
  if (cachedModel) return cachedModel
  const ai = requireAI()
  cachedModel = getGenerativeModel(ai, {
    mode: InferenceMode.PREFER_IN_CLOUD,
    inCloudParams: {
      model: ASSISTANT_CLOUD_MODEL,
      systemInstruction: ASSISTANT_SYSTEM_INSTRUCTION,
    },
    onDeviceParams: {
      createOptions: {
        expectedInputs: [...ON_DEVICE_CREATE_OPTIONS.expectedInputs],
        expectedOutputs: [...ON_DEVICE_CREATE_OPTIONS.expectedOutputs],
        // Chrome Prompt API system message; on-device inference is single-turn.
        initialPrompts: [
          {
            role: 'system',
            content: [{ type: 'text', value: ASSISTANT_SYSTEM_INSTRUCTION }],
          },
        ],
      },
    },
  })
  return cachedModel
}

/**
 * Initialize Chrome's on-device model through Firebase AI Logic.
 *
 * MUST be called on/after a user interaction (e.g. button click) per Chrome's
 * user-activation requirement. May trigger a model download; `onProgress`
 * receives 0..1. Never blocks the app; with `PREFER_IN_CLOUD`, unavailable
 * local models simply keep using cloud inference. Failures are swallowed by
 * the SDK in `PREFER_IN_CLOUD`; callers surface status separately.
 */
export async function initializeOnDeviceModel(onProgress?: (progressValue: number) => void): Promise<void> {
  const model = getAssistantModel()
  await model.initializeDeviceModel(onProgress)
}

export interface AssistantChatHandle {
  /** Wrapped Firebase ChatSession. */
  chat: ChatLike
}

/**
 * Create a Firebase `ChatSession` seeded with trimmed multi-turn history for
 * cloud inference. The same hybrid model is used; on-device requests remain
 * single-turn with context kept within local limits. History seeding uses
 * `composeCloudHistory`; callers keep their own source-of-truth message list
 * so retry/new-conversation never depends on internal session state.
 */
export function createAssistantChat(messages: ReadonlyArray<Pick<AssistantChatMessage, 'role' | 'content'>>): ChatLike {
  const model = getAssistantModel()
  const history: Content[] = composeCloudHistory(messages)
  const session: ChatSession = model.startChat({ history })
  return {
    sendMessageStream: async (request: string) => {
      const result = await session.sendMessageStream(request)
      return { stream: result.stream, response: result.response }
    },
  }
}

/**
 * Local-context trimming re-export for callers constructing minimal on-device
 * prompts. On-device inference is single-turn; keep context within limits.
 */
export { trimHistoryForLocalContext } from '../ai/assistantMessages'
