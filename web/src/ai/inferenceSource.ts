/**
 * Inference-source reporting.
 *
 * Firebase AI Logic reports, per response, whether inference actually happened
 * in the cloud or on-device via `EnhancedGenerateContentResponse.inferenceSource`
 * (`InferenceSource.IN_CLOUD` = `"in_cloud"`, `InferenceSource.ON_DEVICE` =
 * `"on_device"` in Firebase JS SDK v13.4.0). We display exactly what the SDK
 * reports and never infer the source from the selected inference mode.
 */

export type InferenceSourceKind = 'in_cloud' | 'on_device' | 'unknown'

export const INFERENCE_SOURCE = {
  IN_CLOUD: 'in_cloud',
  ON_DEVICE: 'on_device',
} as const

/** Normalize whatever Firebase AI Logic reports into a known kind. */
export function resolveInferenceSource(raw: unknown): InferenceSourceKind {
  if (raw === INFERENCE_SOURCE.IN_CLOUD || raw === 'IN_CLOUD' || raw === 'in-cloud' || raw === 'cloud') return 'in_cloud'
  if (raw === INFERENCE_SOURCE.ON_DEVICE || raw === 'ON_DEVICE' || raw === 'on-device' || raw === 'local') return 'on_device'
  return 'unknown'
}

export interface InferenceSourceDisplay {
  kind: InferenceSourceKind
  label: string
  shortLabel: string
  description: string
  tone: 'lime' | 'blue' | 'amber' | 'soft'
}

/** Human-readable, honest presentation of the actual inference source. */
export function inferenceSourceDisplay(kind: InferenceSourceKind): InferenceSourceDisplay {
  switch (kind) {
    case 'in_cloud':
      return {
        kind,
        label: 'Generated in the cloud',
        shortLabel: 'Cloud',
        description: 'Answered in the cloud through Firebase AI Logic.',
        tone: 'blue',
      }
    case 'on_device':
      return {
        kind,
        label: 'Generated on your device',
        shortLabel: 'On-device',
        description: 'Answered locally by Chrome’s on-device model. On-device inference is single-turn and has a smaller context limit.',
        tone: 'lime',
      }
    default:
      return {
        kind: 'unknown',
        label: 'Inference source not reported',
        shortLabel: 'Unknown',
        description: 'Firebase AI Logic did not report an inference source for this response.',
        tone: 'soft',
      }
  }
}
