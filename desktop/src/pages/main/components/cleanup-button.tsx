/**
 * Cam's build: "Clean up" in the transcript toolbar, shown only when Settings → AI → Clean up
 * transcripts is on. Sends the text (never the audio) to the AI connection; every line keeps its
 * timestamps. The lines from before are saved beside the project as before-cleanup.json, and the
 * toast that reports the result can put them back.
 */
import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { WandSparkles } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { openSettingsSection } from '~/lib/app'
import { CLEANUP_SETTING_KEY, cleanupSegments } from '~/lib/ai'
import { usePersisted } from '~/lib/config-store'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from '../hooks/use-transcribe-queue'
import { useSession } from '../session'

export default function CleanupButton({ job }: { job: Job | null }) {
	const [enabled] = usePersisted<boolean>(CLEANUP_SETTING_KEY, false)
	const { queue } = useSession()
	const { ai } = usePreferenceProvider()
	const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

	if (!enabled || !job) return null
	const ready = job.status === 'done' && job.segments.length > 0

	const run = async () => {
		const { connection } = ai
		if (connection.platform === 'claude' && !connection.claudeApiKey.trim()) {
			toast.error('Add a Claude API key in Settings → AI to clean up transcripts')
			openSettingsSection('ai')
			return
		}
		const before = job.segments
		setProgress({ done: 0, total: 1 })
		try {
			const result = await cleanupSegments(before, connection, {
				title: job.name,
				onProgress: (done, total) => setProgress({ done, total }),
			})
			if (result.changed === 0) {
				toast('Nothing needed cleaning up')
				return
			}
			if (job.savedPath) {
				const backup = await pathApi.join(await pathApi.dirname(job.savedPath), 'before-cleanup.json')
				await fs.writeTextFile(backup, JSON.stringify({ segments: before }, null, 2)).catch((error) => {
					console.warn('could not save the lines from before the cleanup:', error)
				})
			}
			queue.setSegments(job.id, result.segments)
			const partial = result.failedBatches > 0 ? ` (${result.failedBatches} part${result.failedBatches > 1 ? 's' : ''} failed and kept the original)` : ''
			toast.success(`Cleaned up ${result.changed} of ${before.length} lines${partial}`, {
				duration: 15_000,
				action: { label: 'Undo', onClick: () => queue.setSegments(job.id, before) },
			})
		} catch (error) {
			toast.error(`Clean up failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`)
		} finally {
			setProgress(null)
		}
	}

	const busy = progress !== null
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					onClick={() => void run()}
					disabled={!ready || busy}
					className="rounded-full px-3 text-[13px] font-medium">
					{busy ? <Spinner className="h-3.5 w-3.5" /> : <WandSparkles className="h-3.5 w-3.5" />}
					{busy ? `Cleaning up ${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` : 'Clean up'}
				</Button>
			</TooltipTrigger>
			<TooltipContent>Fix misheard words and punctuation with AI. Timestamps stay.</TooltipContent>
		</Tooltip>
	)
}
