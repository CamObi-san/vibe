/**
 * Cam's build: clean up a finished transcript with the AI connection.
 *
 * Lines go out numbered and come back numbered, so every line keeps its own start, stop and
 * speaker. A line the model leaves out, or a batch that fails, keeps its original text. Only the
 * text is sent, never the audio.
 */
import type { Segment } from '~/lib/transcript'
import { createClient } from './client'
import type { AiConnection } from './config'

/** The switch in Settings → AI. Its own key, so the shared `ai` settings keep upstream's shape. */
export const CLEANUP_SETTING_KEY = 'cam.transcriptCleanup'

const LINES_PER_BATCH = 60
const PARALLEL_BATCHES = 3
/** Earlier lines sent along as context only, so names and topics carry across batches. */
const CONTEXT_LINES = 8

function cleanupPrompt(title: string, context: string[], numbered: string[]) {
	return `You are cleaning up an automatic speech-to-text transcript${title ? ` titled "${title}"` : ''}.

Fix, in the original language:
- words the recognizer misheard, using the topic and context (names, technical and musical terms)
- punctuation and capitalization
- filler sounds (um, uh) and accidental stutters or repeated words

Do not summarize, rephrase, translate, shorten or add anything. Keep the speaker's own wording.
Return every numbered line below, in order, as "[number] text", one per line, and nothing else.
Never merge, split, drop or renumber lines. If a line needs no change, return it as is.
${context.length ? `\nEarlier lines, for context only (do not return these):\n"""\n${context.join('\n')}\n"""\n` : ''}
Lines to clean up:
"""
${numbered.join('\n')}
"""`
}

export function parseNumberedLines(reply: string): Map<number, string> {
	const lines = new Map<number, string>()
	for (const raw of reply.split('\n')) {
		const match = /^\s*\[(\d+)\]\s?(.*)$/.exec(raw)
		if (match) lines.set(Number(match[1]), match[2].trim())
	}
	return lines
}

export interface CleanupResult {
	segments: Segment[]
	changed: number
	failedBatches: number
}

export async function cleanupSegments(
	segments: Segment[],
	connection: AiConnection,
	options: { title?: string; onProgress?: (done: number, total: number) => void } = {},
): Promise<CleanupResult> {
	const client = createClient(connection)
	const batches: number[][] = []
	for (let start = 0; start < segments.length; start += LINES_PER_BATCH) {
		batches.push(Array.from({ length: Math.min(LINES_PER_BATCH, segments.length - start) }, (_, i) => start + i))
	}
	const cleaned = new Map<number, string>()
	let done = 0
	let failedBatches = 0
	let firstError: unknown
	options.onProgress?.(0, batches.length)

	const runBatch = async (indexes: number[]) => {
		const first = indexes[0]
		const context = segments.slice(Math.max(0, first - CONTEXT_LINES), first).map((segment) => segment.text.trim())
		const numbered = indexes.map((index) => `[${index}] ${segments[index].text.trim()}`)
		try {
			const reply = await client.ask(cleanupPrompt(options.title ?? '', context, numbered), { effort: 'low' })
			for (const [index, text] of parseNumberedLines(reply)) {
				if (indexes.includes(index) && text) cleaned.set(index, text)
			}
		} catch (error) {
			failedBatches += 1
			firstError ??= error
		} finally {
			done += 1
			options.onProgress?.(done, batches.length)
		}
	}

	let next = 0
	await Promise.all(
		Array.from({ length: Math.min(PARALLEL_BATCHES, batches.length) }, async () => {
			while (next < batches.length) await runBatch(batches[next++])
		}),
	)
	// Nothing came back at all: report why instead of a silent "0 lines changed".
	if (failedBatches === batches.length && batches.length > 0) throw firstError

	let changed = 0
	const result = segments.map((segment, index) => {
		const text = cleaned.get(index)
		if (text === undefined || text === segment.text.trim()) return segment
		changed += 1
		// Word timings belong to the old words; an edited line drops them, as a hand edit does.
		const { words: _words, ...rest } = segment
		return { ...rest, text: segment.text.startsWith(' ') ? ` ${text}` : text }
	})
	return { segments: result, changed, failedBatches }
}
