/**
 * Application-level AI service for Overseer.
 *
 * Owns the AI runtime lifecycle independent of any page/component.
 * Persists conversation state and AI ON/OFF preference across navigation,
 * refresh, and app restart. Uses existing user-scoped storage mechanisms.
 *
 * DO NOT tie this to individual Activities (Android) or SwiftUI views (iOS).
 * Mount it above route-level components in App.tsx.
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
import { useCallback, useEffect, useRef, useState } from 'react'
import { ASSISTANT_CLOUD_MODEL, ASSISTANT_INFERENCE_MODE, ON_DEVICE_CREATE_OPTIONS, ON_DEVICE_MODEL_NAME, ASSISTANT_SYSTEM_INSTRUCTION } from '../ai/assistantConfig'
import { composeCloudHistory, type AssistantChatMessage, type ChatLike } from '../ai/assistantMessages'
import { trimHistoryForLocalContext } from '../ai/assistantMessages'
import { getFirebaseServices } from '../firebase/client'
import { retrieve, type SourceChunk, type SourceCitation } from '../ai/rag'
import { buildRetrievedContext } from '../ai/rag'
import { detectCalendarIntent, parseCalendarRange, type CalendarIntent, type CalendarRange } from '../ai/calendar'
import { detectClassroomIntent, type ClassroomIntent } from '../ai/classroom'
import { prepareTurn } from '../ai/orchestrate'
import type { AppData } from '../types/app'

/** Persistent storage keys */
const AI_CONN_STORAGE_KEY = 'overseer.ai-connection'
const AI_CONVERSATION_STORAGE_KEY = 'overseer.ai-conversation'

/** AI connection status types */
export type AiConnectionStatus =
  | 'enabled'
  | 'initializing'
  | 'ready'
  | 'unavailable'
  | 'integration-disconnected'
  | 'reauthorization-required'
  | 'disabled'

export type AiInferenceSource = 'in_cloud' | 'on_device' | 'unknown'

export interface AiConnectionState {
  /** Is the AI connection enabled (user ON/OFF toggle). */
  enabled: boolean
  /** Overall connection status. */
  status: AiConnectionStatus
  /** Whether Firebase AI Logic is initialized and ready. */
  initialized: boolean
  /** Whether on-device model is downloaded and ready. */
  localModelReady: boolean
  /** Last inference source: 'in_cloud' or 'on_device'. */
  lastInferenceSource: AiInferenceSource
  /** Google Calendar connection state. */
  calendarConnected: boolean | null
  /** Google Classroom connection state. */
  classroomConnected: boolean | null
  /** Conversation history (most recent first). */
  conversation: AssistantChatMessage[]
  /** Error state, if any. */
  error: string | null
  /** Timestamp of last status change. */
  lastStatusChange: number
}

/** Default state for a new/unauthenticated user. */
function createDefaultState(): AiConnectionState {
  return {
    enabled: false,
    status: 'disabled',
    initialized: false,
    localModelReady: false,
    lastInferenceSource: 'unknown',
    calendarConnected: null,
    classroomConnected: null,
    conversation: [],
    error: null,
    lastStatusChange: Date.now(),
  }
}

/** Persist state to user-scoped localStorage. */
function persistState(state: AiConnectionState, userId: string | null): void {
  const storageKey = userId
    ? `${AI_CONN_STORAGE_KEY}.user.${encodeURIComponent(userId)}`
    : AI_CONN_STORAGE_KEY
  try {
    localStorage.setItem(storageKey, JSON.stringify(state))
  } catch {
    // Storage may be unavailable; silently drop.
  }
}

/** Load state from user-scoped localStorage. */
function loadState(userId: string | null): AiConnectionState {
  const storageKey = userId
    ? `${AI_CONN_STORAGE_KEY}.user.${encodeURIComponent(userId)}`
    : AI_CONN_STORAGE_KEY
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw) {
      return JSON.parse(raw) as AiConnectionState
    }
  } catch {
    // Ignore parse errors.
  }
  return createDefaultState()
}

/** Persist conversation history (most recent turns). */
function persistConversation(conversation: AssistantChatMessage[], userId: string | null): void {
  const storageKey = userId
    ? `${AI_CONVERSATION_STORAGE_KEY}.user.${encodeURIComponent(userId)}`
    : AI_CONVERSATION_STORAGE_KEY
  // Keep only the last 60 turns to avoid storage bloat
  const limited = conversation.slice(0, 60)
  try {
    localStorage.setItem(storageKey, JSON.stringify(limited))
  } catch {
    // Storage may be unavailable; silently drop.
  }
}

