// The "new chat" model picker (GET /api/models, Hermes' `model.options` of this backend's profile): the
// rows it lists and the value it keeps. "default" sends no model, so the gateway's own default applies;
// every other value is one provider/model pair. Pure, so node --test covers it (test/models.test.ts).
import type { ModelChoice, ModelOptions } from '@shared/types'

export const DEFAULT_MODEL = 'default'

export const encodeChoice = (choice: ModelChoice) => JSON.stringify([choice.provider, choice.model])

/** The pair to send with the new chat, or nothing for the default (and for anything that is no pair). */
export function decodeChoice(value: string): ModelChoice | undefined {
  if (value === DEFAULT_MODEL) return undefined
  try {
    const [provider, model] = JSON.parse(value) as unknown[]
    return typeof provider === 'string' && typeof model === 'string' && provider && model ? { provider, model } : undefined
  } catch { return undefined }
}

export type PickerRow =
  | { kind: 'default'; value: string; current: string | null }
  | { kind: 'provider'; name: string }
  | { kind: 'model'; value: string; model: string; provider: string; limited: boolean; until: string | null }

/**
 * Default first, then the models grouped by provider (a provider heading only when there are several).
 * Rate-limited models stay in the list so it is complete, marked with the time they free up (null =
 * unknown) and not pickable.
 */
export function pickerRows(options: ModelOptions): PickerRow[] {
  const rows: PickerRow[] = [{ kind: 'default', value: DEFAULT_MODEL, current: options.current?.model || null }]
  const grouped = options.providers.length > 1
  for (const p of options.providers) {
    if (grouped) rows.push({ kind: 'provider', name: p.name || p.slug })
    for (const model of p.models) {
      const limited = !!p.limited && model in p.limited
      rows.push({ kind: 'model', value: encodeChoice({ provider: p.slug, model }), model, provider: p.slug, limited, until: limited ? p.limited![model] ?? null : null })
    }
  }
  return rows
}

/** Options worth a picker: at least one provider with models (else the dialog stays as it was). */
export const usableOptions = (options: ModelOptions | null | undefined): ModelOptions | null => (options?.providers?.length ? options : null)
