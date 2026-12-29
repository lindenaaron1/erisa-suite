// The only file of this folder that differs between the programs that use it.
export const product = {
  name: 'erisa-suite',
  title: 'ERISA Suite',
  port: 4610,
  repository: 'https://github.com/lindenaaron1/erisa-suite',
  /** Closing the window while data is loading keeps the program running as a small icon. */
  staysWhileBusy: true,
  /** 'server': the server makes the backup file. 'folder': the whole database is copied. */
  backup: 'server' as 'server' | 'folder',
  /** What in the data folder belongs to the database and goes wherever it goes: nothing in this program. */
  withDatabase: [] as string[],
  /** What a backup holds, said to the person when it is ready. */
  backupHolds: 'It holds what you entered: your plan, lists, notes and settings. It does not hold your Tiingo key or the public fund data, which can be loaded again.',
  /** Settings of the database for a normal computer. */
  database: { shared_buffers: '512MB', work_mem: '32MB', maintenance_work_mem: '256MB', max_wal_size: '4GB', checkpoint_timeout: '15min', effective_cache_size: '3GB', random_page_cost: '1.1' } as Record<string, string>,
}
