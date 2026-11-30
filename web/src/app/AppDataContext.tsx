
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
  type ReactNode,
} from 'react'
import type { AppData, FocusSession, FocusTimer } from '../types/app'
import {
  createEmptyData,
  createId,
  loadAppData,
  saveAppData,
} from '../data/storage'
import { useAuth } from './AuthContext'
import { Timestamp } from 'firebase/firestore'

type Action =
  | { type: 'patch'; patch: Partial<AppData> }
  | { type: 'import'; data: AppData }
  | { type: 'reset' }
  | { type: 'completeTimer'; at: number }

function reducer(state: AppData, action: Action): AppData {
  if (action.type === 'patch') {
    return { ...state, ...action.patch }
  }

  if (action.type === 'import') {
    return action.data
  }

  if (action.type === 'reset') {
    return createEmptyData()
  }

  if (action.type === 'completeTimer') {
    const timer = state.focusTimer

    if (timer.status !== 'running' || !timer.startedAt) {
      return state
    }

    const endedAt = new Date(action.at).toISOString()

    const session: FocusSession = {
      id: createId('session'),
      mode: timer.mode,
      startedAt: timer.startedAt,
      endedAt,
      durationSeconds: Math.max(
        1,
        Math.round(
          timer.elapsedSeconds +
            Math.max(
              0,
              (action.at -
                new Date(timer.segmentStartedAt ?? endedAt).getTime()) /
                1000,
            ),
        ),
      ),
      courseId: timer.courseId,
      taskId: timer.taskId,
      completed: true,
    }

    const completedTimer: FocusTimer = {
      ...timer,
      status: 'idle',
      remainingSeconds: 0,
      endsAt: null,
      startedAt: null,
      segmentStartedAt: null,
      elapsedSeconds: 0,
    }

    return {
      ...state,
      focusTimer: completedTimer,
      focusSessions: [session, ...state.focusSessions],
    }
  }

  return state
}

interface AppDataContextValue {
  data: AppData
  update: (patch: Partial<AppData>) => void
  importData: (data: AppData) => void
  resetData: () => void
  storageError: string | null
}

const AppDataContext = createContext<AppDataContextValue | null>(null)

export function AppDataProvider({
  children,
}: {
  children: ReactNode
}) {
  const { user } = useAuth()
  const userId = user?.uid ?? null

  return (
    <UserAppDataProvider
      key={userId ?? 'anonymous'}
      userId={userId}
    >
      {children}
    </UserAppDataProvider>
  )
}

