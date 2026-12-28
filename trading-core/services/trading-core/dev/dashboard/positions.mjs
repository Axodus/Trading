// Shared read-only projection of the Core's recorded simulation snapshots.
export async function readPositionSnapshots(client) {
  const result=await client.query(`SELECT DISTINCT ON (owner_id,provider_id) snapshot
    FROM trading_positions WHERE provider_id='simulation' AND owner_id IN ('simulation','dev-sim-user','dev-paper')
    ORDER BY owner_id,provider_id,captured_at DESC`);
  const rows=[];
  for(const record of result.rows){
    const snapshot=typeof record.snapshot==='string'?JSON.parse(record.snapshot):record.snapshot;
    if(!Array.isArray(snapshot?.positions)) throw Error('POSITION_SNAPSHOT_INVALID');
    for(const position of snapshot.positions) if(position.side!=='flat' && Number(position.quantity)!==0)
      rows.push({market:position.market,side:position.side,quantity:position.quantity,capturedAt:snapshot.capturedAt});
  }
  return rows;
}

// Preview only: no migrations, provider, or execution initialization.
export async function openPreviewPositionReader() {
  if(process.env.AXODUS_DASHBOARD_DB_READS!=='1') return null;
  const {createRequire}=await import('node:module');
  const {Pool}=createRequire(import.meta.url)('pg');
  const {TRADING_DB_HOST:host,TRADING_DB_PORT:port,TRADING_DB_NAME:database,
    TRADING_DB_USER:user,TRADING_DB_PASSWORD:password}=process.env;
  if(process.env.TRADING_ENV!=='local' || !host || !port || !database || !user || !password)
    throw Error('READ_ONLY_DATABASE_CONFIG_REQUIRED');
  const pool=new Pool({host,port:Number(port),database,user,password,max:1,
    connectionTimeoutMillis:3000,query_timeout:5000,options:'-c default_transaction_read_only=on'});
  return {read:()=>readPositionSnapshots(pool),close:()=>pool.end()};
}
