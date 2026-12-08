/** Public disk preflight messages used by the Host and client. */
export const mediaDiskPathMessages: Readonly<Record<string, string>> = {
  'storage.disk.ENOENT': '磁盘检查所需的目录不存在。',
  'storage.disk.ENOTDIR': '磁盘检查路径中有一项不是目录。',
  'storage.disk.EACCES': '没有权限读取磁盘检查所需的目录。',
  'storage.disk.EPERM': '没有权限读取磁盘检查所需的目录。',
}
