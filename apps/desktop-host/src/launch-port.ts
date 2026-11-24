/** Preserve the production port unless an explicit isolated launch selects another. */
export function desktopHostPort(environment: NodeJS.ProcessEnv = process.env): string {
  const configured = environment.DSH_DESKTOP_HOST_PORT
  if (configured === undefined) return '19387'
  if (!/^[0-9]{1,5}$/u.test(configured)) throw new Error('desktop host: DSH_DESKTOP_HOST_PORT must be an integer from 1 through 65535')
  const port = Number(configured)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new Error('desktop host: DSH_DESKTOP_HOST_PORT must be an integer from 1 through 65535')
  return String(port)
}
