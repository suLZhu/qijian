// v1 server-record envelopes formerly carried only scheduled-task rows.
// Keep the endpoint and its envelope so old complete backups still restore their
// separate state, memory, credentials and attachments, without restoring timers.
export function exportRecordBackup() {
  return {version:1,tables:{scheduled_tasks:[]}}
}
export function restoreRecordBackup(_db,backup) {
  const tables=backup?.tables
  if(backup?.version!==1 || !tables || typeof tables!=='object' || Array.isArray(tables)
    || Object.keys(tables).some(key=>key!=='scheduled_tasks')
    || (Object.hasOwn(tables,'scheduled_tasks')&&!Array.isArray(tables.scheduled_tasks)))
    throw new Error('服务器记录备份格式无效')
  return 0
}
