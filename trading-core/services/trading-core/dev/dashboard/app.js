const pages={overview:'Overview',strategies:'Strategies',positions:'Positions'};
const main=document.querySelector('main'), nav=document.querySelector('#navigation');
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined&&text!==null)n.textContent=String(text);if(cls)n.className=cls;return n;};
const page=()=>Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):'overview';
let data=null, failure=false, selected=null;
const badge=(text,tone='info')=>el('span',text,'badge '+tone);
function panel(title,sub){const p=el('section',null,'panel');const h=el('div',null,'panel-head');const v=el('div');v.append(el('h2',title),el('p',sub,'sub'));h.append(v);p.append(h);return p;}
function empty(p,message){p.append(el('p',message,'empty'));}
function fields(p,entries){const dl=el('dl');for(const [k,v] of entries){const d=el('div');d.append(el('dt',k),el('dd',v??'Unavailable'));dl.append(d);}p.append(dl);}
function table(p,heads,rows){const wrap=el('div',null,'table-wrap'),t=el('table'),head=el('thead'),hr=el('tr'),body=el('tbody');
for(const h of heads){const th=el('th',h);th.scope='col';hr.append(th);}head.append(hr);for(const values of rows){const tr=el('tr');for(const v of values)tr.append(el('td',v??'Unavailable'));body.append(tr);}t.append(head,body);wrap.append(t);p.append(wrap);}
function strategySummary(q){
 const grid=el('div',null,'grid strategy-summary');
 const catalog=panel('Strategy portfolio','White Rabbit');
 const selected=el('p','MicroTrend Scalper V1 · Selected','strategy-choice');catalog.append(selected);
 const detail=panel('MicroTrend Scalper V1','Short-term directional strategy · White Rabbit');
 detail.append(el('p','Looks for an M1 EMA5 touch after higher timeframes confirm direction. Entry requires current evidence, available price and risk approval.','sub'));
 fields(detail,[['M15 context',q?.sentinel?.closeAt],['M5 qualification',q?.compass?.asOfAt],['Contract',q?.compass?.contractVersion]]);
 grid.append(catalog,detail);return grid;
}
function render(){
 const current=page();nav.replaceChildren();
 for(const [key,label] of Object.entries(pages)){const a=el('a',label);a.href='#'+key;if(key===current)a.setAttribute('aria-current','page');nav.append(a);}
 document.querySelector('#breadcrumb').textContent=pages[current];main.replaceChildren();
 const head=el('div',null,'head'),title=el('div');title.append(el('p','TRADING WORKSPACE','eyebrow'),el('h1',pages[current]),el('p','White Rabbit · operational intelligence','sub'));head.append(title);main.append(head);
 const notice=el('div',null,'notice');notice.append(badge('ENTRY DISABLED','warning'),el('span','Read-only DEV · M15 selection / M5 qualification'));main.append(notice);
 const q=data?.qualification,rows=q?.rows??[];
 if(current==='positions'){
   const p=panel('Open positions','Independent Core position state');
   if(data.positions?.status!=='QUERY_OK')empty(p,'Position source unavailable. No position count inferred.');
   else if(!data.positions.rows.length)empty(p,'Position query succeeded. No open positions in recorded snapshots.');
   else table(p,['Market','Side','Quantity','Captured UTC'],data.positions.rows.map(x=>[x.market,x.side,x.quantity,x.capturedAt]));
   main.append(p);return;
 }
 if(failure||!q){const p=panel('Source status','No current response');empty(p,'Unavailable — no current evidence.');main.append(p);return;}
 const p=panel('Compass M5 qualifications','White Rabbit · '+q.status);
 if(!rows.length)empty(p,q.status==='EMPTY'?'No qualified candidates in this snapshot.':'Qualification evidence unavailable or invalid.');
 else table(p,['Symbol','Side','M15','M5','Admission','Evidence'],rows.map(r=>[r.symbol,r.side,r.directionM15,r.temperatureM5,r.admission,r.evidenceStatus]));
 const evidence=panel('Evidence provenance','Current response from the Core read model');
 fields(evidence,[['Sentinel profile',q.sentinel?.profile],['M15 close UTC',q.sentinel?.closeAt],['Published UTC',q.sentinel?.availableAt],
 ['Valid until UTC',q.sentinel?.validUntil],['Compass profile',q.compass?.profile],['Contract',q.compass?.contractVersion],
 ['M5 as of UTC',q.compass?.asOfAt],['Core received UTC',q.receivedAt],['Dashboard received UTC',data.receivedAt]]);
 if(current==='strategies'){main.append(strategySummary(q),p,evidence);return;}
 const metrics=el('div',null,'grid metrics');
 for(const [label,value,sub] of [['Qualification',q.status,'Core read model'],['Qualified',['QUALIFIED','EMPTY'].includes(q.status)?q.symbols.length:'Unavailable','HOT / ADMITTED'],['Open positions',data.positions?.status==='QUERY_OK'?data.positions.rows.length:'Unavailable','Recorded snapshot'],['Entry gate','CLOSED','No execution authority']]){
  const m=el('section',null,'panel metric');m.append(el('p',label,'metric-title'),el('strong',value),el('p',sub,'sub'));metrics.append(m);
 }
 main.append(metrics);const grid=el('div',null,'grid dashboard-grid');grid.append(p,evidence);main.append(grid);
}
async function refresh(){try{const r=await fetch('/dashboard/data',{cache:'no-store'});if(!r.ok)throw Error();data=await r.json();failure=false;}catch{data=null;failure=true;}render();}
window.addEventListener('hashchange',render);render();void refresh();setInterval(refresh,5000);
