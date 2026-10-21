import { clientBundle } from '../tsdown.client.ts'

export default clientBundle(
  '@deepseek-ai/dsh-client-ui-membership',
  ['lib/types/index.js'],
  { hostPhase: true },
)
