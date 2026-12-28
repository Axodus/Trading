import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {protectionReady} from './protection.mjs';

export const SESSION_MS=10800000;
export const WARMUP_MS=60000;
const owned=new WeakMap();

// All Trading publishers take this exclusive directory lock. The rename
// exposes a single-link file; never replace an existing session.
export function publishStart(directory,runId,startAt,authorityEnd){
  if(!/^[a-z0-9-]{8,64}$/.test(runId)||!Number.isSafeInteger(startAt)||
      !Number.isSafeInteger(authorityEnd)||startAt+SESSION_MS>authorityEnd)throw Error('START_SCOPE');
  const session={schemaVersion:1,runId,startAt,expiresAt:startAt+SESSION_MS};
  const tmp=path.join(directory,'.start-'+randomUUID());
  const dest=path.join(directory,'start.json');
  const lock=path.join(directory,'.start-publish');
  fs.mkdirSync(lock,0o700);
  try{
    if(fs.existsSync(dest))throw Object.assign(Error('START_EXISTS'),{code:'EEXIST'});
    const fd=fs.openSync(tmp,'wx',0o640);
    try{fs.fchmodSync(fd,0o640);fs.writeFileSync(fd,JSON.stringify(session));fs.fsyncSync(fd);}
    finally{fs.closeSync(fd);}
    fs.renameSync(tmp,dest);
    owned.set(session,{dest,stat:fs.lstatSync(dest)});
  }finally{
    if(fs.existsSync(tmp))fs.unlinkSync(tmp);
    fs.rmdirSync(lock);
  }
  return session;
}

// Only revoke the exact inode published by this process, before paper starts.
export function revokeStart(session){
  const item=owned.get(session);
  if(!item)return false;
  const lock=path.join(path.dirname(item.dest),'.start-publish');
  fs.mkdirSync(lock,0o700);
  try{
    const stat=fs.lstatSync(item.dest);
    if(!stat.isFile()||stat.dev!==item.stat.dev||stat.ino!==item.stat.ino||
        stat.nlink!==1||fs.readFileSync(item.dest,'utf8')!==JSON.stringify(session))return false;
    fs.unlinkSync(item.dest);
    owned.delete(session);
    return true;
  }finally{fs.rmdirSync(lock);}
}

export function validFirstPacket(packet,now,joined){
  const {startAt,at}=packet;
  return Number.isSafeInteger(startAt)&&Number.isSafeInteger(at)&&startAt<=at&&
    Number.isSafeInteger(joined)&&joined<=at+4000&&
    (packet.adoptedStart===true ? at-startAt<7200000 :
      startAt>=joined-WARMUP_MS&&at-startAt<=WARMUP_MS)&&at<=now&&now-at<=4000;
}

export function sessionConfirmed(health,session){
  const s=health?.session;
  return health?.status==='READY' && health.execution==='DISABLED' &&
    s?.schemaVersion===1 && s.runId===session.runId && s.startAt===session.startAt &&
    s.expiresAt===session.expiresAt && health.expiresAt===new Date(session.expiresAt).toISOString();
}

export function readStart(directory,runId,authorityEnd,now){
  const fd=fs.openSync(path.join(directory,'start.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const st=fs.fstatSync(fd);
    if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o777)!==0o640||st.size>1024)
      throw Error('START_UNTRUSTED');
    const s=JSON.parse(fs.readFileSync(fd,'utf8'));
    if(Object.keys(s).length!==4||s.schemaVersion!==1||s.runId!==runId||
      !Number.isSafeInteger(s.startAt)||s.startAt>now||now>=s.startAt+7200000||
      s.expiresAt!==s.startAt+SESSION_MS||s.expiresAt>authorityEnd)throw Error('START_SCOPE');
    return s;
  }finally{fs.closeSync(fd);}
}

// Reservation is an independent producer acknowledgement, not a zero-weight lease.
export function reservationConfirmed(health,session,packet,symbol){
  const ack=packet?.priority;
  return sessionConfirmed(health,session)&&health.m1==='AVAILABLE'&&
    packet?.runId===session.runId&&packet.at>=session.startAt&&packet.at<session.expiresAt&&
    Number.isInteger(ack?.reservedWeight)&&ack.reservedWeight>0&&
    Date.parse(ack.expiresAt)<=session.expiresAt&&protectionReady(packet,[],symbol);
}

export function pendingProofMatches(directory,runId,symbol,now){
  try{
    const fd=fs.openSync(path.join(directory,'request.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{
      const st=fs.fstatSync(fd);
      if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o022)||st.size>4096)return false;
      const r=JSON.parse(fs.readFileSync(fd,'utf8'));
      return r.schemaVersion===1&&r.runId===runId&&Number.isSafeInteger(r.at)&&
        r.at<=now&&now-r.at<60000&&Array.isArray(r.pending)&&r.pending.includes(symbol);
    }finally{fs.closeSync(fd);}
  }catch{return false;}
}