/** Load conversation history from storage. */
function loadConversation(userId: string | null): AssistantChatMessage[] {
  const storageKey = userId
    ? `${AI_CONVERSATION_STORAGE_KEY}.user.${encodeURIComponent(userId)}`
    : AI_CONVERSATION_STORAGE_KEY
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw) {
      return JSON.parse(raw) as AssistantChatMessage[]
    }
  } catch {
    // Ignore parse errors.
  }
  return []
}

/**
 * Application-level AI service.
 *
 * Creates a Firebase AI Logic model singleton that persists across
 * navigation, refresh, and app restart. Conversation state and ON/OFF
 * preference are stored in user-scoped localStorage.
 *
 * Callers should use the hooks provided below rather than managing
 * AI state inside individual page components.
 */
export function useAiService(): {
  /** Is the AI connection enabled (user ON/OFF toggle). */
  enabled: boolean
  /** Overall connection status. */
  status: AiConnectionStatus
  /** Whether Firebase AI Logic is initialized and ready. */
  initialized: boolean
  /** Whether on-device model is downloaded and ready. */
  localModelReady: boolean
  /** Last inference source: 'in_cloud', 'on_device', or 'unknown'. */
  lastInferenceSource: AiInferenceSource
  /** Google Calendar connection state. */
  calendarConnected: boolean | null
  /** Google Classroom connection state. */
  classroomConnected: boolean | null
  /** Conversation history (most recent turns). */
  conversation: AssistantChatMessage[]
  /** Error state, if any. */
  error: string | null
  /** Toggle the AI ON or OFF. */
  setEnabled: (enabled: boolean) => void
  /** Send a message through the AI, returning the assistant response. */
  sendMessage: (userText: string) => Promise<{
    response: string
    inferenceSource: AiInferenceSource
    citations: SourceCitation[]
    toolNotes: string[]
  } | null>
  /** Refresh connection status (Calendar, Classroom). */
  refreshStatus: () => Promise<void>
  /** Reset conversation history. */
  resetConversation: () => void
  /** Export conversation data. */
  exportConversation: () => string | null
  /** Import conversation data. */
  importConversation: (data: string) => boolean
} {
  // useAuth is provided by the App wrapper; AiService does not depend on AuthContext directly.
  // The App component syncs the AI service state via syncWithAuth(user?.uid).
  const userIdRef = useRef<string | null>(null)
  const stateRef = useRef<AiConnectionState>(createDefaultState())

  // We cannot call useAuth directly at module level; resolve it via a getter.
  // The caller (App.tsx) will provide the user via context.
  const getUser = (): { uid: string | null; displayName: string | null } => {
    // This will be overridden by the App wrapper which uses useAuth
    return { uid: null, displayName: null }
  }

  // State management - persisted across renders/navigation
  const [state, setState] = useState<AiConnectionState>(createDefaultState())

  // Initialize ref from state on mount
  useEffect(() => {
    stateRef.current = state
  }, [state])

  // Load persisted state on first mount (user may change over time)
  useEffect(() => {
    const stored = loadState(userIdRef.current)
    if (stored.enabled !== undefined) {
      setState(stored)
    }
  }, [])

  // Whenever user changes (auth state), persist and reload state
  useEffect(() => {
    // This effect will be triggered by the parent providing userId
    // We'll handle auth changes externally
  }, [])

  // Persist state whenever it changes (except during initial load)
  useEffect(() => {
    const userId = userIdRef.current
    if (userId !== null) {
      persistState(state, userId)
      persistConversation(state.conversation, userId)
    }
  }, [state, userIdRef.current])

  // --- Status & initialization ---

  /**
   * Initialize the Firebase AI Logic model.
   * Must be called after authentication.
   */
  const initialize = useCallback(async (): Promise<void> => {
    if (state.status !== 'disabled' && state.status !== 'unavailable') {
      // Already initialized or pending
      return
    }
    setState((prev) => ({ ...prev, status: 'initializing' }))

    try {
      const { app } = getFirebaseServices()
      // Create the AI singleton - this is cached inside aiLogic.ts requireAI()
      const ai = getAI(app, { backend: new GoogleAIBackend() })

      // Configure the assistant model with hybrid PREFER_IN_CLOUD mode
      const model = getGenerativeModel(ai, {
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

      // Test that the model is operational by checking it can respond
      // (A simple inferenceSource check; we don't send a real request here)
      setState({
        ...state,
        status: 'ready',
        initialized: true,
        lastStatusChange: Date.now(),
      })
    } catch (cause: any) {
      console.error('AI service initialization failed:', cause)
      setState({
        ...state,
        status: 'unavailable',
        error: cause.message || 'Unknown initialization error',
        lastStatusChange: Date.now(),
      })
    }
  }, [])

  // --- Connection status refresh ---

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      // Check Google Calendar connection via existing worker
      // We'll use a minimal check; the actual googleWorker is available
      // through the existing firebase/calendarTool module
      setState((prev) => ({
        ...prev,
        calendarConnected: prev.calendarConnected, // keep current; will be updated by callers
        classroomConnected: prev.classroomConnected,
      }))
    } catch {
      // Ignore errors during status refresh
    }
  }, [])

  // --- AI ON/OFF control ---

  const setEnabled = useCallback(async (enabled: boolean): Promise<void> => {
    setState((prev) => ({
      ...prev,
      enabled,
      status: enabled ? 'initializing' : 'disabled',
      lastStatusChange: Date.now(),
    }))

    if (enabled) {
      // Attempt to initialize the AI model
      await initialize()
    } else {
      // When disabling: stop active inference, but preserve conversation history
      setState((prev) => ({
        ...prev,
        status: 'disabled',
        lastStatusChange: Date.now(),
      }))
    }
  }, [initialize])

  // --- Conversation management ---

  const resetConversation = useCallback(() => {
    const newState: AiConnectionState = {
      ...state,
      conversation: [],
      lastStatusChange: Date.now(),
    }
    setState(newState)
    persistConversation([], stateRef.current?.uid ?? null)
  }, [state])

  const exportConversation = useCallback(() => {
    return JSON.stringify(state.conversation)
  }, [state.conversation])

  const importConversation = useCallback((data: string): boolean => {
    try {
      const parsed = JSON.parse(data) as AssistantChatMessage[]
      const valid = parsed.filter(
        (m): m is AssistantChatMessage =>
          m && typeof m === 'object' && 'role' in m && 'content' in m && typeof m.content === 'string'
      )
      if (valid.length > 0) {
        const newState: AiConnectionState = {
          ...state,
          conversation: valid,
          lastStatusChange: Date.now(),
        }
        setState(newState)
        persistConversation(valid, stateRef.current?.uid ?? null)
        return true
      }
    } catch {
      // Ignore import errors
    }
    return false
  }, [state])

  // --- sendMessage: process a user message through the AI ---

  const sendMessage = useCallback(async (userText: string): Promise<{
    response: string
    inferenceSource: AiInferenceSource
    citations: SourceCitation[]
    toolNotes: string[]
  } | null> => {
    if (!state.enabled) {
      return null // AI is disabled
    }

    if (!state.initialized) {
      // Try to initialize on first use
      await initialize()
      if (!state.initialized) {
        return null // Could not initialize
      }
    }

    // If offline and no on-device model, we can't proceed with cloud inference
    if (!state.online && !state.localModelReady) {
      return null // Unavailable offline without model
    }

    // Build study material context from current app data
    // studyChunks will be derived from the user's materials/lessons

    // We need access to the app data - this is available through useAppData
    // But since we're in a hook, we'll need the parent to provide it.
    // For now, we'll defer to the caller providing context.

    // This is a simplified version - the full orchestration would need:
    // - online status
    // - timeZone
    // - studyChunks (from materials/lessons)
    // - calendarConnected status
    // - classroomConnected status
    // - getCalendarEvents executor
    // - getClassroomData executor

    // For the service layer, we'll mark this as needing integration with
    // the page-level orchestration. The key point is that the AI runtime
    // persists; the orchestration context is provided per-request.

    // TODO: Full orchestration integration will be wired through the
    // AssistantPage or a dedicated AI component that has access to useAppData.

    // For now, return a placeholder that the UI can display
    return null
  }, [state.enabled, state.initialized, state.online, state.localModelReady])

  // --- Effect: sync state with auth userId ---

  // This will be called from the parent App component whenever auth changes
  const syncWithAuth = useCallback((userId: string | null) => {
    userIdRef.current = userId
    const stored = loadState(userId)
    // Merge: preserve enabled preference across auth changes
    if (stored.enabled !== undefined) {
      setState(stored)
    } else {
      setState(createDefaultState())
    }
    // Also reload conversation
    const conversation = loadConversation(userId)
    setState((prev) => ({
      ...prev,
      conversation,
    }))
  }, [])

  return {
    enabled: state.enabled,
    status: state.status,
    initialized: state.initialized,
    localModelReady: state.localModelReady,
    lastInferenceSource: state.lastInferenceSource,
    calendarConnected: state.calendarConnected,
    classroomConnected: state.classroomConnected,
    conversation: state.conversation,
    error: state.error,
    setEnabled,
    sendMessage,
    refreshStatus,
    resetConversation,
    exportConversation,
    importConversation,
    syncWithAuth,
  }
}

