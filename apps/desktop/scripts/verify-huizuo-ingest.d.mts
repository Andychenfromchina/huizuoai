interface IngestFilePin {
  path: string
  sha256: string
  bytes: number
}

interface IngestRolePin extends IngestFilePin {
  role: string
}

export interface HuizuoIngestBinding {
  runtime: {
    ffmpeg: IngestFilePin
    ffprobe: IngestFilePin
    bundledPython: IngestFilePin
  }
  implementation: {
    sha256: string
    files: IngestRolePin[]
  }
}

/** Expand the shipped profile binding without verifying its role or byte pins. */
export function readHuizuoIngestBinding(entryRoot: string, templatePath: string): Promise<HuizuoIngestBinding>

/** Validate every fixed role and physical byte pin without executing any role. */
export function verifyHuizuoIngestClosure(entryRoot: string, templatePath: string): Promise<{
  roleCount: number
  implementationSha256: string
}>
