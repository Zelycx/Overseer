/**
 * On-device model status for Chrome's Prompt API as surfaced through Firebase
 * AI Logic hybrid inference.
 *
 * Firebase AI Logic uses Chrome's `window.LanguageModel` provider. This module
 * only READS availability for a status indicator; it never performs inference.
 * All generation goes through Firebase AI Logic (`PREFER_IN_CLOUD`), never raw
 * Prompt API calls. The exact on-device model version is chosen by Chrome and
 * is not exposed by the supported integration; this code does not claim any
 * specific Gemini Nano version.
 */

export type OnDeviceAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable'

export type LocalModelStatus =
  | 'checking'
  | 'unsupported'   // browser/platform cannot run on-device AI
  | 'unavailable'   // provider exists but model not usable on this device
  | 'downloadable'  // model can be downloaded (requires user activation)
  | 'downloading'   // model download in progress
  | 'ready'         // model available
  | 'error'         // status check failed
  | 'unknown'

/** Minimal subset of Chrome's `LanguageModel` static used for availability checks. */
export interface LanguageModelProviderLike {
  availability: (options?: unknown) => Promise<string>
}

export function normalizeAvailability(raw: unknown): OnDeviceAvailability {
  if (raw === 'available') return 'available'
  if (raw === 'downloadable') return 'downloadable'
  if (raw === 'downloading') return 'downloading'
  return 'unavailable'
}

export function availabilityToStatus(raw: OnDeviceAvailability): LocalModelStatus {
  switch (raw) {
    case 'available': return 'ready'
    case 'downloadable': return 'downloadable'
    case 'downloading': return 'downloading'
    default: return 'unavailable'
  }
}

/** Locate Chrome's Prompt API provider without assuming its presence. */
export function getLanguageModelProvider(globalObj: unknown = globalThis): LanguageModelProviderLike | undefined {
  if (typeof globalObj !== 'object' || globalObj === null) return undefined
  const provider = (globalObj as { LanguageModel?: LanguageModelProviderLike }).LanguageModel
  if (!provider || typeof provider.availability !== 'function') return undefined
  return provider
}

export const ON_DEVICE_AVAILABILITY_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
}

/**
 * Read current on-device availability. Never throws; unsupported environments
 * resolve to `unsupported`, check failures to `error`.
 */
export async function readLocalModelStatus(
  provider: LanguageModelProviderLike | undefined,
  options: unknown = ON_DEVICE_AVAILABILITY_OPTIONS,
): Promise<LocalModelStatus> {
  if (!provider) return 'unsupported'
  try {
    const availability = await provider.availability(options)
    return availabilityToStatus(normalizeAvailability(availability))
  } catch {
    return 'error'
  }
}

export interface LocalModelStatusDisplay {
  label: string
  description: string
  tone: 'lime' | 'blue' | 'amber' | 'soft'
}

export function localModelStatusDisplay(status: LocalModelStatus, downloadProgress: number | null): LocalModelStatusDisplay {
  switch (status) {
    case 'ready':
      return { label: 'On-device model ready', description: 'Chrome’s on-device model is available as a fallback when cloud inference is unavailable.', tone: 'lime' }
    case 'downloadable':
      return { label: 'On-device model downloadable', description: 'The on-device model can be downloaded. Cloud AI works meanwhile.', tone: 'blue' }
    case 'downloading':
      return {
        label: downloadProgress !== null ? `On-device model downloading ${Math.round(downloadProgress * 100)}%` : 'On-device model downloading',
        description: 'The on-device model is downloading. Cloud AI keeps working; local inference activates when ready.',
        tone: 'amber',
      }
    case 'unsupported':
      return { label: 'On-device AI unsupported', description: 'This browser/device cannot run Chrome’s on-device model. Cloud AI still works.', tone: 'soft' }
    case 'unavailable':
      return { label: 'On-device model unavailable', description: 'The on-device model is not available right now. Cloud AI still works.', tone: 'soft' }
    case 'checking':
      return { label: 'Checking on-device model…', description: '', tone: 'soft' }
    case 'error':
      return { label: 'On-device status unknown', description: 'Could not check on-device availability. Cloud AI still works.', tone: 'soft' }
    default:
      return { label: 'On-device model not set up', description: 'You can set up Chrome’s on-device model for offline fallback.', tone: 'soft' }
  }
}
