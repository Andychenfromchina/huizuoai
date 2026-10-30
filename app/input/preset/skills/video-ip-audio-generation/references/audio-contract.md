# Audio job contract

```json
{
  "schema_version": "video-ip-audio.v1",
  "job_id": "20260817-topic-voice-v1",
  "version": "V1",
  "prompt_path": "voiceover-prompt.txt",
  "reference_audio": [
    {
      "path": "reference.wav",
      "sha256": "<64 lowercase hex>"
    }
  ],
  "settings": {
    "format": "wav",
    "sample_rate_hz": 48000,
    "enable_word_timestamps": true,
    "target_lufs": -16,
    "true_peak_db": -1,
    "duration_limit_seconds": 120
  },
  "outputs": {
    "audio": "output/voiceover.wav",
    "timestamps": "output/voiceover-timestamps.json",
    "request_summary": "output/voiceover-request.json",
    "result_report": "output/voiceover-result.json"
  }
}
```

R69 (UR-12, UR-16): the job carries no consent record, budget or approval flag; an older job that still has `rights_confirmed`, `consent_reference` or `cost` is read and those fields are ignored.

Paths are relative to the job file and every output must live under the explicit trusted root. Existing outputs are blocked. Prompt text and serialized job data are scanned for credential-like strings. The preset never reads RTF/key files; the external executor may only receive a credential through its process environment.

After generation, require a human listening result, complete decode, actual sample rate, duration, loudness/peak report, output SHA-256 and sentence-level ASR comparison. Word timestamps are an intermediate artifact and must be converted to the editing subtitle schema before burn-in.
