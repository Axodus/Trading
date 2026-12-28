import assert from 'node:assert/strict';
import {createTrace} from './core-trace.mjs';
import {frame} from './core-fixture.mjs';
import {replay} from './replay.mjs';
import {ExecutionOrchestrator, RiskGateway, TradingEventBus, createExecutionAuthorityContext,
  EXECUTION_ORDER_SUBMIT_ACTION, executionOrderResource} from '/app/dist/services/trading-core/trading-core/services/trading-core/src/index.js';

// Only the Core veto path is exposed. No provider or execution implementation is registered.
const bus=new TradingEventBus();
const denyProvider={get(){throw Error('PROVIDER_ACCESS_FORBIDDEN');}};
const allowFixture={authorize:async()=>({approved:true})};
const core=new ExecutionOrchestrator({providers:denyProvider,productGate:allowFixture,
  governanceGuard:allowFixture,riskGateway:new RiskGateway(false),eventBus:bus});
const candidate=createTrace()(frame());
assert.equal(candidate.decision,'CANDIDATE_ONLY');
const id='fixture-core-candidate', providerId='offline-disabled', market=candidate.symbol;
const intent={id,correlationId:id,context:{executionDomain:'user',tenantId:'fixture-tenant',
  principalRef:'fixture-principal',providerId,strategyId:'white-rabbit.microtrend-scalper'},
  request:{requestId:id,providerId,market,side:'buy',orderType:'market',quantity:'1'},
  authorityContext:createExecutionAuthorityContext({executionIntentId:id,tenantId:'fixture-tenant',
    principalRef:'fixture-principal',action:EXECUTION_ORDER_SUBMIT_ACTION,
    resource:executionOrderResource(providerId,market),requestedAt:frame().evaluatedAt})};
let rejection;
try {await core.execute(intent);assert.fail('unexpected execution');} catch(error) {rejection=error;}
assert.equal(rejection.code,'RISK_REJECTED');
const risk=bus.list().find(event=>event.type==='RISK_CHECK_REJECTED');
assert.deepEqual(risk.payload.violations,['Risk approval required before provider execution']);

// A local position fixture can produce an exit intent without a Compass input.
const C=1800000000000, iso=n=>new Date(C+n).toISOString();
const result=replay({scenario:'B1',schemaVersion:1,strategyId:'white-rabbit.microtrend-scalper',revision:'1.0.0-dev',
  frames:[{symbol:'TESTUSDT',side:'LONG',openPositionId:'fixture-position',evaluatedAt:iso(100),
    m15:{closeAt:iso(0),availableAt:iso(50),expiresAt:iso(900000),close:99,ema9:100}}]});
assert.equal(result.results[0].exitIntent.reason,'M15_INVALIDATED');
console.log(JSON.stringify({mode:'SYNTHETIC_DEV',candidate:candidate.reason,coreCode:rejection.code,
  coreRiskViolations:risk.payload.violations,providerCalls:0,entryAllowed:false,
  positionFixtureExit:result.results[0].exitIntent.reason,execution:'DISABLED'}));
