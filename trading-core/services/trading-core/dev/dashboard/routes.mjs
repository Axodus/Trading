import {readFile} from 'node:fs/promises';

const files = new Map([
  ['/dashboard','index.html'], ['/dashboard/','index.html'],
  ['/dashboard/app.js','app.js'], ['/dashboard/styles.css','styles.css'],
  ['/dashboard/assets/tokens.css','assets/tokens.css'], ['/dashboard/assets/favicon.png','assets/favicon.png'],
]);
const types = {html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',png:'image/png'};

// The position reader is supplied by the Core. Never infer positions from qualification.
export function createDashboardRoutes({qualification, getPositions = null}) {
  return async function dashboardRoute(request, response) {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (!files.has(path) && path !== '/dashboard/data') return false;
    response.setHeader('cache-control','no-store');
    response.setHeader('x-content-type-options','nosniff');
    response.setHeader('content-security-policy',"default-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'");
    if (request.method !== 'GET') {
      response.writeHead(405,{allow:'GET'}); response.end(); return true;
    }
    if (path === '/dashboard/data') {
      const [q,p] = await Promise.allSettled([
        Promise.resolve().then(()=>qualification.refresh()),
        getPositions ? Promise.resolve().then(getPositions) : Promise.reject(Error('POSITION_READER_UNAVAILABLE')),
      ]);
      const data = {
        receivedAt:new Date().toISOString(), entryAllowed:false,
        qualification:q.status==='fulfilled' ? q.value : {status:qualification.status(),rows:[],symbols:[],entryAllowed:false},
        positions:p.status==='fulfilled' ? {status:'QUERY_OK',rows:p.value} : {status:'UNAVAILABLE',rows:null},
      };
      response.writeHead(200,{'content-type':'application/json; charset=utf-8'});
      response.end(JSON.stringify(data)); return true;
    }
    const file = files.get(path);
    try {
      const content = await readFile(new URL(file,import.meta.url));
      response.writeHead(200,{'content-type':types[file.split('.').pop()]}); response.end(content);
    } catch { response.writeHead(503); response.end(); }
    return true;
  };
}
