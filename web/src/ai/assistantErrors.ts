/**
 * User-friendly mapping of Firebase AI Logic / network / on-device errors.
 * No raw stack traces or Firebase configuration are exposed. Pure module.
 */

export type AssistantErrorKind =
  | 'offline'            // no internet connection
  | 'cloud-fetch'        // cloud request failed / service unreachable
  | 'cloud-quota'        // rate limit / quota exhaustion
  | 'cloud-auth'         // authentication or permission error
  | 'app-check'          // Firebase App Check rejection
  | 'cloud-model'        // unsupported / unknown cloud model or invalid request
  | 'local-unsupported'  // browser/device cannot run on-device AI
  | 'local-unavailable'  // on-device model unavailable
  | 'local-downloading'  // on-device model still downloading
  | 'local-init'         // on-device model initialization failed
  | 'local-resources'    // insufficient local resources
  | 'local-error'        // on-device inference error
  | 'unsupported-capability' // request needs a capability unavailable on-device
  | 'unknown'

export interface MappedAssistantError {
  kind: AssistantErrorKind
  title: string
  message: string
  /** Whether offering "Retry" makes sense. */
  retryable: boolean
  /** Whether cloud inference (as opposed to local-only) would likely help. */
  requiresCloud: boolean
}

const OFFLINE_MESSAGE = 'You appear to be offline. Cloud Gemini needs an internet connection. If this browser supports on-device AI and the local model is already downloaded, requests may still run on your device. Check your connection and retry.'

function isOnline(): boolean {
  try {
    return typeof navigator === 'undefined' || navigator.onLine !== false
  } catch {
    return true
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return ''
}

function errorName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error && typeof (error as { name: unknown }).name === 'string') {
    return (error as { name: string }).name
  }
  return ''
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code: unknown }).code === 'string') {
    return (error as { code: string }).code
  }
  return ''
}

function httpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const data = (error as { customErrorData?: { status?: number } }).customErrorData
  if (data && typeof data.status === 'number') return data.status
  const status = (error as { status?: number }).status
  if (typeof status === 'number') return status
  return undefined
}

function errorDetailsText(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ''
  const data = (error as { customErrorData?: { errorDetails?: unknown } }).customErrorData
  try {
    return JSON.stringify(data?.errorDetails ?? '').toLowerCase()
  } catch {
    return ''
  }
}

