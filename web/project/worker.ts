import { matchProject, readProject, saveProject, type Source, type ProjectState, type SavedProject } from './format.ts'

export type Save = { kind: 'save'; state: ProjectState; sources: Source[]; hashes: Map<string, string> }
export type Open = { kind: 'open'; blob: Blob; sources: Source[] }
export type Stored = { blob: Blob; hashes: Map<string, string> }

async function run(job: Open | Save): Promise<Stored | SavedProject> {
  if (job.kind === 'save') {
    return { blob: await saveProject(job.state, job.sources, job.hashes), hashes: job.hashes }
  }
  const project = await readProject(job.blob)
  await matchProject(project, job.sources)
  return project
}

self.onmessage = ({ data }: MessageEvent<Open | Save>) => {
  void run(data).then(result => self.postMessage({ result }), e =>
    self.postMessage({ error: e instanceof Error ? e.message : String(e) }))
}
