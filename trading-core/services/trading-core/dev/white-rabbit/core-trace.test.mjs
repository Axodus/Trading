import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {frame} from './core-fixture.mjs';
const iso=n=>new Date(1800000000000+n).toISOString();

function run(frames) {let r=spawnSync(process.execPath,[fileURLToPath(new URL('./core-trace.mjs',import.meta.url))],{input:JSON.stringify({schemaVersion:1,frames}),encoding:'utf8'});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout).results;}
test('entrypoint produces candidates and vetoes without execution',()=>{
 for(const side of ['LONG','SHORT']) {const f=frame(side), result=run([f,f,{...f,sentinel:{...f.sentinel,trigger:'MANUAL'}},{...f,m15:{...f.m15,close:100}},{...f,compass:{...f.compass,profile:'GENERIC'}},{...f,sentinel:{...f.sentinel,evaluatedCount:0}},{...f,evaluatedAt:iso(300000)}]); assert.deepEqual(result.map(x=>x.reason),['M1_EMA5_TOUCH_CONFIRMED','DUPLICATE_M5','SENTINEL_INVALID_OR_STALE','M15_INVALID_OR_NEUTRAL','COMPASS_ENVELOPE_INVALID','SENTINEL_INVALID_OR_STALE','COMPASS_ENVELOPE_INVALID']);assert.ok(result.every(x=>!x.entryAllowed));console.log(JSON.stringify({side,results:result.map(x=>({decision:x.decision,reason:x.reason}))}));}
});