export function mapAssistantError(error: unknown): MappedAssistantError {
  const message = errorMessage(error)
  const lower = message.toLowerCase()
  const name = errorName(error).toLowerCase()
  const code = errorCode(error)
  const status = httpStatus(error)
  const details = errorDetailsText(error)

  // Explicit app-check signals.
  if (
    name.includes('appcheck') ||
    code.toLowerCase().includes('appcheck') || code.toLowerCase().includes('app-check') ||
    lower.includes('app check') || lower.includes('app-check') || lower.includes('appcheck') ||
    details.includes('app_check') || details.includes('appcheck') || details.includes('app check') ||
    details.includes('app-check') || details.includes('appcheck/')
  ) {
    return {
      kind: 'app-check',
      title: 'App Check verification failed',
      message: 'Firebase App Check rejected this request. The app could not verify its integrity. This is not something you can fix by retrying; the app may need App Check configuration. Try again, or contact the app maintainer.',
      retryable: true,
      requiresCloud: true,
    }
  }

  // Aborted.
  if (name === 'aborterror' || lower.includes('aborted')) {
    return { kind: 'unknown', title: 'Request stopped', message: 'The request was stopped. You can retry.', retryable: true, requiresCloud: false }
  }

  // On-device specific signals (Chrome Prompt API DOMExceptions + Firebase AIError codes).
  // Checked before offline handling: on-device inference does not require internet.
  if (code === 'api-not-enabled' && (lower.includes('languagemodel') || lower.includes('local') || lower.includes('on-device') || lower.includes('on device'))) {
    return { kind: 'local-unsupported', title: 'On-device AI unavailable', message: 'This browser does not expose Chrome’s on-device model. On-device AI requires a supported Chrome version and device. Cloud AI is unaffected.', retryable: true, requiresCloud: true }
  }
  if (name === 'notsupportederror' || lower.includes('notsupportederror')) {
    return { kind: 'local-unsupported', title: 'Unsupported capability', message: 'This request needs a capability the on-device model does not support. It may require cloud inference.', retryable: false, requiresCloud: true }
  }
  if (name === 'notfounderror' || lower.includes('language model is not available') || lower.includes('model is not available') || lower.includes('model not available')) {
    return { kind: 'local-unavailable', title: 'On-device model unavailable', message: 'The on-device model is not available on this device. Cloud AI still works; you can also try setting up the on-device model.', retryable: true, requiresCloud: true }
  }
  if (name === 'notallowederror' || lower.includes('user activation') || lower.includes('user gesture') || lower.includes('user interaction') || lower.includes('requires a user')) {
    return { kind: 'local-init', title: 'On-device setup needs your action', message: 'Setting up the on-device model must start from your action. Tap “Set up on-device AI” to begin; cloud AI keeps working meanwhile.', retryable: true, requiresCloud: false }
  }
  if (lower.includes('initializ') || lower.includes('could not create') || lower.includes('failed to create') || lower.includes('download failed') || lower.includes('download error')) {
    return { kind: 'local-init', title: 'On-device model setup failed', message: 'The on-device model could not be initialized or downloaded. Check available storage and connection, then try again. Cloud AI still works.', retryable: true, requiresCloud: true }
  }
  if (name === 'invalidstateerror' || lower.includes('downloading') || lower.includes('download in progress') || lower.includes('still downloading') || lower.includes('not ready')) {
    return { kind: 'local-downloading', title: 'On-device model still downloading', message: 'The on-device model is still downloading. You can keep using cloud AI; retry local inference once the download finishes.', retryable: true, requiresCloud: true }
  }
  if (name === 'quotaexceedederror' || (lower.includes('quota') && (lower.includes('device') || lower.includes('local') || lower.includes('nano') || lower.includes('on-device'))) || lower.includes('insufficient') || lower.includes('not enough memory') || lower.includes('out of memory') || lower.includes('resources')) {
    return { kind: 'local-resources', title: 'Insufficient on-device resources', message: 'This device does not have enough free storage, memory, or GPU resources for the on-device model. Cloud AI still works.', retryable: true, requiresCloud: true }
  }
  if (lower.includes('languagemodel') || lower.includes('on-device') || lower.includes('on device') || lower.includes('chrome ai') || lower.includes('nano')) {
    return { kind: 'local-error', title: 'On-device inference failed', message: 'The on-device model could not answer this request. Cloud AI still works; you can retry.', retryable: true, requiresCloud: true }
  }

  // Offline / no internet.
  if (!isOnline() || name === 'typeerror' && lower.includes('fetch') || lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network error') || lower.includes('err_internet_disconnected') || lower.includes('offline')) {
    return { kind: 'offline', title: 'No internet connection', message: OFFLINE_MESSAGE, retryable: true, requiresCloud: false }
  }

  // Firebase AI Logic cloud errors.
  const aiCode = code
  if (aiCode === 'fetch-error' || aiCode === 'error' || aiCode === 'request-error' || aiCode === 'response-error') {
    if (status === 429 || lower.includes('429') || lower.includes('rate limit') || lower.includes('quota') || lower.includes('resource_exhausted') || lower.includes('resource exhausted')) {
      return { kind: 'cloud-quota', title: 'Rate limit or quota reached', message: 'Cloud Gemini is rate-limiting requests or the quota is exhausted. Wait a moment and retry. If this keeps happening, check your Firebase AI Logic quota and billing in the Firebase Console.', retryable: true, requiresCloud: true }
    }
    if (status === 401 || status === 403 || lower.includes('unauthenticated') || lower.includes('permission') || lower.includes('unauthorized') || lower.includes('forbidden') || lower.includes('sign in')) {
      return { kind: 'cloud-auth', title: 'Authentication or permission error', message: 'Cloud inference could not authenticate or is not permitted. Make sure you are signed in and that Firebase AI Logic is enabled for this project.', retryable: true, requiresCloud: true }
    }
    if (status === 400 || status === 404 || lower.includes('not found') || lower.includes('unsupported') || lower.includes('invalid')) {
      return { kind: 'cloud-model', title: 'Cloud model error', message: 'The cloud model could not process this request. If it persists, the selected model may not support something in the request.', retryable: true, requiresCloud: true }
    }
    return { kind: 'cloud-fetch', title: 'Cloud request failed', message: 'The cloud AI request failed. Check your connection and retry.', retryable: true, requiresCloud: true }
  }
  if (aiCode === 'api-not-enabled') {
    return { kind: 'cloud-auth', title: 'Firebase AI Logic not enabled', message: 'Firebase AI Logic does not appear to be enabled for this Firebase project. Enable it in the Firebase Console.', retryable: true, requiresCloud: true }
  }
  if (aiCode === 'no-api-key' || aiCode === 'no-app-id' || aiCode === 'no-project-id' || aiCode === 'no-model') {
    return { kind: 'cloud-auth', title: 'Firebase configuration problem', message: 'Firebase AI Logic is missing required configuration. Check the app’s Firebase setup.', retryable: false, requiresCloud: true }
  }
  if (aiCode === 'unsupported') {
    return { kind: 'unsupported-capability', title: 'Unsupported capability', message: 'This request needs a capability that is not supported here. It may require cloud inference.', retryable: false, requiresCloud: true }
  }
  if (aiCode === 'invalid-content') {
    return { kind: 'cloud-model', title: 'Invalid request', message: 'The request content could not be processed. Try rephrasing.', retryable: true, requiresCloud: true }
  }

  // Empty / blocked responses from our own checks.
  if (errorCode(error) === 'empty-response' || lower.includes('blocked') || lower.includes('empty response')) {
    return { kind: 'cloud-model', title: 'No answer generated', message: message || 'The model did not return an answer. Try rephrasing your question.', retryable: true, requiresCloud: false }
  }

  // Firebase configuration problem (do not echo configuration details).
  if (lower.includes('firebase is unavailable') || lower.includes('firebase configuration') || aiCode === 'failed-precondition') {
    return { kind: 'cloud-auth', title: 'Firebase configuration problem', message: 'Firebase AI Logic is not available. Check the app’s Firebase configuration.', retryable: false, requiresCloud: true }
  }

  // Generic Firebase error codes.
  if (code.startsWith('auth/') || lower.includes('authentication')) {
    return { kind: 'cloud-auth', title: 'Authentication or permission error', message: 'You may need to sign in again.', retryable: true, requiresCloud: true }
  }

  if (lower.includes('network') || lower.includes('fetch') || lower.includes('timeout') || lower.includes('timed out')) {
    return { kind: 'cloud-fetch', title: 'Cloud request failed', message: 'The cloud AI request failed. Check your connection and retry.', retryable: true, requiresCloud: true }
  }

  return {
    kind: 'unknown',
    title: 'Something went wrong',
    message: 'The assistant could not complete your request. Please try again.',
    retryable: true,
    requiresCloud: false,
  }
}
