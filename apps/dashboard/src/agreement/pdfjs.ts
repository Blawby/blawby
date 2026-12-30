import { getDocument } from 'pdfjs-dist'
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.min.mjs'

// The worker runs on the main thread: a worker file's address is a bundler detail that differs between hosts.
;(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = { WorkerMessageHandler }

export { getDocument }
