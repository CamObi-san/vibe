import { describe, expect, it, vi } from 'vitest'

const ask = vi.fn()
vi.mock('./client', () => ({ createClient: () => ({ ask }) }))

const { cleanupSegments, parseNumberedLines } = await import('./cleanup')
const { DEFAULT_AI } = await import('./config')

const seg = (i: number, text: string) => ({ start: i, stop: i + 1, text, speaker: 0, words: [{ start: i, stop: i + 1, text }] })

describe('transcript cleanup', () => {
	it('reads numbered lines and ignores anything else', () => {
		const lines = parseNumberedLines('Sure!\n[0] Hello there.\n  [2]  Bye.\nnot a line')
		expect([...lines]).toEqual([
			[0, 'Hello there.'],
			[2, 'Bye.'],
		])
	})

	it('keeps timings and speakers, drops word timings only on changed lines, keeps lines it did not get back', async () => {
		ask.mockResolvedValueOnce('[0] So the chord moves.\n[1] keep me')
		const input = [seg(0, ' so the cord um moves'), seg(1, ' keep me'), seg(2, ' missing line')]
		const result = await cleanupSegments(input, DEFAULT_AI.connection)
		expect(result.changed).toBe(1)
		expect(result.segments[0]).toEqual({ start: 0, stop: 1, text: ' So the chord moves.', speaker: 0 })
		expect(result.segments[1]).toBe(input[1])
		expect(result.segments[2]).toBe(input[2])
	})

	it('keeps a failed batch as it was and reports it; throws when every batch fails', async () => {
		const input = Array.from({ length: 70 }, (_, i) => seg(i, `line ${i}`))
		ask.mockRejectedValueOnce(new Error('rate limited')).mockResolvedValueOnce('[60] Line sixty.')
		const partial = await cleanupSegments(input, DEFAULT_AI.connection)
		expect(partial.failedBatches).toBe(1)
		expect(partial.changed).toBe(1)
		expect(partial.segments[0]).toBe(input[0])

		ask.mockRejectedValue(new Error('401 invalid x-api-key'))
		await expect(cleanupSegments(input.slice(0, 5), DEFAULT_AI.connection)).rejects.toThrow('401')
	})
})