function UserAppDataProvider({
  children,
  userId,
}: {
  children: ReactNode
  userId: string | null
}) {
  const [data, dispatch] = useReducer(reducer, userId, loadAppData)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [timerPreferencesReady, setTimerPreferencesReady] = useState(false)

  const update = useCallback(
    (patch: Partial<AppData>) => dispatch({ type: 'patch', patch }),
    [],
  )

  const importData = useCallback(
    (imported: AppData) => dispatch({ type: 'import', data: imported }),
    [],
  )

  const resetData = useCallback(
    () => dispatch({ type: 'reset' }),
    [],
  )

  // Subscribe to the user's cloud workspace.
  useEffect(() => {
    if (!userId) return

    let active = true
    let unsubscribe: (() => void) | undefined

    void import('../firebase/client')
      .then(({ getFirebaseServices }) => {
        if (!active) return

        const { auth, firestore } = getFirebaseServices()

        void import('../data/firestore/repositories/workspace')
          .then(({ subscribeWorkspace }) => {
            if (!active) return

            unsubscribe = subscribeWorkspace(
              auth,
              firestore,
              (patch) => {
                if (active) {
                  dispatch({ type: 'patch', patch })
                }
              },
              (error) => {
                if (active) setStorageError(error.message)
              },
            )
          })
          .catch((error: unknown) => {
            if (active) {
              setStorageError(
                error instanceof Error
                  ? error.message
                  : 'Unable to start cloud workspace synchronization.',
              )
            }
          })
      })
      .catch((error: unknown) => {
        if (active) {
          setStorageError(
            error instanceof Error
              ? error.message
              : 'Firebase workspace synchronization is unavailable.',
          )
        }
      })

    return () => {
      active = false
      unsubscribe?.()
    }
  }, [userId])

  // Load or initialize cloud timer preferences.
  useEffect(() => {
    if (!userId) {
      setTimerPreferencesReady(false)
      return
    }

    let active = true
    let unsubscribe: (() => void) | undefined
    let initializing = false

    void import('../firebase/client')
      .then(async ({ getFirebaseServices }) => {
        if (!active) return

        const { auth, firestore } = getFirebaseServices()
        const repository = await import(
          '../data/firestore/repositories/preferences'
        )

        if (!active) return

        unsubscribe = repository.subscribeTimerPreferences(
          auth,
          firestore,
          (value, fromCache) => {
            if (!active) return

            if (value) {
              dispatch({
                type: 'patch',
                patch: {
                  timerPreferences: {
                    focusDurationSeconds: value.focusDurationSeconds,
                    shortBreakDurationSeconds:
                      value.shortBreakDurationSeconds,
                    longBreakDurationSeconds:
                      value.longBreakDurationSeconds,
                  },
                },
              })

              if (!fromCache) {
                setTimerPreferencesReady(true)
              }

              return
            }

            if (fromCache || initializing) return

            initializing = true

            void repository
              .saveTimerPreferences(auth, firestore, {
                id: 'timerPreferences',
                schemaVersion: 1,
                createdAt: Timestamp.now(),
                updatedAt: Timestamp.now(),
                ...data.timerPreferences,
              })
              .then(() => {
                if (active) {
                  setTimerPreferencesReady(true)
                }
              })
              .catch((error: unknown) => {
                initializing = false

                if (active) {
                  setStorageError(
                    error instanceof Error
                      ? error.message
                      : 'Unable to initialize cloud timer preferences.',
                  )
                }
              })
          },
          (error) => {
            if (active) setStorageError(error.message)
          },
        )
      })
      .catch((error: unknown) => {
        if (active) {
          setStorageError(
            error instanceof Error
              ? error.message
              : 'Unable to load cloud timer preferences.',
          )
        }
      })

    return () => {
      active = false
      unsubscribe?.()
    }
  }, [userId])

  // Save local data.
  useEffect(() => {
    try {
      saveAppData(data, userId)
      setStorageError(null)
    } catch (error) {
      console.error('Unable to save local Overseer data', error)
      setStorageError(
        'Overseer could not save changes in this browser. Export a backup and free local storage space, then try again.',
      )
    }
  }, [data, userId])

  // Synchronize timer preference changes with Firestore.
  useEffect(() => {
    if (!userId || !timerPreferencesReady) return

    let active = true

    void import('../firebase/client')
      .then(async ({ getFirebaseServices }) => {
        if (!active) return

        const { auth, firestore } = getFirebaseServices()
        const repository = await import(
          '../data/firestore/repositories/preferences'
        )

        if (!active) return

        await repository.saveTimerPreferences(
          auth,
          firestore,
          {
            id: 'timerPreferences',
            schemaVersion: 1,
            createdAt: Timestamp.now(),
            updatedAt: Timestamp.now(),
            ...data.timerPreferences,
          },
        )
      })
      .catch((error: unknown) => {
        if (active) {
          setStorageError(
            error instanceof Error
              ? error.message
              : 'Unable to synchronize timer preferences.',
          )
        }
      })

    return () => {
      active = false
    }
  }, [userId, timerPreferencesReady, data.timerPreferences])

  // Synchronize cloud workspace after timer preferences are ready.
  useEffect(() => {
    if (!userId || !timerPreferencesReady) return

    let active = true

    void import('../firebase/client')
      .then(async ({ getFirebaseServices }) => {
        if (!active) return

        const { auth, firestore } = getFirebaseServices()
        const workspace = await import(
          '../data/firestore/repositories/workspace'
        )

        if (!active) return

        await Promise.all(
          data.courses.map((course) =>
            workspace.saveCourse(auth, firestore, course),
          ),
        )

        await Promise.all(
          data.lessons.map((lesson) =>
            workspace.saveLesson(auth, firestore, lesson),
          ),
        )

        await Promise.all(
          data.materials.map((material) =>
            workspace.saveMaterial(auth, firestore, material),
          ),
        )

        await Promise.all(
          data.tasks.map((task) =>
            workspace.saveTask(
              auth,
              firestore,
              task,
              data.preferences.timeZoneId,
            ),
          ),
        )

        await Promise.all(
          data.events.map((event) =>
            workspace.saveEvent(
              auth,
              firestore,
              event,
              data.preferences.timeZoneId,
            ),
          ),
        )

        await Promise.all(
          data.plannerBlocks.map((block) =>
            workspace.savePlannerBlock(
              auth,
              firestore,
              block,
              data.preferences.timeZoneId,
            ),
          ),
        )

        await Promise.all(
          data.focusSessions.map((session) =>
            workspace.saveFocusSession(auth, firestore, session),
          ),
        )

        if (active) {
          await workspace.saveFocusTimer(
            auth,
            firestore,
            data.focusTimer,
          )
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setStorageError(
            error instanceof Error
              ? error.message
              : 'Unable to synchronize workspace changes.',
          )
        }
      })

    return () => {
      active = false
    }
  }, [
    data.courses,
    data.lessons,
    data.materials,
    data.tasks,
    data.events,
    data.plannerBlocks,
    data.focusSessions,
    data.focusTimer,
    data.preferences.timeZoneId,
    userId,
    timerPreferencesReady,
  ])

  // Apply appearance preferences.
  useLayoutEffect(() => {
    const root = document.documentElement
    const systemDark = window.matchMedia(
      '(prefers-color-scheme: dark)',
    )

    const applyAppearance = () => {
      const dark =
        data.preferences.appearanceMode === 'dark' ||
        (data.preferences.appearanceMode === 'system' &&
          (systemDark.matches ||
            data.preferences.appearancePreset === 'midnight'))

      root.dataset.theme = dark ? 'dark' : 'light'
      root.dataset.preset = data.preferences.appearancePreset
      root.dataset.accent = data.preferences.accentColor
      root.dataset.density = data.preferences.density
      root.dataset.reducedMotion = String(
        data.preferences.reducedMotion,
      )
      root.style.colorScheme = dark ? 'dark' : 'light'

      const background = getComputedStyle(root)
        .getPropertyValue('--background')
        .trim()

      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute(
          'content',
          background || (dark ? '#101921' : '#fdf8ff'),
        )
    }

    applyAppearance()
    systemDark.addEventListener('change', applyAppearance)

    return () =>
      systemDark.removeEventListener('change', applyAppearance)
  }, [
    data.preferences.appearanceMode,
    data.preferences.appearancePreset,
    data.preferences.accentColor,
    data.preferences.density,
    data.preferences.reducedMotion,
  ])

  // Complete expired focus timers.
  useEffect(() => {
    const completeIfExpired = () => {
      if (
        data.focusTimer.status === 'running' &&
        data.focusTimer.endsAt !== null &&
        data.focusTimer.endsAt <= Date.now()
      ) {
        dispatch({
          type: 'completeTimer',
          at: data.focusTimer.endsAt,
        })
      }
    }

    completeIfExpired()

    const interval = window.setInterval(
      completeIfExpired,
      500,
    )

    return () => window.clearInterval(interval)
  }, [data.focusTimer])

  const value = useMemo(
    () => ({
      data,
      update,
      importData,
      resetData,
      storageError,
    }),
    [data, update, importData, resetData, storageError],
  )

  return (
    <AppDataContext.Provider value={value}>
      {children}
    </AppDataContext.Provider>
  )
}

export function useAppData(): AppDataContextValue {
  const value = useContext(AppDataContext)

  if (!value) {
    throw new Error(
      'useAppData must be used inside AppDataProvider',
    )
  }

  return value
}
