// Regression suite for the calculation and import logic in dashboard.html.
//
// Every case here corresponds to a bug that reached production. Run with:
//   node --test tests/
//
// Two kinds of check:
//   • behavioural — the function is extracted and actually run
//   • guard       — the function's source is asserted to still contain a
//                   specific safety condition. Used where the code is welded to
//                   the DOM or Supabase and cannot be run headless; it cannot
//                   prove the behaviour, only that the guard was not deleted.
import { test, describe } from 'node:test';
import './personal-lab.test.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { load, extractFunction, extractConst, SOURCE, loadFlexParseXML } from './harness.mjs';
import { _flexImportInner, rowToTrade as sharedRowToTrade } from '../supabase/functions/_shared/flex-import.mjs';

const flexParseXML = loadFlexParseXML();

test('market history requests time out, clear their timer and remain retryable',async()=>{
 let timers=0,cleared=0,aborted=false;
 const ctx={Map,Date,AbortController,SUPABASE_URL:'https://test.invalid',_getToken:async()=>'mock-token',
  setTimeout(callback,ms){assert.equal(ms,15000);timers++;queueMicrotask(callback);return 1;},clearTimeout(){cleared++;},
  fetch:async(url,options)=>{
   if(!options.signal)return {ok:false};
   return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>{aborted=true;reject(new Error('aborted'));},{once:true}));
  }
 };
 vm.createContext(ctx);vm.runInContext(extractConst('_pivotBarsCache'),ctx);vm.runInContext('async '+extractFunction('_fetchPivotBars'),ctx);
 assert.equal(await ctx._fetchPivotBars('TEST'),null);assert.equal(aborted,true);assert.equal(timers,1);assert.equal(cleared,1);
 assert.equal(await ctx._fetchPivotBars('TEST'),null);assert.equal(timers,2);
});

describe('entry setup suggestion', () => {
  test('planned missed-entry charts need no exit and never create an exit marker',()=>{
    const ctx={tradeSnapshotEligible:()=>false};vm.createContext(ctx);vm.runInContext(extractFunction('tradeSnapshotData'),ctx);
    const tr={type:'stock',symbol:'AAPL',entryDate:'2026-10-12',entryPrice:100};
    const bars=[{t:Date.parse('2026-10-12T13:30:00Z')/1000,o:99,h:105,l:95,c:101,v:100}];
    const data=ctx.tradeSnapshotData(tr,bars,true);assert.equal(data.exit,null);assert.equal(data.entry.price,100);
    assert.equal(ctx.tradeSnapshotData(tr,bars),null);
  });
  test('trade labels separate overlapping price annotations without moving execution tips',()=>{
    const {tradeSnapshotLabelPositions:place}=load('tradeSnapshotLabelPositions');
    const points=[{x:200,y:150,width:110},{x:202,y:105,width:110}];
    const labels=place(points,880,1);
    assert.ok(labels[0].y<labels[1].y-16);
    assert.ok(labels[0].y<points[0].y);assert.ok(labels[1].y>points[1].y);
    assert.equal(points[0].y,150);assert.equal(points[1].y,105);
    const edge=place([{x:1,y:100,width:100},{x:879,y:200,width:100}],880,1);
    assert.ok(edge[0].x>=54);assert.ok(edge[1].x<=826);
  });
  test('trade chart never shifts an execution onto a neighboring daily bar',()=>{
    const ctx={tradeSnapshotEligible:()=>true};vm.createContext(ctx);vm.runInContext(extractFunction('tradeSnapshotData'),ctx);
    const tr={type:'stock',entryDate:'2026-10-12',closeDate:'2026-10-14',entryPrice:101,exitPrice:103};
    const bars=[12,13,14,15].map(day=>({t:Date.parse('2026-10-'+day)/1000,o:100,h:105,l:95,c:102,v:100}));
    const data=ctx.tradeSnapshotData(tr,bars);
    assert.equal(data.entry.time,tr.entryDate);assert.equal(data.entry.price,101);assert.equal(data.exit.price,103);
    assert.equal(ctx.tradeSnapshotData(tr,bars.filter((b,i)=>i!==0)),null);
    assert.equal(ctx.tradeSnapshotData(tr,bars.filter((b,i)=>i!==2)),null);
    assert.equal(ctx.tradeSnapshotData({...tr,entryPrice:Infinity},bars),null);
    assert.equal(ctx.tradeSnapshotData(tr,[...bars,null]),null);
    assert.equal(ctx.tradeSnapshotData(tr,bars.map((b,i)=>i?b:{...b,l:999})),null);
    assert.equal(ctx.tradeSnapshotData(tr,[...bars,{...bars[0],c:104}]),null);
    const sameDay=ctx.tradeSnapshotData({...tr,closeDate:tr.entryDate,ls:'S'},bars);
    assert.equal(sameDay.short,true);assert.equal(sameDay.entry.time,sameDay.exit.time);
    assert.equal(ctx.tradeSnapshotData({...tr,entryDate:'2026-02-30'},bars),null);
    const partial=ctx.tradeSnapshotData({...tr,t:[{shares:1,price:102}]},bars);
    assert.equal(partial.partialExitsOmitted,true);
    assert.equal(partial.priceBasisMismatch,false);
    assert.equal(ctx.tradeSnapshotData({...tr,entryPrice:500},bars).priceBasisMismatch,true);
  });
  test('structural review uses confirmed pre-entry swings and abstains without enough evidence',()=>{
    const {tradeBaseStructure:review}=load('tradeBaseStructure');
    const start=Date.parse('2026-01-01')/1000;
    const prices=[100,102,105,103,99,95,97,100,104,102,100,99,100,102,104,103,102,101,102,103,104,103,102,103,104,104];
    const bars=prices.map((c,i)=>({t:start+i*86400,o:c,h:c+.2,l:c-.2,c,v:i<21?1000:400}));
    const trade={entryDate:'2026-01-27',entryPrice:105,ls:'L'};
    const result=review(trade,bars);
    assert.equal(result.status,'candidate');assert.equal(result.contractions.length,3);
    assert.ok(result.contractions[0]>result.contractions[1]);assert.ok(result.contractions[1]>result.contractions[2]);
    assert.equal(result.volume,'drying');assert.equal(result.pivot,104.2);
    assert.equal(result.risingLows,true);
    assert.equal(result.average21.direction,'rising');
    assert.equal(result.average21.above,true);
    assert.ok(Math.abs(result.average21.value-prices.slice(-21).reduce((a,b)=>a+b,0)/21)<1e-10);
    assert.equal(review(trade,bars.slice(-25)).average21.direction,'unknown');
    assert.deepEqual(review(trade,[...bars,{t:start+26*86400,o:1,h:900,l:1,c:2,v:99999}]),result);
    assert.deepEqual(review(trade,[...bars].reverse()),result);
    assert.equal(review(trade,bars.slice(-10)).status,'unknown');
    assert.equal(review({...trade,ls:'S'},bars).status,'unknown');
    assert.equal(review(trade,[...bars,bars[10]]).status,'unknown');
    assert.equal(review(trade,bars.map(b=>({...b,v:undefined}))).volume,'unknown');
    assert.notEqual(review(trade,bars.map((b,i)=>({...b,o:90+i,h:90.2+i,l:89.8+i,c:90+i}))).status,'candidate');
    const falling=review(trade,bars.map((b,i)=>({...b,o:120-i,h:120.2-i,l:119.8-i,c:120-i})));
    assert.equal(falling.average21.direction,'falling');assert.equal(falling.average21.above,false);
    assert.equal(falling.risingLows,null);
  });
  test('entry coaching is conditional on documented setup and evidence, never profit or loss',()=>{
    const {tradeEntryCoach:coach}=load('tradeEntryCoach');
    const trade={setupType:'vcp',exitPrice:1};
    const result={status:'unmatched',reason:'distance',distancePct:-1};
    assert.match(coach(result,trade,true).why,/אם תכננת/);
    assert.match(coach(result,trade,true).next,/מכוונת/);
    assert.deepEqual(coach(result,trade,true),coach(result,{...trade,exitPrice:1000},true));
    assert.equal(coach(result,{setupType:'pullback'},true),null);
    assert.equal(coach({status:'unknown'},trade,true),null);
    assert.match(coach({...result,distancePct:5},trade,false).why,/same stop/);
    assert.match(coach({status:'possible'},trade,true).why,/אין כאן אישור/);
    for(const reason of ['wide','shape'])assert.match(coach({status:'unmatched',reason},trade,true).why,/לא שולל/);
  });
  const analyze = (...args) => load(['tradeSetupSuggestion']).tradeSetupSuggestion(...args);
  const entryDate = '2026-03-15';
  const bars = Array.from({length:40}, (_,i)=>({t:Date.parse('2026-02-01')/1000+i*86400,o:96+Math.sin(i),h:100,l:94,c:97+Math.sin(i*.5),v:1000}));
  test('returns auditable reference prices and directional explanations without declaring a mistake',()=>{
    const c=load('tradeSetupSuggestion','tradeSetupExplanation');
    for(const [price,direction] of [[95,'מתחת'],[106,'מעל']]){
      const result=c.tradeSetupSuggestion({entryDate,entryPrice:price},bars);
      assert.equal(result.referenceHigh,100);assert.equal(result.entryPrice,price);
      const explanation=c.tradeSetupExplanation(result,true);
      assert.match(explanation,new RegExp(direction));assert.match(explanation,/100/);
      assert.match(explanation,/נקודת פריצה מאומתת/);assert.doesNotMatch(explanation,/עשית טעות|חרגת מהכללים שלך/);
    }
    assert.match(c.tradeSetupExplanation({status:'unknown',reason:'data'},true),/לא ניתן לקבוע/);
  });
  test('suggests a possible breakout using only pre-entry data', () => {
    const trade={entryDate,entryPrice:101,ls:'L'};
    const result=analyze(trade,bars);
    assert.equal(result.status,'possible');assert.equal(result.setup,'breakout');
    assert.deepEqual(analyze(trade,[...bars,{t:Date.parse(entryDate)/1000,h:500,l:1,c:3,o:2}]),result);
  });
  test('does not infer VCP, shorts, stale history or missing prices', () => {
    assert.equal(analyze({entryDate,entryPrice:101,ls:'S'},bars).status,'unknown');
    assert.equal(analyze({entryDate,entryPrice:101},bars.slice(0,10)).status,'unknown');
    assert.equal(analyze({entryDate:'2026-06-01',entryPrice:101},bars).status,'unknown');
    assert.equal(analyze({entryDate,entryPrice:0},bars).status,'unknown');
    assert.equal(analyze({entryDate,entryPrice:110},bars).status,'unmatched');
  });
  test('rejects corrupt recent candles instead of silently replacing them with older history', () => {
    const corrupt=bars.map(b=>({...b}));corrupt.at(-2).l=200;
    assert.equal(analyze({entryDate,entryPrice:101},corrupt).status,'unknown');
    assert.equal(analyze(null,bars).status,'unknown');
    assert.equal(analyze({entryDate,entryPrice:101},[...bars,null]).status,'unknown');
  });
  test('does not call an uninterrupted advance or a repeated frozen feed a base', () => {
    const trend=bars.map((b,i)=>({...b,o:83+i*.4,c:83.2+i*.4,h:83.5+i*.4,l:82.8+i*.4}));
    assert.equal(analyze({entryDate,entryPrice:100},trend).status,'unmatched');
    const frozen=bars.map(b=>({...b,o:96,h:100,l:94,c:97}));
    assert.equal(analyze({entryDate,entryPrice:101},frozen).status,'unknown');
  });
  test('is independent of ordering and future outcomes and does not mutate the feed', () => {
    const input=bars.map(b=>({...b})),before=JSON.stringify(input);
    const expected=analyze({entryDate,entryPrice:101},input);
    assert.deepEqual(analyze({entryDate,entryPrice:101},[...input].reverse()),expected);
    for(const price of [1,50,200,10000]) assert.deepEqual(analyze({entryDate,entryPrice:101},[...input,{t:Date.parse('2026-03-16')/1000,o:price,h:price*2,l:price*.5,c:price}]),expected);
    assert.equal(JSON.stringify(input),before);
  });
  test('does not classify an entry exactly at the threshold as beyond it', () => {
    const result=analyze({entryDate,entryPrice:103},bars);
    assert.equal(result.status,'possible');assert.equal(result.distancePct,3);
    const tiny=bars.map(b=>({...b,o:b.o*.000001,h:b.h*.000001,l:b.l*.000001,c:b.c*.000001}));
    const scaled=analyze({entryDate,entryPrice:103*.000001},tiny);
    assert.equal(scaled.status,'possible');assert.equal(scaled.distancePct,3);
  });
});

describe('broker imports — account boundaries and execution deduplication', () => {
  test('IBKR report requests share briefly, retry failures and refresh after expiry or account change', async () => {
    let clock = 1000, calls = 0, fail = true;
    const ctx = { _currentUser: { id: 'A' }, _flexCacheRowPromise: null, _flexCacheRowPromiseUser: null, _flexCacheRowFetchedAt: 0,
      Date: { now: () => clock },
      _sb: { from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => {
        calls++; return fail ? { error: new Error('offline') } : { data: { xml: '<test/>' }, error: null };
      } }) },
    };
    vm.createContext(ctx); vm.runInContext(extractFunction('_fetchFlexCacheRow'), ctx);
    await assert.rejects(ctx._fetchFlexCacheRow(), /offline/);
    fail = false;
    const request = ctx._fetchFlexCacheRow();
    assert.equal(ctx._fetchFlexCacheRow(), request); await request;
    assert.equal(calls, 2);
    clock += 60001; await ctx._fetchFlexCacheRow(); assert.equal(calls, 3);
    ctx._currentUser = { id: 'B' }; await ctx._fetchFlexCacheRow(); assert.equal(calls, 4);
  });
  test('an old confirmation report cannot claim the broker is up to date', async () => {
    let successes = 0;
    const ctx = { _currentUser: { id: 'A' },
      _fetchFlexCacheRow: async () => ({ xml_confirm: '<test/>', confirm_fetched_at: '2020-01-01T00:00:00Z', confirm_imported_at: '2020-01-01T00:00:00Z' }),
      _flexMarkSync: () => successes++, _setBrokerBadge() {}, flexSetStatus() {},
    };
    vm.createContext(ctx); vm.runInContext('async ' + extractFunction('_flexImportFromCache'), ctx);
    assert.equal(await ctx._flexImportFromCache(), false); assert.equal(successes, 0);
  });
  test('IBKR acknowledges only the fetched report and reuses that acknowledgement locally', async () => {
    const fetched = new Date(Date.now() - 60000).toISOString();
    const row = { xml: '<test/>', fetched_at: fetched, imported_at: null };
    let imports = 0, stamp;
    const ctx = { _currentUser: { id: 'A' }, _fetchFlexCacheRow: async () => row,
      flexParseXML: () => [], _flexImport: async () => { imports++; return { imported: 0, updated: 0, insertFailed: 0, updateFailed: 0 }; },
      _sb: { from: () => ({ update: value => { stamp = value; return { eq: async () => ({ error: null }) }; } }) },
      _flexMarkSync() {}, _setBrokerBadge() {}, flexSetStatus() {},
    };
    vm.createContext(ctx); vm.runInContext('async ' + extractFunction('_flexImportFromCache'), ctx);
    await ctx._flexImportFromCache();
    assert.equal(stamp.imported_at, fetched);
    await ctx._flexImportFromCache();
    assert.equal(imports, 1);
  });
  test('changing account while saving credentials stops the remaining Bybit secret write', async () => {
    let writes = 0;
    const ctx = { _currentUser: { id: 'A' }, document: { getElementById: () => ({ value: 'test-only' }) },
      _sb: { rpc: async () => { writes++; ctx._currentUser = { id: 'B' }; return { error: null }; } },
    };
    vm.createContext(ctx); vm.runInContext('async ' + extractFunction('bybitSave'), ctx);
    await ctx.bybitSave(); assert.equal(writes, 1);
  });
  test('an IBKR update failure leaves the cached statement eligible for retry', async () => {
    let stamps = 0;
    const states = [];
    const ctx = { _currentUser: { id: 'A' },
      _fetchFlexCacheRow: async () => ({ xml: '<test/>', fetched_at: new Date().toISOString(), imported_at: null }),
      flexParseXML: () => [], _flexImport: async () => ({ imported: 0, updated: 0, insertFailed: 0, updateFailed: 1 }),
      _sb: { from: () => { stamps++; throw Error('must not stamp failed import'); } },
      _setBrokerBadge: (_broker, state) => states.push(state), flexSetStatus() {},
    };
    vm.createContext(ctx); vm.runInContext('async ' + extractFunction('_flexImportFromCache'), ctx);
    assert.equal(await ctx._flexImportFromCache(), true);
    assert.equal(stamps, 0); assert.deepEqual(states, ['error']);
  });
  test('a late Bybit response after changing account cannot import or preview trades', async () => {
    for (const name of ['_autoBybitSync', 'bybitSync']) {
      let writes = 0, previews = 0;
      const ctx = { _currentUser: { id: 'A' }, _dbLoaded: true, _userSettings: { bybit_api_key: true },
        SUPABASE_URL: 'https://example.test', _getToken: async () => 'mock',
        localStorage: { getItem: () => null }, _setBrokerBadge() {}, bybitSetStatus() {},
        document: { getElementById: () => ({ innerHTML: '', disabled: false }) },
        _sb: { from() { writes++; throw Error('unexpected write'); } },
        bybitRenderPreview() { previews++; },
        fetch: async () => ({ ok: true, json: async () => {
          ctx._currentUser = { id: 'B' }; return { trades: [{ symbol: 'BTC' }] };
        } }),
      };
      vm.createContext(ctx); vm.runInContext('async ' + extractFunction(name), ctx);
      await ctx[name]();
      assert.equal(writes, 0); assert.equal(previews, 0);
    }
  });
  test('separate Bybit close executions sharing an entry are kept separately', async () => {
    const ctx = { _currentUser: { id: 'A' }, db: { crypto: [{ bybit_id: 'close-1', symbol: 'BTC', entryDate: '2026-10-01', entryPrice: 70000, shares: 1 }] } };
    vm.createContext(ctx); vm.runInContext('async ' + extractFunction('_bybitExisting'), ctx);
    const t = { bybit_id: 'close-2', symbol: 'BTC' };
    assert.equal(await ctx._bybitExisting(t, 'BTC||2026-10-01||70000000||1000'), false);
    assert.equal(await ctx._bybitExisting({ bybit_id: 'close-1' }, ''), true);
  });
  test('IBKR stops remaining inserts when its original account changes', async () => {
    let active = true, writes = 0, dedupes = 0;
    const ctx = { db: { stocks: [], crypto: [] }, _currentUser: { id: 'A' },
      isCurrent: () => active, _isDeletedImport: () => false, _tradeToRow: t => t, _rowToTrade: t => t,
      _dedupeTrades: async () => { dedupes++; },
      _sb: { from: () => ({ insert(row) {
        writes++; assert.equal(row.user_id, 'A');
        return { select: () => ({ single: async () => { active = false; return { data: row, error: null }; } }) };
      } }) },
    };
    const trades = ['AAPL', 'MSFT'].map(symbol => ({ type: 'stock', symbol, ls: 'L', entryDate: '2026-10-01', entryPrice: 100, shares: 1, ibkr_id: symbol }));
    await assert.rejects(_flexImportInner(trades, ctx), /session changed/);
    assert.equal(writes, 1); assert.equal(dedupes, 0); assert.equal(ctx.db.stocks.length, 0);
  });
});

describe('investment saves — atomic RPC and session boundaries', () => {
  function fixture(reply = async () => ({ data: { updated_at: 'new', holdings: [{ id: 'holding', position: 0 }] }, error: null })) {
    const calls = [], notices = [];
    const status = { dataset: {}, textContent: '' }, retry = { hidden: true };
    const ctx = {
      _currentUser: { id: 'user-A' }, _invActivePortfolioId: 'portfolio-A', _invReloadGen: 0,
      _invUpdatedAt: 'old', _invData: null, _invCurrency: '$',
      _invPortfolios: [{ id: 'portfolio-A' }, { id: 'portfolio-B' }],
      _invSaveTimer: null, _invSaveTotalTimer: null, _invSaveChain: Promise.resolve(),
      _invSaveState: 'idle', _invSaveRevision: 0, _invSavedRevision: 0, _invPendingWrites: 0,
      crypto: { randomUUID: () => 'holding' }, clearTimeout, setTimeout, structuredClone,
      document: { getElementById: id => id === 'inv-save-status' ? status : id === 'inv-save-retry' ? retry : null },
      _rtSuppress() {}, invGetCurrency: () => '$', invTargetsPayload: () => ({}),
      invStripBlank: hs => (hs || []).filter(h => h.symbol || h.entryShares || h.entryPrice),
      invRenderRows() {}, _reportClientError() {},
      toast: (...args) => notices.push(args), invInit: async () => { ctx.reloads++; }, reloads: 0,
      _closeAllDDs() {}, sessionStorage: { setItem() {} }, _INV_ACTIVE_PORTFOLIO_KEY: () => 'active',
      invGetCurrentData: () => ctx._invData,
      _sb: { rpc: async (name, params) => { calls.push({ name, params }); return reply(params); } },
    };
    vm.createContext(ctx);
    for (const name of ['invSetSaveState','invMarkDirty','invHasUnsavedChanges','invSaveData','_invSaveWrite','_invResetSession','invSwitchPortfolio','invLockRow']) {
      const src = extractFunction(name);
      vm.runInContext((['_invSaveWrite','invSwitchPortfolio','invLockRow'].includes(name) ? 'async ' : '') + src, ctx);
    }
    return { ctx, calls, notices, status, retry };
  }
  const payload = () => ({ portfolioTotal: '100', holdings: [{ id: 'holding', symbol: 'AAPL', entryShares: 2, entryPrice: 10 }] });
  test('one RPC persists the document, holdings and deletion set for the captured portfolio', async () => {
    const {ctx,calls}=fixture();
    assert.equal(await ctx._invSaveWrite(payload(),null,0),true);
    assert.equal(calls.length,1);
    assert.equal(calls[0].name,'save_investment_portfolio');
    assert.equal(calls[0].params.p_portfolio_id,'portfolio-A');
    assert.equal(calls[0].params.p_expected_updated_at,'old');
    assert.equal(calls[0].params.p_holdings[0].entry_shares,2);
    assert.equal(ctx._invUpdatedAt,'new');
  });
  test('switch during the RPC cannot apply the response to the next portfolio', async () => {
    const {ctx,calls}=fixture(async()=>{
      ctx._invActivePortfolioId='portfolio-B';ctx._invReloadGen++;
      return {data:{updated_at:'stamp-A'},error:null};
    });
    assert.equal(await ctx._invSaveWrite(payload(),null,0),false);
    assert.equal(calls[0].params.p_portfolio_id,'portfolio-A');
    assert.equal(ctx._invUpdatedAt,'old');
  });
  test('sign-out during a request cannot apply its response to the next account', async () => {
    const {ctx}=fixture(async()=>{
      ctx._invResetSession();ctx._currentUser={id:'user-B'};ctx._invActivePortfolioId='portfolio-B';
      return {data:{updated_at:'stamp-A'},error:null};
    });
    assert.equal(await ctx._invSaveWrite(payload(),null,0),false);
    assert.equal(ctx._invUpdatedAt,null);
  });
  test('failed atomic save retains edits, shows failure and offers retry', async () => {
    const {ctx,status,retry}=fixture(async()=>({data:null,error:{message:'offline'}}));
    const data=payload();
    assert.equal(await ctx.invSaveData(data),false);
    assert.equal(ctx._invData,data);
    assert.equal(status.dataset.state,'error');
    assert.equal(retry.hidden,false);
    assert.equal(ctx.invHasUnsavedChanges(),true);
  });
  test('successful save clears the unload warning only after the server acknowledges it', async () => {
    let release;const gate=new Promise(r=>{release=r;});
    const {ctx,status}=fixture(()=>gate);
    const saving=ctx.invSaveData(payload());
    assert.equal(status.dataset.state,'saving');assert.equal(ctx.invHasUnsavedChanges(),true);
    release({data:{updated_at:'new'},error:null});
    assert.equal(await saving,true);
    assert.equal(status.dataset.state,'saved');assert.equal(ctx.invHasUnsavedChanges(),false);
  });
  test('older acknowledgement leaves newer unsaved input marked pending', async () => {
    let release;const gate=new Promise(r=>{release=r;});
    const {ctx,status}=fixture(()=>gate);
    const saving=ctx.invSaveData(payload());ctx.invMarkDirty();
    release({data:{updated_at:'new'},error:null});await saving;
    assert.equal(status.dataset.state,'pending');assert.equal(ctx.invHasUnsavedChanges(),true);
  });
  test('queued snapshots use the previous acknowledgement stamp and preserve submitted values', async () => {
    const {ctx,calls}=fixture();
    const first=payload();const a=ctx.invSaveData(first);first.portfolioTotal='999';
    const b=ctx.invSaveData(payload());
    await Promise.all([a,b]);
    assert.equal(calls[0].params.p_portfolio_total,100);
    assert.equal(calls[1].params.p_expected_updated_at,'new');
    assert.equal(ctx.invHasUnsavedChanges(),false);
  });
  test('unexpected network rejection is a failed save, never an unhandled rejection', async () => {
    const {ctx,status}=fixture(async()=>{throw Error('disconnected');});
    assert.equal(await ctx.invSaveData(payload()),false);
    assert.equal(status.dataset.state,'error');assert.equal(ctx._invPendingWrites,0);
  });
  test('remote conflict cancels obsolete queued writes and reloads', async () => {
    const {ctx,calls,status}=fixture(async()=>({data:null,error:{code:'PT409',message:'conflict'}}));
    const a=ctx.invSaveData(payload()), b=ctx.invSaveData(payload());
    assert.deepEqual(await Promise.all([a,b]),[false,false]);
    assert.equal(calls.length,1);assert.equal(ctx.reloads,1);
    assert.equal(ctx._invPendingWrites,0);assert.equal(status.dataset.state,'error');
  });
  test('account change during conflict reload cannot show the old error in the new session', async () => {
    const {ctx,status}=fixture(async()=>({data:null,error:{code:'PT409'}}));
    ctx.invInit=async()=>{ctx._invResetSession();ctx._currentUser={id:'user-B'};};
    assert.equal(await ctx.invSaveData(payload()),false);
    assert.equal(status.dataset.state,'idle');
  });
  test('session reset cancels queued writes and timers and clears prior portfolio state', async () => {
    const {ctx,calls}=fixture();let fired=false;
    ctx._invSaveTimer=setTimeout(()=>{fired=true;},0);ctx._invSaveTotalTimer=setTimeout(()=>{fired=true;},0);
    ctx._invResetSession();ctx._currentUser={id:'user-B'};
    assert.equal(await ctx._invSaveWrite(payload(),null,0),false);
    await new Promise(r=>setTimeout(r,10));assert.equal(fired,false);assert.equal(calls.length,0);
    assert.equal(ctx._invPortfolios.length,0);assert.equal(ctx._invActivePortfolioId,null);
    assert.equal(ctx._invUpdatedAt,null);assert.equal(ctx._invData,null);
  });
  test('portfolio switch flushes debounced edits before changing the active id', async () => {
    const {ctx}=fixture();ctx._invData=payload();const savedIn=[];
    ctx._invSaveTimer=setTimeout(()=>{},1000);
    ctx.invSaveData=async()=>{savedIn.push(ctx._invActivePortfolioId);return true;};
    await ctx.invSwitchPortfolio('portfolio-B');
    assert.deepEqual(savedIn,['portfolio-A']);assert.equal(ctx._invActivePortfolioId,'portfolio-B');
  });
  test('portfolio switch stays put when its pending edit fails to save', async () => {
    const {ctx}=fixture();ctx._invData=payload();ctx._invSaveTimer=setTimeout(()=>{},1000);
    ctx.invSaveData=async()=>false;await ctx.invSwitchPortfolio('portfolio-B');
    assert.equal(ctx._invActivePortfolioId,'portfolio-A');
  });
  test('input arriving during a switch is flushed before leaving the old portfolio', async () => {
    const {ctx}=fixture();ctx._invData=payload();ctx.invMarkDirty();let saves=0;
    ctx.invSaveData=async()=>{
      saves++;ctx._invSavedRevision=ctx._invSaveRevision;
      if(saves===1)ctx.invMarkDirty();
      return true;
    };
    await ctx.invSwitchPortfolio('portfolio-B');
    assert.equal(saves,2);assert.equal(ctx._invActivePortfolioId,'portfolio-B');
  });
  test('failed row commit neither shows success nor redraws optimistic holdings', async () => {
    const {ctx,notices}=fixture();ctx._invData=payload();ctx.invSaveData=async()=>false;
    let renders=0;ctx.invRenderRows=()=>{renders++;};await ctx.invLockRow(0);
    assert.equal(notices.length,0);assert.equal(renders,0);
  });
  test('late successful row commit cannot redraw the portfolio after a switch', async () => {
    const {ctx,notices}=fixture();ctx._invData=payload();ctx.invSaveData=async()=>{ctx._invReloadGen++;return true;};
    let renders=0;ctx.invRenderRows=()=>{renders++;};await ctx.invLockRow(0);
    assert.equal(notices.length,0);assert.equal(renders,0);
  });
});

const FLEX_IMPORT_SOURCE = readFileSync(new URL('../supabase/functions/_shared/flex-import.mjs', import.meta.url), 'utf8');
const { calcPL, calcTotal } = load('calcPL', 'calcTotal');
const { isClosed } = load('isClosed');
const { calcRisk } = load('calcRisk');
const { tradeDays } = load('tradeDays');
const { calcStopRisk } = load('calcStopRisk');
const { stats } = load('calcPL', 'calcTotal', 'isClosed', 'stats');
const { calcDrawdownSeries } = load('calcPL', 'calcTotal', 'isClosed', 'calcDrawdownSeries');
const { calcRHistogram } = load('calcPL', 'calcTotal', 'isClosed', 'calcStopRisk', 'R_HIST_BUCKETS', 'calcRHistogram');

const fill = (o = {}) => ({
  symbol: 'TST', tradeID: '1', dateTime: '20260806;100000', quantity: '100',
  tradePrice: '10', ibCommission: '-1', buySell: 'BUY', assetCategory: 'STK', ...o,
});
const xmlOf = (...fills) =>
  '<FlexQueryResponse>' +
  fills.map(f => '<Trade ' + Object.entries(f).map(([k, v]) => `${k}="${v}"`).join(' ') + ' />').join('') +
  '</FlexQueryResponse>';

describe('flexParseXML — SMART-router fill consolidation', () => {
  test('merges fills sharing an ibOrderID even when far apart in time and price', () => {
    // The time/price heuristic would reject these (10s apart, 5% apart); the
    // order id is authoritative and must win.
    const out = flexParseXML(xmlOf(
      fill({ tradeID: '1', ibOrderID: '777', quantity: '100', tradePrice: '10.00' }),
      fill({ tradeID: '2', ibOrderID: '777', quantity: '50', tradePrice: '10.50', dateTime: '20260806;100010' }),
    ));
    assert.equal(out.length, 1, 'one order must produce one trade');
    assert.equal(out[0].shares, 150);
    assert.equal(out[0].entryPrice, 10.166667, 'qty-weighted average price');
  });

  test('does not double-count the first fill of a merged group', () => {
    // The merge reducer was seeded with {...list[0]} while still iterating from
    // index 0, so the first fill was added to itself: 150 shares became 250.
    const out = flexParseXML(xmlOf(
      fill({ tradeID: '1', ibOrderID: '5', quantity: '100', tradePrice: '10' }),
      fill({ tradeID: '2', ibOrderID: '5', quantity: '50', tradePrice: '10' }),
    ));
    assert.equal(out[0].shares, 150, 'must be 100+50, not 100+100+50');
    assert.equal(out[0].commission, 2, 'commission must not be double-counted either');
  });

  test('falls back to the time/price heuristic when no order id is present', () => {
    const out = flexParseXML(xmlOf(
      fill({ tradeID: '1', quantity: '400', tradePrice: '14.7437', dateTime: '20260806;094219' }),
      fill({ tradeID: '2', quantity: '100', tradePrice: '14.74', dateTime: '20260806;094219' }),
    ));
    assert.equal(out.length, 1);
    assert.equal(out[0].shares, 500);
  });

  test('does not merge fills that are far apart when no order id ties them', () => {
    const out = flexParseXML(xmlOf(
      fill({ tradeID: '1', quantity: '100', tradePrice: '10', dateTime: '20260806;100000' }),
      fill({ tradeID: '2', quantity: '100', tradePrice: '10', dateTime: '20260806;103000' }),
    ));
    assert.equal(out.length, 2, 'half an hour apart is two separate entries');
  });

  test('an order id never merges fills belonging to different orders', () => {
    const out = flexParseXML(xmlOf(
      fill({ tradeID: '1', ibOrderID: 'A', quantity: '100', tradePrice: '10' }),
      fill({ tradeID: '2', ibOrderID: 'B', quantity: '100', tradePrice: '10' }),
    ));
    assert.equal(out.length, 2);
  });
});

describe('flexParseXML — classification and filtering', () => {
  test('IBKR fills are always stock, never crypto', () => {
    // symIsCrypto() used to run here and misfiled leveraged-ETF tickers such as
    // MSTU/MSTZ under the crypto tab. IBKR cannot report a crypto fill at all.
    for (const symbol of ['MSTU', 'MSTZ', 'BTC', 'ETH', 'XRP']) {
      const out = flexParseXML(xmlOf(fill({ symbol })));
      assert.equal(out[0].type, 'stock', `${symbol} must import as stock`);
    }
  });

  test('currency conversions are excluded', () => {
    // assetCategory CASH rows (USD.ILS) were imported as permanently-open
    // positions with share counts like 3014, inflating every derived stat.
    const out = flexParseXML(xmlOf(
      fill({ symbol: 'USD.ILS', assetCategory: 'CASH', quantity: '3014' }),
      fill({ symbol: 'AAPL', tradeID: '2', assetCategory: 'STK' }),
    ));
    assert.equal(out.length, 1);
    assert.equal(out[0].symbol, 'AAPL');
  });

  test('a closed position never reports closing more than it opened', () => {
    // closed_shares > shares overstates P&L directly, since P&L is measured
    // over closedShares.
    const out = flexParseXML(xmlOf(
      fill({ tradeID: '1', ibOrderID: '1', quantity: '600', buySell: 'BUY' }),
      fill({ tradeID: '2', ibOrderID: '2', quantity: '600', buySell: 'SELL', tradePrice: '11', dateTime: '20260806;110000' }),
    ));
    for (const t of out) {
      if (t.closedShares) assert.ok(t.closedShares <= t.shares + 1e-9,
        `closedShares ${t.closedShares} exceeds shares ${t.shares}`);
    }
  });
});

describe('P&L', () => {
  const cases = [
    ['long, full close',      { ls: 'L', entryPrice: 10, shares: 100, closedShares: 100, exitPrice: 12, commission: 5, ecn: 0, t: [] }, (12 - 10) * 100 - 5],
    ['short, full close',     { ls: 'S', entryPrice: 10, shares: 100, closedShares: 100, exitPrice: 8, commission: 5, ecn: 0, t: [] }, (10 - 8) * 100 - 5],
    ['long, partial close',   { ls: 'L', entryPrice: 10, shares: 100, closedShares: 40, exitPrice: 11, commission: 2, ecn: 0, t: [] }, (11 - 10) * 40 - 2],
    ['long, target + runner', { ls: 'L', entryPrice: 10, shares: 100, closedShares: 100, exitPrice: 12, commission: 5, ecn: 0, t: [{ shares: 40, price: 11 }] }, (11 - 10) * 40 + (12 - 10) * 60 - 5],
    ['short, target + runner',{ ls: 'S', entryPrice: 10, shares: 100, closedShares: 100, exitPrice: 8, commission: 5, ecn: 0, t: [{ shares: 40, price: 9 }] }, (10 - 9) * 40 + (10 - 8) * 60 - 5],
    ['still open',            { ls: 'L', entryPrice: 10, shares: 100, closedShares: null, exitPrice: null, commission: 1, ecn: 0, t: [] }, -1],
    ['ecn fee deducted',      { ls: 'L', entryPrice: 10, shares: 100, closedShares: 100, exitPrice: 11, commission: 5, ecn: 3, t: [] }, (11 - 10) * 100 - 3 - 5],
  ];
  for (const [name, tr, expected] of cases) {
    test(name, () => assert.equal(+calcTotal(tr).toFixed(6), +expected.toFixed(6)));
  }

  test('closedShares is the TOTAL closed volume, partials included', () => {
    // Written the other way round (closedShares = final leg only) the runner is
    // silently dropped from P&L, because calcPL derives it as
    // closedShares - sum(partials).
    const total = { ls: 'L', entryPrice: 10, shares: 100, closedShares: 100, exitPrice: 12, commission: 0, ecn: 0, t: [{ shares: 40, price: 11 }] };
    assert.equal(calcPL(total), (11 - 10) * 40 + (12 - 10) * 60);
  });

  test('empty and malformed trades do not throw', () => {
    for (const fn of [calcPL, calcTotal, calcRisk, tradeDays, calcStopRisk]) {
      assert.doesNotThrow(() => fn({}));
    }
    assert.equal(isClosed({}), false);
  });

  test('calcStopRisk falls back to the exit price when no stop is set', () => {
    const tr = { entryPrice: 10, exitPrice: 12, closedShares: 100, commission: 1 };
    assert.equal(calcStopRisk(tr), (12 - 10) * 100);
  });

  test('calcStopRisk still prefers a real stop over the exit price', () => {
    const tr = { entryPrice: 10, stop: 9, exitPrice: 12, closedShares: 100, commission: 1 };
    assert.equal(calcStopRisk(tr), (10 - 9) * 100);
  });

  test('calcDrawdownSeries: monotonically rising equity has zero drawdown throughout', () => {
    const trades = [
      { ls: 'L', entryPrice: 10, shares: 10, closedShares: 10, exitPrice: 12, commission: 0, ecn: 0, t: [], entryDate: '2026-01-01', closeDate: '2026-01-02' },
      { ls: 'L', entryPrice: 10, shares: 10, closedShares: 10, exitPrice: 13, commission: 0, ecn: 0, t: [], entryDate: '2026-01-03', closeDate: '2026-01-04' },
    ];
    const { points, maxDrawdown, current } = calcDrawdownSeries(trades);
    assert.equal(points.length, 2);
    assert.equal(maxDrawdown, 0);
    assert.equal(current, 0);
  });

  test('calcDrawdownSeries: a single big loss after a gain is the max drawdown, denominated on deployed capital', () => {
    const trades = [
      { ls: 'L', entryPrice: 10, shares: 10, closedShares: 10, exitPrice: 20, commission: 0, ecn: 0, t: [], entryDate: '2026-01-01', closeDate: '2026-01-02' }, // +100
      { ls: 'L', entryPrice: 10, shares: 10, closedShares: 10, exitPrice: 5,  commission: 0, ecn: 0, t: [], entryDate: '2026-01-03', closeDate: '2026-01-04' }, // -50
    ];
    const { maxDrawdown, current, pctMode } = calcDrawdownSeries(trades);
    // base = deployed capital = 10*10 + 10*10 = 200 (NOT the running peak of
    // P&L, which crosses arbitrarily close to zero and blew up to -18982% on
    // real seed data — verified live). peak 100, equity 50 -> (50-100)/200 = -25%
    assert.equal(pctMode, true);
    assert.equal(+maxDrawdown.toFixed(2), -25);
    assert.equal(+current.toFixed(2), -25);
  });

  test('calcDrawdownSeries: zero deployed capital falls back to $ terms', () => {
    // entryPrice 0 (e.g. a data gap) means no capital base to denominate a
    // percent against — the only real zero-base case, unlike "never went
    // net-positive" which still has a real capital base and a real percent.
    const trades = [
      { ls: 'S', entryPrice: 0, shares: 10, closedShares: 10, exitPrice: 8, commission: 0, ecn: 0, t: [], entryDate: '2026-01-01', closeDate: '2026-01-02' }, // (0-8)*10 = -80 ($ terms)
    ];
    const { pctMode, points } = calcDrawdownSeries(trades);
    assert.equal(pctMode, false);
    assert.equal(points[0].drawdown, -80); // peak 0, equity -80 -> falls back to $ (equity - peak)
  });

  test('calcDrawdownSeries: no closed trades returns an empty series, not a fabricated one', () => {
    const { points, maxDrawdown, current } = calcDrawdownSeries([]);
    assert.deepEqual(points, []);
    assert.equal(maxDrawdown, 0);
    assert.equal(current, 0);
  });

  test('calcRHistogram: only trades with a measurable stop-risk are counted', () => {
    const withStop = { ls: 'L', entryPrice: 10, stop: 9, shares: 10, closedShares: 10, exitPrice: 12, commission: 0, ecn: 0, t: [] }; // R = 20/10 = +2
    // calcStopRisk falls back to the exit price when no stop is set, so this is
    // still measurable — the real exclusion case is fee-dominated risk (calcStopRisk
    // returns 0 when the planned risk is smaller than the trade's own commission).
    const feeDominated = { ls: 'L', entryPrice: 10, shares: 1, closedShares: 1, exitPrice: 10.001, commission: 5, ecn: 0, t: [] };
    const { buckets, counted } = calcRHistogram([withStop, feeDominated]);
    assert.equal(counted, 1);
    const hit = buckets.find(b => b.label === '1R..2R');
    assert.equal(hit.count, 1);
  });

  test('calcRHistogram: a loss beyond -2R lands in the tail bucket, not zero-bucketed', () => {
    const tr = { ls: 'L', entryPrice: 10, stop: 9, shares: 10, closedShares: 10, exitPrice: 1, commission: 0, ecn: 0, t: [] }; // R = -90/10 = -9
    const { buckets, counted } = calcRHistogram([tr]);
    assert.equal(counted, 1);
    assert.equal(buckets.find(b => b.label === '<-2R').count, 1);
  });

  test('calcRHistogram: exactly on a bucket boundary goes to the lower bucket (<=)', () => {
    // R exactly = 1.0 -> falls in '0R..1R' (max:1, r<=1)
    const tr = { ls: 'L', entryPrice: 10, stop: 9, shares: 10, closedShares: 10, exitPrice: 11, commission: 0, ecn: 0, t: [] }; // R = 10/10 = 1
    const { buckets } = calcRHistogram([tr]);
    assert.equal(buckets.find(b => b.label === '0R..1R').count, 1);
    assert.equal(buckets.find(b => b.label === '1R..2R').count, 0);
  });

  test('stats over an empty journal is all zeros', () => {
    const s = stats([]);
    assert.deepEqual(
      { total: s.total, wins: s.wins, losses: s.losses, wr: s.wr, nClosed: s.nClosed },
      { total: 0, wins: 0, losses: 0, wr: 0, nClosed: 0 },
    );
  });

  test('open positions are excluded from realised P&L', () => {
    const open = { ls: 'L', entryPrice: 10, shares: 100, commission: 2, ecn: 0, t: [] };
    const closed = { ls: 'L', entryPrice: 10, shares: 100, closedShares: 100, exitPrice: 11, closeDate: '2026-01-02', commission: 1, ecn: 0, t: [] };
    const s = stats([open, closed]);
    assert.equal(s.nClosed, 1);
    assert.equal(s.total, (11 - 10) * 100 - 1, 'the open position\'s commission must not leak in');
  });
});

describe('biParseRows — CSV import maths', () => {
  const parse = new Function(extractFunction('biParseDate') + '\n' + extractFunction('biParseRows') + '\nreturn biParseRows;')();
  const mapping = { symbol: 's', side: 'b', shares: 'q', entryPrice: 'p', entryDate: 'd', commission: 'c', exitPrice: 'x' };
  const row = over => ({ s: 'BTC', b: 'buy', q: '0.01', p: '60000', d: '2026-01-05', c: '0', x: '', ...over });
  const go = over => parse([row(over)], mapping, { sideMap: {} })[0];

  test('a fractional crypto size keeps its quoted price', () => {
    assert.equal(go({}).entryPrice, 60000, 'BTC 0.01 @ 60000 was divided by the size into 6,000,000');
    assert.equal(go({ q: '2', p: '1500' }).entryPrice, 1500, 'two shares at 1500 are a price, not a total');
  });

  test('a symbol cell cannot carry markup or script into the table handlers', () => {
    assert.equal(go({ s: "X');alert(1);//" }).symbol, 'XALERT1', 'quotes and brackets must not survive the import');
    assert.equal(go({ s: 'brk.b' }).symbol, 'BRK.B');
  });

  test('a negative commission column is still a cost', () => {
    assert.equal(go({ c: '-2.5' }).commission, 2.5, 'Flex and TLG take abs; a signed CSV fee was added to profit');
  });
});

describe('guards that cannot be exercised headless', () => {
  // _flexImportInner now lives in the shared module (flex-import.mjs), not in
  // dashboard.html's text — these regex guards read its real source.
  const importSrc = FLEX_IMPORT_SOURCE;
  const dedupeSrc = extractFunction('deduplicateDB');
  const autoDedupeSrc = extractFunction('_dedupeTrades');
  const csvSrc = extractFunction('biParseRows');

  test('sync updates write only changed fields, never a rebuilt full row', () => {
    // _tradeToRow builds every column from the in-memory copy, so persisting it
    // re-wrote shares/entry_price from whatever was loaded at page open —
    // reverting changes made since (another device, a server-side correction).
    assert.match(importSrc, /\.update\(patch\)/,
      'the update must persist the patch object');
    assert.doesNotMatch(importSrc, /\.update\(_tradeToRow\(/,
      'persisting a full rebuilt row reintroduces the lost-update bug');
  });

  test('the exit half is not copied onto a row of a different size', () => {
    // A merged order's exit volume landing on a single fragment's row is what
    // produced closed_shares > shares across 65 live rows.
    assert.match(importSrc, /const sameSize\s*=/, 'sameSize guard missing');
    assert.match(importSrc, /if\s*\(\s*sameSize\s*&&/, 'sameSize guard computed but not applied');
  });

  test('orphan-close never closes more shares than the row holds', () => {
    assert.match(importSrc, /t\.closedShares\s*\|\|\s*0\)\s*<=\s*room\(open\)/,
      'the candidates[0] fallback must be size-guarded');
  });

  test('a second orphan close can still reach a partly-closed row', () => {
    // Candidates were filtered on `!x.exitPrice`, so applying the first orphan
    // close excluded that row from the second, which was then dropped with no
    // warning. ONDS (id 50) had to be completed by hand because of this.
    assert.doesNotMatch(importSrc, /!x\.exitPrice && \(!t\._closeLs/,
      'excluding any row that already carries an exit drops the second close');
    assert.match(importSrc, /const room = x =>/, 'candidates must be matched on remaining volume');
    assert.match(importSrc, /open\.closedShares = \(open\.closedShares \|\| 0\) \+ \(t\.closedShares \|\| 0\)/,
      'closed volume must accumulate, not overwrite');
    // calcPL prices (closedShares - sum(t[].shares)) at exitPrice, so repointing
    // exitPrice without booking the previous exit as a leg silently reprices it.
    assert.match(importSrc, /legs\.push\(\{ shares: rem, price: open\.exitPrice \}\)/,
      'the existing exit must be pinned as a partial leg before exitPrice moves');
  });

  test('"clean duplicates" never removes a broker-tagged row', () => {
    // Grouping on symbol+date+price alone saw 73 real SMART-router fills as
    // duplicates and offered to delete them permanently.
    assert.match(dedupeSrc, /filter\(t\s*=>\s*!brokerId\(t\)\)/,
      'only untagged rows may be removed');
    assert.match(dedupeSrc, /Math\.round\(\(t\.shares\|\|0\)\*1000\)/,
      'share count must be part of the duplicate identity key');
  });

  test('the automatic dedup only removes provable duplicates', () => {
    // Runs on every login with no confirmation, so its rules must stay strict:
    // same broker id, or an untagged row matching a tagged one on the FULL
    // fingerprint (entry and exit).
    assert.match(autoDedupeSrc, /seenId\.has\(bid\(t\)\)/);
    assert.match(autoDedupeSrc, /taggedFp\.has\(fp\(t\)\)/);
    assert.match(autoDedupeSrc, /t\.exitPrice\|\|0\)\*1000\)/,
      'the fingerprint must include the exit, or distinct trades collide');
  });

  test('CSV import records closedShares on a closed position', () => {
    // renderMonthlyTracker selects on closedShares > 0, so leaving it null made
    // CSV-imported months render empty while every other stat counted them.
    assert.match(csvSrc, /closedShares:\s*exitPrice\s*>\s*0\s*\?\s*shares\s*:\s*null/);
  });
});

// ── A no-indicator fill that collides with an already-open opposite position
// must close it, not open a phantom second position ─────────────────────────
// MD, 2026-08-31: IBKR's Trade Confirmation feed (period="Today", no
// openCloseIndicator) reported a same-day SELL with no visibility of the long
// opened a week earlier in a different statement. flexParseXML, parsing that
// feed alone, read it as a fresh short. A brokerage account can never hold a
// long and a short in the same symbol at once, so _flexImportInner now closes
// the existing opposite-direction row instead of inserting a new one.
describe('_flexImportInner — a no-indicator fill against an open opposite position', () => {
  function run(trades, { existing = [] } = {}) {
    const updates = [];
    const inserts = [];
    let nextId = 100;
    const db = { stocks: existing.map(t => ({ ...t })), crypto: [] };
    const chain = table => ({
      update: patch => ({
        eq: () => ({ eq: () => { updates.push({ table, patch }); return Promise.resolve({ error: null }); } }),
      }),
      insert: row => ({
        select: () => ({
          single: () => { const withId = { ...row, id: nextId++ }; inserts.push(withId); return Promise.resolve({ data: withId, error: null }); },
        }),
      }),
    });
    const ctx = {
      db,
      _sb: { from: chain },
      _currentUser: { id: 'u1' },
      _tradeToRow: t => ({ ...t }),
      _rowToTrade: row => ({ ...row }),
      _isDeletedImport: () => false,
      _dedupeTrades: async () => {},
    };
    return { run: () => _flexImportInner(trades, ctx), db, updates, inserts };
  }

  const openLong = { symbol: 'MD', type: 'stock', ls: 'L', shares: 30, closedShares: 0,
    entryPrice: 26.71, entryDate: '2026-08-24', commission: 2.5, ibkr_id: '1554942974', deleted: false };
  const confirmSell = { symbol: 'MD', type: 'stock', ls: 'S', shares: 30,
    entryPrice: 25.9, entryDate: '2026-08-31', commission: 2.5, ibkr_id: '1562656936' };

  test('closes the existing long instead of inserting a new short', async () => {
    const h = run([confirmSell], { existing: [openLong] });
    await h.run();
    assert.equal(h.inserts.length, 0, 'a full close must not also insert a new row');
    assert.equal(h.updates.length, 1);
    assert.equal(h.updates[0].patch.exit_price, 25.9);
    assert.equal(h.updates[0].patch.closed_shares, 30);
    assert.equal(h.db.stocks[0].exitPrice, 25.9, 'the in-memory row must reflect the close too');
  });

  test('excess volume beyond the open position reverses into a new position', async () => {
    const smallLong = { ...openLong, shares: 20, closedShares: 0 };
    const h = run([{ ...confirmSell, shares: 30 }], { existing: [smallLong] });
    await h.run();
    assert.equal(h.updates[0].patch.closed_shares, 20, 'only the room that was open gets closed');
    assert.equal(h.inserts.length, 1, 'the 10-share excess opens a real new position');
    assert.equal(h.inserts[0].shares, 10);
    assert.equal(h.inserts[0].ls, 'S');
  });

  // EGBN, account 9f9ffff4, 2026-10-01: the confirm feed's SELL closed the long
  // on the first sync, then the next sync re-read the same SELL. The long had no
  // room left, nothing remembered the SELL was spent, so it went in as a short.
  const egbnLong = { symbol: 'EGBN', type: 'stock', ls: 'L', shares: 47, closedShares: 0,
    entryPrice: 28.33, entryDate: '2026-09-24', commission: 2.5, ibkr_id: '1591937870', deleted: false };
  const egbnSell = { symbol: 'EGBN', type: 'stock', ls: 'S', shares: 47, entryPrice: 27.595,
    entryDate: '2026-10-01', commission: 2.5, ibkr_id: '1600246831', _entryDt: '20261001;093016' };

  test('a resync of the same closing fill does not open a phantom short (EGBN)', async () => {
    const h = run([egbnSell], { existing: [egbnLong] });
    await h.run();
    await h.run();
    assert.equal(h.inserts.length, 0, 'the second sync must not insert the spent SELL as a short');
    assert.equal(h.updates[0].patch.last_close_dt, '20261001;093016', 'the close must persist which fill it used');
  });

  test('the closing fill\'s commission is charged to the row it closes (EGBN, MD)', async () => {
    const h = run([egbnSell], { existing: [egbnLong] });
    await h.run();
    assert.equal(h.updates[0].patch.commission, 5, 'buy 2.50 + sell 2.50 — matches the broker to the cent');
    assert.equal(h.db.stocks[0].commission, 5);
  });

  test('a reversal splits the closing fill\'s commission by volume', async () => {
    const smallLong = { ...openLong, shares: 20, closedShares: 0, commission: 1 };
    const h = run([{ ...confirmSell, shares: 30, commission: 3 }], { existing: [smallLong] });
    await h.run();
    assert.equal(h.updates[0].patch.commission, 3, '1 + 3 × 20/30');
    assert.equal(h.inserts[0].commission, 1, 'the new position keeps only its own 10/30 share');
  });

  // EM, 5f72e0bb: a long closed by a SELL of 800; a later window no longer
  // holds the buys, so the re-parse reads that SELL as opening a short.
  test('window edge: a close whose opening fell out of the window is not re-read as a short (EM)', async () => {
    const closedLong = { symbol: 'EM', type: 'stock', ls: 'L', shares: 600, closedShares: 600, entryPrice: 1.35,
      entryDate: '2025-09-22', exitPrice: 1.33, closeDate: '2025-10-10', ibkr_id: '8233646100',
      lastCloseDt: '20251010;093001', deleted: false };
    const [shortLot] = flexParseXML(xmlOf({ symbol: 'EM', dateTime: '20251010;093001', tradePrice: '1.33',
      ibCommission: '-1', buySell: 'SELL', quantity: '-800', tradeID: '8342199065' }));
    const h = run([shortLot], { existing: [closedLong] });
    await h.run();
    assert.equal(h.inserts.length, 0);
  });

  // AAPL, 5f72e0bb: the BUY that covered a short came back as a new long once
  // the window rolled past the short's opening.
  test('window edge: a covering BUY is not re-read as a new long (AAPL)', async () => {
    const coveredShort = { symbol: 'AAPL', type: 'stock', ls: 'S', shares: 5, closedShares: 5, entryPrice: 242.5,
      entryDate: '2025-09-19', exitPrice: 260.49, closeDate: '2026-01-27', ibkr_id: '8225276268',
      lastCloseDt: '20260127;094411', deleted: false };
    const parsed = flexParseXML(xmlOf(
      { symbol: 'AAPL', dateTime: '20260127;094411', tradePrice: '260.49', ibCommission: '-1', buySell: 'BUY', quantity: '5', tradeID: '8888675187' },
      { symbol: 'AAPL', dateTime: '20260127;141911', tradePrice: '259.8', ibCommission: '-1', buySell: 'SELL', quantity: '-5', tradeID: '8893015764' }));
    const h = run(parsed, { existing: [coveredShort] });
    await h.run();
    assert.equal(h.inserts.length, 0);
  });

  test('a genuine reversal already in the journal is left alone on resync', async () => {
    const parsed = flexParseXML(xmlOf(
      { symbol: 'XYZ', dateTime: '20260901;100000', tradePrice: '10', ibCommission: '-1', buySell: 'BUY', quantity: '10', tradeID: 'b1' },
      { symbol: 'XYZ', dateTime: '20260902;100000', tradePrice: '11', ibCommission: '-1', buySell: 'SELL', quantity: '-15', tradeID: 's1' }));
    const first = run(parsed);
    await first.run();
    assert.equal(first.inserts.length, 2, 'the closed long and the 5-share short both go in');
    const again = run(parsed, { existing: first.inserts.map(r => ({ ...r, deleted: false })) });
    await again.run();
    assert.equal(again.inserts.length, 0, 'nothing duplicated on resync');
  });

  test('the parser records which fill closed a lot, and resync backfills it', async () => {
    const parsed = flexParseXML(xmlOf(
      { symbol: 'XYZ', dateTime: '20260901;100000', tradePrice: '10', ibCommission: '-1', buySell: 'BUY', quantity: '10', tradeID: 'b1' },
      { symbol: 'XYZ', dateTime: '20260902;100000', tradePrice: '11', ibCommission: '-1', buySell: 'SELL', quantity: '-10', tradeID: 's1' }));
    assert.equal(parsed[0].lastCloseDt, '20260902;100000');
    const old = { symbol: 'XYZ', type: 'stock', ls: 'L', shares: 10, closedShares: 10, entryPrice: 10, entryDate: '2026-09-01',
      exitPrice: 11, closeDate: '2026-09-02', commission: 2, ibkr_id: 'b1', lastCloseDt: null, deleted: false };
    const h = run(parsed, { existing: [old] });
    await h.run();
    assert.equal(h.updates.length, 1);
    assert.equal(h.updates[0].patch.last_close_dt, '20260902;100000');
  });

  test('the spent fill is still recognised after a reload from the database', async () => {
    const closed = { ...egbnLong, closedShares: 47, exitPrice: 27.595, closeDate: '2026-10-01', lastCloseDt: '20261001;093016' };
    const h = run([egbnSell], { existing: [closed] });
    await h.run();
    assert.equal(h.inserts.length, 0);
    assert.equal(h.updates.length, 0);
  });

  test('the parser carries each opening fill\'s own timestamp', () => {
    const [tr] = flexParseXML(xmlOf({ symbol: 'EGBN', dateTime: '20261001;093016', tradePrice: '27.595',
      ibCommission: '-2.5', buySell: 'SELL', quantity: '-47', tradeID: '1600246831' }));
    assert.equal(tr._entryDt, '20261001;093016');
  });

  test('a fresh position with nothing open in the opposite direction still inserts normally', async () => {
    const h = run([confirmSell], { existing: [] });
    await h.run();
    assert.equal(h.updates.length, 0);
    assert.equal(h.inserts.length, 1, 'no opposite position exists — this really is a new trade');
    assert.equal(h.inserts[0].shares, 30);
  });

  test('a re-sync of an already-applied close does not re-fire', async () => {
    const closedLong = { ...openLong, closedShares: 30, exitPrice: 25.9, closeDate: '2026-08-31' };
    const alreadyImportedShort = { symbol: 'MD', type: 'stock', ls: 'S', shares: 30, closedShares: 0,
      entryPrice: 25.9, entryDate: '2026-08-31', commission: 2.5, ibkr_id: '1562656936', deleted: false };
    const h = run([confirmSell], { existing: [closedLong, alreadyImportedShort] });
    await h.run();
    assert.equal(h.inserts.length, 0, 'the short from the first sync must not be duplicated');
    assert.equal(h.updates.length, 0, 'an already-closed row must not be re-closed');
  });

  // The mirror case. flexParseXML's BUY branch is the same shape as its SELL
  // one — cover open shorts, then open a long with whatever is left — so a
  // covering BUY seen only through the confirm feed reads as a fresh LONG
  // beside the short it was actually closing. Nothing about the fix is
  // direction-specific, and these prove it rather than assuming it.
  const openShort = { symbol: 'MD', type: 'stock', ls: 'S', shares: 30, closedShares: 0,
    entryPrice: 25.9, entryDate: '2026-08-31', commission: 2.5, ibkr_id: '1562656936', deleted: false };
  const confirmBuy = { symbol: 'MD', type: 'stock', ls: 'L', shares: 30,
    entryPrice: 24, entryDate: '2026-09-02', commission: 2.5, ibkr_id: '1571000001' };

  test('a covering BUY closes the existing short instead of inserting a new long', async () => {
    const h = run([confirmBuy], { existing: [openShort] });
    await h.run();
    assert.equal(h.inserts.length, 0, 'covering a short must not open a phantom long');
    assert.equal(h.updates.length, 1);
    assert.equal(h.updates[0].patch.exit_price, 24, 'a short exits at the price it was bought back at');
    assert.equal(h.updates[0].patch.closed_shares, 30);
    assert.equal(h.updates[0].patch.close_date, '2026-09-02');
  });

  test('the covered short books a profit, with the sign the right way round', async () => {
    // The whole point of getting the direction right: sold at 25.9, covered at
    // 24 — that is a gain on a short and a loss on a long, and the phantom-row
    // bug hid it as two open positions with no realised P&L at all.
    const h = run([confirmBuy], { existing: [openShort] });
    await h.run();
    const row = h.db.stocks[0];
    assert.equal(row.ls, 'S');
    assert.equal(calcPL(row), (25.9 - 24) * 30, 'a short gains when it covers lower');
    assert.ok(calcPL(row) > 0);
  });

  test('a partial cover closes only what was bought back, and opens nothing', async () => {
    const h = run([{ ...confirmBuy, shares: 10 }], { existing: [openShort] });
    await h.run();
    assert.equal(h.inserts.length, 0);
    assert.equal(h.updates[0].patch.closed_shares, 10, 'the other 20 shares are still short');
    assert.equal(h.db.stocks[0].shares - h.db.stocks[0].closedShares, 20);
    // This case reached production with the assertion missing: the branch wrote
    // close_date unconditionally, so a row still holding 20 shares read as
    // closed and dropped out of every open-position view. The orphan-close
    // branch had the guard; this sibling branch did not.
    assert.equal(h.updates[0].patch.close_date, null, 'still short 20 — must not look fully closed');
    assert.equal(h.db.stocks[0].closeDate, null);
  });

  test('buying back more than the short held reverses into a new long', async () => {
    const smallShort = { ...openShort, shares: 20, closedShares: 0 };
    const h = run([confirmBuy], { existing: [smallShort] });
    await h.run();
    assert.equal(h.updates[0].patch.closed_shares, 20, 'the short closes at its own size');
    assert.equal(h.inserts.length, 1);
    assert.equal(h.inserts[0].ls, 'L', 'the excess flips the position long');
    assert.equal(h.inserts[0].shares, 10);
  });

  // The case a new user hits on their very first sync. _flexSyncFromCache parses
  // BOTH statements into one array — `trades.push(...flexParseXML(row.xml))`
  // then `...flexParseXML(row.xml_confirm)` — and hands them to one
  // _flexImportInner call. So the activity statement's open long and the confirm
  // feed's phantom short arrive in the SAME batch, and neither is in the journal
  // yet: matching only against already-persisted rows misses it entirely and
  // both get inserted. An empty journal is exactly the new-user case.
  test('the collision is caught inside one batch, with nothing in the journal yet', async () => {
    const h = run([
      { ...openLong, closedShares: undefined, deleted: undefined },  // from row.xml
      confirmSell,                                                    // from row.xml_confirm
    ], { existing: [] });
    await h.run();
    assert.equal(h.inserts.length, 1, 'only the long may be inserted — the sell closes it, it is not a second position');
    assert.equal(h.inserts[0].ls, 'L');
    assert.equal(h.inserts[0].exitPrice, 25.9, 'the long must go in already closed');
    assert.equal(h.inserts[0].closedShares, 30);
    assert.equal(h.inserts[0].closeDate, '2026-08-31');
  });

  test('a batch-mate collision in the short direction is caught too', async () => {
    const h = run([
      { ...openShort, closedShares: undefined, deleted: undefined },
      confirmBuy,
    ], { existing: [] });
    await h.run();
    assert.equal(h.inserts.length, 1, 'covering a same-batch short must not insert a long');
    assert.equal(h.inserts[0].ls, 'S');
    assert.equal(h.inserts[0].exitPrice, 24);
    assert.equal(h.inserts[0].closedShares, 30);
  });

  // The false positive to avoid. When one statement contains both sides,
  // flexParseXML's own FIFO already resolved it: the long comes out CLOSED
  // (room 0) and the short is a separate open lot. Neither may be touched
  // again here, or a correctly-imported reversal gets closed a second time.
  test('a reversal the statement already resolved is left alone', async () => {
    const closedLong = { ...openLong, closedShares: 30, exitPrice: 25.9, closeDate: '2026-08-31',
      deleted: undefined, ibkr_id: '1554942974' };
    const newShort = { symbol: 'MD', type: 'stock', ls: 'S', shares: 10,
      entryPrice: 25.9, entryDate: '2026-08-31', commission: 1, ibkr_id: '1562656937' };
    const h = run([closedLong, newShort], { existing: [] });
    await h.run();
    assert.equal(h.updates.length, 0, 'a fully-closed row has no room and must not be re-closed');
    assert.equal(h.inserts.length, 2, 'both the closed long and the real short belong in the journal');
    assert.equal(h.inserts[1].ls, 'S');
    assert.equal(h.inserts[1].shares, 10, 'the short keeps its own size');
    assert.equal(h.inserts[1].exitPrice, undefined, 'the new short stays open');
  });

  test('a batch-mate reversal still opens the genuine excess', async () => {
    const h = run([
      { ...openLong, shares: 20, closedShares: undefined, deleted: undefined },
      confirmSell,  // 30 shares against a 20-share long
    ], { existing: [] });
    await h.run();
    assert.equal(h.inserts.length, 2, 'the closed long, plus a real 10-share short');
    assert.equal(h.inserts[0].closedShares, 20);
    assert.equal(h.inserts[1].ls, 'S');
    assert.equal(h.inserts[1].shares, 10);
  });
});

// A failed insert used to be silently dropped — no toast, no counter — while
// _flexImportFromCache still stamped imported_at/confirm_imported_at
// regardless, so the trade that failed to land was lost for good: the
// statement was marked "imported" and never retried.
describe('_flexImportInner — a failed insert is not silently dropped', () => {
  function run(trades, { existing = [], failSymbol = null } = {}) {
    const updates = [];
    const inserts = [];
    let nextId = 100;
    const db = { stocks: existing.map(t => ({ ...t })), crypto: [] };
    const chain = table => ({
      update: patch => ({
        eq: () => ({ eq: () => { updates.push({ table, patch }); return Promise.resolve({ error: null }); } }),
      }),
      insert: row => ({
        select: () => ({
          single: () => {
            if (failSymbol && row.symbol === failSymbol) {
              return Promise.resolve({ data: null, error: { message: 'boom' } });
            }
            const withId = { ...row, id: nextId++ }; inserts.push(withId); return Promise.resolve({ data: withId, error: null });
          },
        }),
      }),
    });
    const ctx = {
      db,
      _sb: { from: chain },
      _currentUser: { id: 'u1' },
      _tradeToRow: t => ({ ...t }),
      _rowToTrade: row => ({ ...row }),
      _isDeletedImport: () => false,
      _dedupeTrades: async () => {},
    };
    return { run: () => _flexImportInner(trades, ctx), db, updates, inserts };
  }

  const goodTrade = { symbol: 'AAPL', type: 'stock', ls: 'L', shares: 10,
    entryPrice: 100, entryDate: '2026-09-10', commission: 1, ibkr_id: '9001' };
  const badTrade = { symbol: 'MSFT', type: 'stock', ls: 'L', shares: 5,
    entryPrice: 200, entryDate: '2026-09-10', commission: 1, ibkr_id: '9002' };

  test('reports the failure and does not insert the failed trade', async () => {
    const h = run([goodTrade, badTrade], { failSymbol: 'MSFT' });
    const result = await h.run();
    assert.equal(result.insertFailed, 1, 'the failed insert must be counted');
    assert.equal(result.imported, 1, 'only the successful insert counts as imported');
    assert.equal(h.inserts.length, 1);
    assert.equal(h.inserts[0].symbol, 'AAPL', 'the failed trade must not appear among the inserts');
    // _flexImportInner itself no longer calls toast (moved to the caller in
    // dashboard.html, which shows one when it reads insertFailed > 0 back) —
    // this asserts on the count that toast is now driven by, not a toast call.
  });

  test('a clean batch reports zero insert failures', async () => {
    const h = run([goodTrade], {});
    const result = await h.run();
    assert.equal(result.insertFailed, 0);
    assert.equal(result.imported, 1);
  });
});

// dcb5bdba, 2026-09-17: an account with no Trade ID column has nothing to
// dedupe an orphan close against, and the Flex query's rolling window keeps
// re-including old closes on every resync — found live when a 2-share close
// from weeks earlier came back around and became 2+2=4 instead of staying 2.
// IBKR's own dateTime (to the second, `_exitDt`) is unique per execution even
// without a tradeID, so _flexImportInner now remembers the last one it
// applied (`lastCloseDt` / `last_close_dt`) and skips a re-seen one instead of
// re-adding it. Also covers the half_closed_row corollary this same code path
// was violating: a still-partial position must not get a close_date.
describe('_flexImportInner — orphan-close resync does not double-count', () => {
  function run(trades, { existing = [] } = {}) {
    const updates = [];
    const inserts = [];
    let nextId = 100;
    const db = { stocks: existing.map(t => ({ ...t })), crypto: [] };
    const chain = table => ({
      update: patch => ({
        eq: () => ({ eq: () => { updates.push({ table, patch }); return Promise.resolve({ error: null }); } }),
      }),
      insert: row => ({
        select: () => ({
          single: () => { const withId = { ...row, id: nextId++ }; inserts.push(withId); return Promise.resolve({ data: withId, error: null }); },
        }),
      }),
    });
    const ctx = {
      db,
      _sb: { from: chain },
      _currentUser: { id: 'u1' },
      _tradeToRow: t => ({ ...t }),
      _rowToTrade: row => ({ ...row }),
      _isDeletedImport: () => false,
      _dedupeTrades: async () => {},
    };
    return { run: () => _flexImportInner(trades, ctx), db, updates, inserts };
  }

  const openRow = { symbol: 'ORCL', type: 'stock', ls: 'L', shares: 12, closedShares: 0, deleted: false,
    entryPrice: 151.355, entryDate: '2026-08-10', commission: 4 };
  const firstClose = { symbol: 'ORCL', type: 'stock', _orphanClose: true, _closeLs: 'L',
    exitPrice: 144.755, closeDate: '2026-08-19', closedShares: 2, commission: 0.33, _exitDt: '20260819;130353' };

  test('the same execution resynced a second time is skipped, not re-added', async () => {
    const alreadyApplied = { ...openRow, closedShares: 2, lastCloseDt: '20260819;130353' };
    const h = run([firstClose], { existing: [alreadyApplied] });
    await h.run();
    assert.equal(h.updates.length, 0, 'a previously-applied close must not fire again');
    assert.equal(h.db.stocks[0].closedShares, 2, 'closed volume must not double');
  });

  test('a genuinely new close on the same row still applies', async () => {
    const partiallyClosed = { ...openRow, closedShares: 2, exitPrice: 144.755, lastCloseDt: '20260819;130353' };
    const secondClose = { symbol: 'ORCL', type: 'stock', _orphanClose: true, _closeLs: 'L',
      exitPrice: 150.67, closeDate: '2026-08-27', closedShares: 10, commission: 2, _exitDt: '20260827;101018' };
    const h = run([secondClose], { existing: [partiallyClosed] });
    await h.run();
    assert.equal(h.updates.length, 1);
    assert.equal(h.updates[0].patch.closed_shares, 12, 'the real second close still applies');
    assert.equal(h.updates[0].patch.last_close_dt, '20260827;101018');
  });

  test('a partial close does not get a close_date', async () => {
    // The row still holds 33 of 53 shares after this close — a close_date on
    // it reads as fully closed while stock is still held (2026-08-27 fix).
    const bigOpen = { symbol: 'ONDS', type: 'stock', ls: 'L', shares: 53, closedShares: 0, deleted: false,
      entryPrice: 5, entryDate: '2026-08-01', commission: 2 };
    const partial = { symbol: 'ONDS', type: 'stock', _orphanClose: true, _closeLs: 'L',
      exitPrice: 8.872, closeDate: '2026-08-19', closedShares: 20, commission: 2, _exitDt: '20260819;130430' };
    const h = run([partial], { existing: [bigOpen] });
    await h.run();
    assert.equal(h.updates[0].patch.close_date, null, 'still holding shares — must not look fully closed');
    assert.equal(h.updates[0].patch.closed_shares, 20);
  });

  test('the closing fill commission is added to the row it closes', async () => {
    const h = run([firstClose], { existing: [{ ...openRow }] });
    await h.run();
    assert.equal(h.updates[0].patch.commission, 4.33, 'a close read $0.33 better than the broker before');
    assert.equal(h.db.stocks[0].commission, 4.33);
  });

  test('a resynced close does not add its commission a second time', async () => {
    const alreadyApplied = { ...openRow, closedShares: 2, lastCloseDt: '20260819;130353', commission: 4.33 };
    const h = run([firstClose], { existing: [alreadyApplied] });
    await h.run();
    assert.equal(h.updates.length, 0);
    assert.equal(h.db.stocks[0].commission, 4.33);
  });

  test('a close that fully closes the row does get a close_date', async () => {
    const h = run([firstClose], { existing: [{ ...openRow, shares: 2 }] });
    await h.run();
    assert.equal(h.updates[0].patch.close_date, '2026-08-19');
    assert.equal(h.updates[0].patch.closed_shares, 2);
  });
});

// ── Investments tab ─────────────────────────────────────────────────────────
// invRecalc reads its numbers straight out of the table inputs, so the
// arithmetic was untestable until the accumulation was split into these two
// pure functions. Every case below is a bug that shipped.
const { invAccumulate } = load('invAccumulate');
const { invDonutPcts } = load('invDonutPcts');

const holding = (o = {}) => ({ cat: 'blue', entryShares: 10, entryPrice: 100, currentPrice: 110, ...o });

describe('invAccumulate — portfolio totals', () => {
  test('a holding with no quote is left out of the return denominator', () => {
    // totalCost counted every row while totalUnrealizedPnL only counted rows
    // that had a price, so one failed quote halved the headline return.
    const r = invAccumulate([
      holding(),                          // cost 1000, +100
      holding({ currentPrice: 0 }),       // cost 1000, no quote
    ]);
    assert.equal(r.totalCost, 2000, 'invested total still shows every holding');
    assert.equal(r.totalUnrealizedPnL, 100);
    assert.equal(r.pnlCost, 1000, 'only quoted cost belongs in the % denominator');
    assert.equal(r.totalUnrealizedPnL / r.pnlCost * 100, 10, 'must be +10%, not +5%');
  });

  test('an unquoted holding is valued at cost, not at zero', () => {
    const r = invAccumulate([holding({ currentPrice: 0 })]);
    assert.equal(r.totalCurrentValue, 1000);
  });

  test('with no quotes at all the return is null rather than 0%', () => {
    const r = invAccumulate([holding({ currentPrice: 0 })]);
    assert.equal(r.totalUnrealizedPnL, null, 'null renders as —; 0 would claim a flat portfolio');
    assert.equal(r.pnlCost, 0);
  });

  test('category buckets accumulate cost, and values accumulate separately', () => {
    const r = invAccumulate([holding({ cat: 'blue' }), holding({ cat: 'green', currentPrice: 200 })]);
    assert.equal(r.byCat.blue, 1000);
    assert.equal(r.byCat.green, 1000, 'buckets are cost-based so targets do not move with price');
    assert.equal(r.byCatValue.green, 2000);
  });

  test('a zero-cost row cannot produce a per-row percentage', () => {
    const r = invAccumulate([holding({ entryPrice: 0 })]);
    assert.equal(r.rowData[0].pnlPct, null);
    assert.equal(r.rowData[0].pnlAmt, null);
  });
});

describe('invDonutPcts — allocation slices', () => {
  test('cash never goes negative when cost basis exceeds the portfolio total', () => {
    // 100 - totalAllocated went negative and emitted stroke-dasharray="-8.4 314".
    const p = invDonutPcts({ blue: 1500, green: 0, yellow: 0 }, 1000, 200);
    assert.equal(p.cash, 0);
    assert.ok(p.cash >= 0);
  });

  test('cash is capped by the room the allocations leave', () => {
    const p = invDonutPcts({ blue: 600, green: 0, yellow: 0 }, 1000, 900);
    assert.equal(p.cash, 40, 'not 90 — only 40% of the ring is unallocated');
  });

  test('an empty portfolio yields zeros, not NaN', () => {
    const p = invDonutPcts({ blue: 0, green: 0, yellow: 0, none: 0 }, 0, 0);
    assert.deepEqual(p, { blue: 0, green: 0, yellow: 0, none: 0, cash: 0 });
  });
});

// ── Position sizing calculator ──────────────────────────────────────────────
// Portfolio value (₪ or $) × desired % → converted to USD → floored into whole
// shares, then checked against the category target and available cash. A wrong
// number here is a wrong order, so the failure modes matter as much as the
// happy path.
const { invPositionSize } = load('invPositionSize');

const sizing = (o = {}) => invPositionSize({
  portfolioValue: 50000, portfolioCurrency: '₪', fxRate: 2.95,
  pctOfPortfolio: 10, price: 320, stop: 0,
  portfolioTotalUsd: 20000, catCostUsd: 0, catTargetFrac: 0.6,
  cashUsd: 100000, ...o,
});

describe('invPositionSize — shares from a percentage of the portfolio', () => {
  test('reproduces the reference calculation exactly', () => {
    // 50,000₪ × 10% = 5,000₪ ; ÷ 2.95 = $1,694.92 ; ÷ $320 = 5.29 → 5
    const r = sizing();
    assert.equal(Math.round(r.amountUsd * 100) / 100, 1694.92);
    assert.equal(r.shares, 5);
  });

  test('a dollar portfolio is not converted', () => {
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 1694.92, pctOfPortfolio: 100 });
    assert.equal(r.shares, 5, 'the fx rate must not be applied to a $ portfolio');
  });

  test('shares are floored, never rounded up past the budget', () => {
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 1000, pctOfPortfolio: 100, price: 300 });
    assert.equal(r.shares, 3, '3.33 shares must floor to 3');
    assert.ok(r.shares * 300 <= 1000, 'the order can never exceed the budget');
  });

  test('a fraction above half still rounds DOWN, not to the nearest', () => {
    // $570 at $100 is 5.7 shares. Rounding to nearest buys 6 for $600 — $30 more
    // than the budget allows. Only flooring keeps the order inside it.
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 570, pctOfPortfolio: 100, price: 100 });
    assert.equal(r.shares, 5, '5.7 must floor to 5, never round to 6');
    assert.ok(r.positionUsd <= 570, 'the order must never exceed the budget');
  });

  test('the actual percentage reflects the floored share count', () => {
    // The reference calculator stops at the requested %, hiding the gap the
    // rounding leaves. 5 × $320 = $1,600 of a $20,000 portfolio is 8%, not 10%.
    const r = sizing({ portfolioTotalUsd: 20000 });
    assert.equal(r.positionUsd, 1600);
    assert.equal(r.actualPct, 8);
  });

  test('a missing fx rate yields no share count at all', () => {
    // Guessing a rate here would size a real order off an invented number.
    for (const bad of [0, null, undefined, NaN]) {
      const r = sizing({ fxRate: bad });
      assert.equal(r.shares, null, `rate ${bad} must not produce a quantity`);
      assert.equal(r.error, 'no-fx');
    }
  });

  test('a dollar portfolio still works with no fx rate', () => {
    const r = sizing({ portfolioCurrency: '$', fxRate: null, portfolioValue: 1000, pctOfPortfolio: 100, price: 100 });
    assert.equal(r.shares, 10, 'no conversion is needed, so no rate is needed');
    assert.equal(r.error, null);
  });
});

describe('invPositionSize — the three caps', () => {
  test('flags a buy that overshoots the category target', () => {
    // Blue target 60% of $20,000 = $12,000, already $11,800 deep: $200 of room.
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 10,
                       price: 100, catCostUsd: 11800 });
    assert.equal(r.catRoomUsd, 200);
    assert.equal(r.withinTarget, false);
    assert.equal(r.maxSharesByTarget, 2);
  });

  test('a stop reports what it costs at the sized quantity', () => {
    // stop $80 on a $100 entry risks $20/share; 20 shares is $400, i.e. 2% of a
    // $20,000 portfolio. Reported, not enforced — sizing no longer caps on it.
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 10,
                       price: 100, stop: 80 });
    assert.equal(r.riskUsd, 400);
    assert.equal(r.riskPct, 2);
  });

  test('no stop means no risk figure', () => {
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 10, price: 100 });
    assert.equal(r.riskUsd, null);
    assert.equal(r.riskPct, null);
  });

  test('a stop above the entry price is ignored rather than negated', () => {
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 10,
                       price: 100, stop: 120 });
    assert.equal(r.riskUsd, null, 'a stop above entry is not a -$20/share gain');
  });

  test('cash on hand caps the suggestion', () => {
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 50,
                       price: 100, cashUsd: 450 });
    assert.equal(r.maxSharesByCash, 4);
    assert.equal(r.withinCash, false);
  });

  test('the suggestion is the tighter of the two caps', () => {
    // target room 2000 -> 20 shares, cash 700 -> 7. Cash wins.
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 50,
                       price: 100, stop: 80, catCostUsd: 10000, cashUsd: 700 });
    assert.equal(r.maxSharesByTarget, 20);
    assert.equal(r.maxSharesByCash, 7);
    assert.equal(r.suggestedShares, 7);
  });

  test('a fully allocated category suggests nothing rather than a negative', () => {
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 10,
                       price: 100, catCostUsd: 99999 });
    assert.equal(r.suggestedShares, 0);
    assert.ok(r.maxSharesByTarget >= 0, 'an overfull category must not go negative');
  });
});

describe('invAccumulate / invDonutPcts — uncategorised holdings', () => {
  test('a holding with no category lands in its own bucket, not nowhere', () => {
    // It counts toward totalCost either way, so excluding it from every bucket
    // made real money invisible in the allocation view.
    const r = invAccumulate([holding({ cat: '' }), holding({ cat: 'blue' })]);
    assert.equal(r.byCat.none, 1000);
    assert.equal(r.byCat.blue, 1000);
    assert.equal(r.byCat.none + r.byCat.blue, r.totalCost, 'buckets must account for all cost');
  });

  test('an unknown category string is bucketed rather than dropped', () => {
    const r = invAccumulate([holding({ cat: 'purple' })]);
    assert.equal(r.byCat.none, 1000);
  });

  test('uncategorised cost takes room on the donut', () => {
    const p = invDonutPcts({ blue: 2000, green: 0, yellow: 0, none: 6000 }, 10000, 10000);
    assert.equal(p.none, 60);
    assert.equal(p.cash, 20, 'cash gets only the 20% the allocations leave');
    assert.ok(p.blue + p.green + p.yellow + p.none + p.cash <= 100.0001);
  });

  test('the ring never sums past 100 even when over-allocated', () => {
    const p = invDonutPcts({ blue: 6000, green: 5500, yellow: 0, none: 3000 }, 10000, 5000);
    assert.equal(p.cash, 0);
    assert.ok(p.blue + p.green + p.yellow + p.none >= 100, 'the overflow is real');
  });
});

// ── Scaling into a position in tranches ─────────────────────────────────────
const { invSplitEntries } = load('invSplitEntries');
const { invBuyInto } = load('invBuyInto');

describe('invSplitEntries — splitting a buy into N entries', () => {
  test('an even split gives every entry the same size', () => {
    const p = invSplitEntries(60, 100, 3);
    assert.deepEqual(p.map(e => e.shares), [20, 20, 20]);
    assert.deepEqual(p.map(e => e.usd), [2000, 2000, 2000]);
  });

  test('the entries always sum back to the total — never more', () => {
    // 62 / 3 = 20.67. Rounding each tranche up would buy 63 shares: one more
    // than the sizing allowed.
    for (const [total, n] of [[62, 3], [10, 3], [7, 4], [100, 7], [5, 5], [1, 3]]) {
      const p = invSplitEntries(total, 50, n);
      assert.equal(p.reduce((s, e) => s + e.shares, 0), total, `${total} split ${n} ways`);
    }
  });

  test('the remainder goes to the earliest entries, largest first', () => {
    const p = invSplitEntries(10, 100, 3);
    assert.deepEqual(p.map(e => e.shares), [4, 3, 3]);
  });

  test('more entries than shares yields no zero-share entries', () => {
    // Asking to split 2 shares into 5 buys cannot produce 5 real orders.
    const p = invSplitEntries(2, 100, 5);
    assert.equal(p.length, 2);
    assert.ok(p.every(e => e.shares > 0));
  });

  test('one entry is the whole position', () => {
    assert.deepEqual(invSplitEntries(37, 10, 1), [{ shares: 37, usd: 370 }]);
  });

  test('zero shares or a nonsense count yields nothing rather than NaN', () => {
    for (const args of [[0, 100, 3], [10, 100, 0], [10, 100, -2], [null, 100, 3]]) {
      const p = invSplitEntries(...args);
      assert.ok(Array.isArray(p) && p.length === 0, `args ${JSON.stringify(args)}`);
    }
  });
});

// ── Reading the typed portfolio total ───────────────────────────────────────
const { invParseTotal } = load('invParseTotal');

describe('invParseTotal — the total is typed, not picked', () => {
  test('thousands separators survive', () => {
    // The field is type="text" so the user can type "32,253". `+"32,253"` is
    // NaN, and NaN||0 is 0 — which blanked every bar, every percent and the
    // free-cash figure on the whole panel.
    assert.equal(invParseTotal('32,253'), 32253);
    assert.equal(invParseTotal('100,000'), 100000);
    assert.equal(invParseTotal('1,234,567'), 1234567);
  });

  test('a plain number is unchanged', () => {
    assert.equal(invParseTotal('32253'), 32253);
    assert.equal(invParseTotal('32253.75'), 32253.75);
    assert.equal(invParseTotal(32253), 32253);
  });

  test('currency marks and spaces are stripped', () => {
    for (const raw of ['$32,253', '₪32,253', ' 32,253 ']) {
      assert.equal(invParseTotal(raw), 32253, raw);
    }
  });

  test('nothing usable reads as zero, never NaN', () => {
    for (const raw of ['', null, undefined, 'abc', '-5', '1.2.3']) {
      const v = invParseTotal(raw);
      assert.ok(Number.isFinite(v) && v >= 0, `${raw} → ${v}`);
    }
  });
});

// ── The stop alert on the investments table ────────────────────────────────
const { invStopHit } = load('INV_STOP_FACTOR', 'invStopHit');

describe('invStopHit — price at or under 8% below entry', () => {
  test('at the stop and below it counts, above it does not', () => {
    assert.equal(invStopHit(92, 100), true);
    assert.equal(invStopHit(80, 100), true);
    assert.equal(invStopHit(92.01, 100), false);
  });
  test('no entry or no quote is never a hit', () => {
    assert.equal(invStopHit(50, 0), false);
    assert.equal(invStopHit(0, 100), false);
    assert.equal(invStopHit(NaN, 100), false);
  });
});

// ── What the stop costs on each tranche ─────────────────────────────────────
const { invTrancheRisk } = load('invTrancheRisk');

describe('invTrancheRisk — loss at the stop, per entry', () => {
  test('each entry loses its own shares times the stop distance', () => {
    const parts = invSplitEntries(60, 100, 3);
    const risk = invTrancheRisk(parts, 100, 95);
    assert.deepEqual(risk.map(r => r.loss), [100, 100, 100]);
  });

  test('the cumulative loss is what is on the line after each fill', () => {
    // The stop does not wait for the last entry. After two of three tranches
    // are filled, a stop hit costs both of them — showing only the per-tranche
    // number would understate the exposure at every point but the first.
    const parts = invSplitEntries(60, 100, 3);
    const risk = invTrancheRisk(parts, 100, 95);
    assert.deepEqual(risk.map(r => r.cum), [100, 200, 300]);
  });

  test('the total loss matches sizing the whole position at once', () => {
    const parts = invSplitEntries(37, 20, 4);
    const risk = invTrancheRisk(parts, 20, 18);
    assert.equal(risk[risk.length - 1].cum, 37 * 2);
  });

  test('an uneven split charges the bigger first entry more', () => {
    const parts = invSplitEntries(10, 100, 3);   // 4 / 3 / 3
    const risk = invTrancheRisk(parts, 100, 90);
    assert.deepEqual(risk.map(r => r.loss), [40, 30, 30]);
  });

  test('no stop, or a stop at or above entry, states no loss at all', () => {
    const parts = invSplitEntries(60, 100, 3);
    for (const stop of [0, null, undefined, 100, 120, -5]) {
      assert.deepEqual(invTrancheRisk(parts, 100, stop), [], `stop ${stop}`);
    }
  });
});

describe('invPositionSize — hostile price input', () => {
  test('invalid budgets and exchange rates cannot produce share quantities', () => {
    for (const overrides of [{portfolioValue:-100}, {portfolioValue:Infinity}, {pctOfPortfolio:-10}, {pctOfPortfolio:Infinity}, {fxRate:-3}, {fxRate:Infinity}]) {
      const r = sizing(overrides);
      assert.equal(r.shares, null, JSON.stringify(overrides));
      assert.ok(r.error);
    }
  });
  test('a negative price is refused, not turned into negative shares', () => {
    // min="0" on the input is not enforced. Unguarded this produced shares:-200
    // with a positive $10,000 position, and suggestedShares then exceeded two caps.
    const r = sizing({ portfolioCurrency: '$', portfolioValue: 100000, pctOfPortfolio: 10, price: -50 });
    assert.equal(r.shares, null);
    assert.equal(r.error, 'no-price');
  });

  test('a non-finite price is refused rather than rendering NaN', () => {
    for (const bad of [Infinity, -Infinity, NaN]) {
      const r = sizing({ portfolioCurrency: '$', portfolioValue: 100000, pctOfPortfolio: 10, price: bad });
      assert.equal(r.shares, null, `price ${bad}`);
      assert.equal(r.error, 'no-price');
    }
  });

  test('the suggestion never exceeds any individual cap', () => {
    for (const price of [1, 7.5, 100, 999]) {
      const r = sizing({ portfolioCurrency: '$', portfolioValue: 20000, pctOfPortfolio: 50,
                         price, stop: price * 0.9, catCostUsd: 3000, cashUsd: 5000 });
      for (const cap of ['maxSharesByTarget', 'maxSharesByCash']) {
        if (r[cap] !== null) assert.ok(r.suggestedShares <= r[cap], `${cap} at price ${price}`);
      }
      assert.ok(r.suggestedShares >= 0);
    }
  });
});

describe('allocation basis — invested and cash close at 100%', () => {
  test('value-based buckets plus cash fill the ring exactly', () => {
    // The whole point of moving off cost basis: on cost, a portfolio holding
    // unrealised gains left a slice of the ring belonging to nothing.
    const r = invAccumulate([
      holding({ cat: 'blue',  entryShares: 10, entryPrice: 100, currentPrice: 150 }),
      holding({ cat: 'green', entryShares: 10, entryPrice: 100, currentPrice: 120 }),
    ]);
    const total = 5000;
    const cash = Math.max(0, total - r.totalCurrentValue);
    const p = invDonutPcts(r.byCatValue, total, cash);
    const sum = p.blue + p.green + p.yellow + p.none + p.cash;
    assert.ok(Math.abs(sum - 100) < 1e-9, `ring sums to ${sum}, not 100`);
  });

  test('cost basis is what understated a category that had run up', () => {
    // Guards the reason for the change: 79% by value vs 57.6% by cost was the
    // gap that let the panel invite a buy into an over-weight category.
    const r = invAccumulate([holding({ cat: 'blue', entryShares: 10, entryPrice: 100, currentPrice: 150 })]);
    assert.equal(r.byCat.blue, 1000);
    assert.equal(r.byCatValue.blue, 1500);
    assert.ok(r.byCatValue.blue > r.byCat.blue);
  });
});

// ── Realtime echo suppression ───────────────────────────────────────────────
// Suppression exists so a tab ignores the echo of its own write. It used to be
// one shared window for every table, which meant a trades sync also muted the
// investments and missed handlers: a genuine change from another device that
// landed inside someone else's window was dropped and never reloaded.
const rt = () => load('_rtSuppressUntil', '_rtSuppress', '_rtMuted');
const TABLES = ['trades', 'missed_opportunities', 'investments'];

describe('realtime suppression is per table', () => {
  test('a write mutes its own table', () => {
    for (const t of TABLES) {
      const m = rt();
      m._rtSuppress(t);
      assert.equal(m._rtMuted(t), true, t);
    }
  });

  test('a write never mutes another table', () => {
    for (const written of TABLES) {
      const m = rt();
      m._rtSuppress(written);
      for (const other of TABLES.filter(t => t !== written)) {
        assert.equal(m._rtMuted(other), false,
          `writing ${written} must not mute ${other}`);
      }
    }
  });

  test('nothing is muted before any write', () => {
    const m = rt();
    for (const t of TABLES) assert.equal(m._rtMuted(t), false, t);
  });

  test('the window expires', () => {
    const m = rt();
    m._rtSuppress('trades', -1);
    assert.equal(m._rtMuted('trades'), false, 'an elapsed window no longer mutes');
  });

  test('a longer window is not shortened by a later short one', () => {
    // Two writes in flight: the second must not cut the first one's window
    // short, or the first write's echo arrives unsuppressed and reloads.
    const m = rt();
    m._rtSuppress('trades', 10000);
    m._rtSuppress('trades', 1);
    assert.equal(m._rtMuted('trades'), true);
  });

  test('an unknown table reads as not muted rather than throwing', () => {
    const m = rt();
    assert.equal(m._rtMuted('no_such_table'), false);
  });
});

// ── flexParseXML: the two merge paths must agree ────────────────────────────
// ibOrderID is authoritative when present and the time/price heuristic is the
// fallback, so the same statement has to parse identically either way. Where
// they disagree, one of them is wrong — and it was the authoritative one.
const stripOrderIds = x => x.replace(/ ibOrderID="[^"]*"/g, '');

describe('flexParseXML — order id and heuristic agree', () => {
  // Selling 100 against a 60-share long: IBKR reports one "C" fill for 60 and
  // one "O" fill for 40 under a single ibOrderID.
  const reversal = xmlOf(
    fill({ tradeID: 'p0', ibOrderID: '900', buySell: 'BUY',  quantity: '60', tradePrice: '10',
           dateTime: '20260801;093000', openCloseIndicator: 'O' }),
    fill({ tradeID: 'p1', ibOrderID: '901', buySell: 'SELL', quantity: '60', tradePrice: '11',
           dateTime: '20260801;150000', openCloseIndicator: 'C' }),
    fill({ tradeID: 'p2', ibOrderID: '901', buySell: 'SELL', quantity: '40', tradePrice: '11',
           dateTime: '20260801;150000', openCloseIndicator: 'O' }),
  );

  const shape = out => out.map(t => [t.symbol, t.ls, t.shares, t.entryPrice, t.closedShares || 0, !!t._orphanClose]);

  test('a reversal order opens the new side instead of a phantom close', () => {
    const out = flexParseXML(reversal);
    assert.equal(out.length, 2);
    assert.deepEqual(shape(out), [['TST', 'L', 60, 10, 60, false], ['TST', 'S', 40, 11, 0, false]]);
  });

  test('the order-id path matches the heuristic path exactly', () => {
    assert.deepEqual(shape(flexParseXML(reversal)), shape(flexParseXML(stripOrderIds(reversal))));
  });

  test('opposite sides sharing one order id are not welded together', () => {
    // Grouping on the id alone turned a completed round trip into a single
    // 100-share long at the average of the two prices.
    const out = flexParseXML(xmlOf(
      fill({ tradeID: 'q1', ibOrderID: '5', buySell: 'BUY',  quantity: '50', tradePrice: '10',
             dateTime: '20260801;100000', openCloseIndicator: 'O' }),
      fill({ tradeID: 'q2', ibOrderID: '5', buySell: 'SELL', quantity: '50', tradePrice: '11',
             dateTime: '20260801;100001', openCloseIndicator: 'C' }),
    ));
    assert.equal(out.length, 1);
    assert.equal(out[0].shares, 50, 'a buy and a sell must not merge into 100 shares');
    assert.equal(out[0].exitPrice, 11, 'the round trip must close, not stay open');
  });
});

describe('flexParseXML — rows that are not positions', () => {
  test('an FX pair is rejected even with no assetCategory attribute', () => {
    // Flex only emits assetCategory when "Asset Class" is selected, so the
    // category test fails open and USD.ILS came back as a 3014-share holding.
    const bare = '<FlexQueryResponse><Trade symbol="USD.ILS" dateTime="20260806;100000" ' +
                 'buySell="BUY" quantity="3014" tradePrice="3.31" tradeID="x1" /></FlexQueryResponse>';
    assert.deepEqual(flexParseXML(bare), []);
  });

  test('a real ticker containing a dot still imports', () => {
    assert.equal(flexParseXML(xmlOf(fill({ symbol: 'BRK.B' })))[0].symbol, 'BRK.B');
  });
});

describe('flexParseXML — a dateTime with no time part', () => {
  test('same-day fills at different prices are not merged without a clock', () => {
    // No time part parses to second 0 for every fill, so the <=2s proximity
    // test passes trivially and the merge degrades to "same day, near price".
    const out = flexParseXML(xmlOf(
      fill({ tradeID: 'w1', dateTime: '20260806', quantity: '100', tradePrice: '10.00', openCloseIndicator: 'O' }),
      fill({ tradeID: 'w2', dateTime: '20260806', quantity: '100', tradePrice: '10.01', openCloseIndicator: 'O' }),
    ));
    assert.equal(out.length, 2, 'two deliberate entries must stay two');
  });
});

// ── saveTrade's closed-volume guards ────────────────────────────────────────
// saveTrade is welded to the DOM and Supabase, so these are guard checks: they
// prove the conditions were not deleted, not that the behaviour is right.
describe('saveTrade guards the closed-volume invariants', () => {
  const src = extractFunction('saveTrade');

  test('still rejects closing more than was bought', () => {
    assert.match(src, /\(\+data\.closedShares \|\| 0\) > \(\+data\.shares \|\| 0\)/);
  });

  test('rejects a closed row whose volume is unaccounted for', () => {
    // The mirror of the above, which understates instead of overstating: a row
    // reads as closed everywhere while P&L covers only part of the position.
    assert.match(src, /data\.closeDate && \+data\.exitPrice > 0 && !legShares/);
    assert.match(src, /\(\+data\.closedShares \|\| 0\) < \(\+data\.shares \|\| 0\)/);
  });

  test('rejects partial legs that exceed the closed volume', () => {
    // calcPL derives the final leg as closedShares - sum(legs); a negative
    // result is skipped, so the surplus leg vanishes from P&L.
    assert.match(src, /legShares > \(\+data\.closedShares \|\| \+data\.shares \|\| 0\)/);
  });
});

// ── Open positions must not be counted as results ───────────────────────────
// calcTotal on an open position is -commission. stats() has excluded those
// since it was written; the calendar, the day modal, the overview trend and the
// cumulative chart all summed unfiltered, so opening a position made the month
// slightly negative and the equity curve step down.
describe('aggregations count realised P&L only', () => {
  const open   = { ls:'L', entryDate:'2026-02-03', entryPrice:10, shares:100, closedShares:null, exitPrice:null, commission:2.5, ecn:0, t:[] };
  const closed = { ls:'L', entryDate:'2026-02-04', closeDate:'2026-02-05', entryPrice:10, shares:100, closedShares:100, exitPrice:11, commission:2.5, ecn:0, t:[] };

  test('an open position scores as a loss when counted', () => {
    // The premise of the bug: this is why an unfiltered sum drifts.
    assert.equal(calcTotal(open), -2.5);
    assert.equal(isClosed(open), false);
    assert.equal(isClosed(closed), true);
  });

  test('the calendar sums only closed trades', () => {
    const src = extractFunction('renderCalendar');
    assert.match(src, /const realised = arr => arr\.filter\(isClosed\)/);
    assert.match(src, /realised\(allMonthTrades\)\.reduce/, 'month total');
    assert.match(src, /realised\(dt\)\.reduce/,             'day cell');
    assert.match(src, /realised\(wTrades\)\.reduce/,        'week total');
    assert.match(src, /realised\(allMonthTrades\)\.filter\(t => calcTotal\(t\) > 0\)/, 'win count');
  });

  test('the day modal, the trend and the equity curve filter too', () => {
    assert.match(extractFunction('showCalDayModal'), /all\.filter\(isClosed\)\.reduce/);
    assert.match(extractFunction('renderOverview'),  /trades\.filter\(isClosed\)\.forEach/);
    assert.match(extractFunction('renderCumChart'),  /trades\.filter\(isClosed\)\.forEach/);
  });
});

// ── The statistics screen must use one closed-test ──────────────────────────
// stats() and advancedStats() filter on isClosed(); renderStatistics built its
// own `closed` array from `exitPrice > 0 && closedShares > 0`. Both feed KPIs
// shown side by side, so a row accepted by one test and not the other made
// win-rate and profit-factor describe different sets of trades.
describe('statistics KPIs share one population', () => {
  const { advancedStats } = load('calcPL', 'calcTotal', 'isClosed', 'tradeDays', 'advancedStats');

  test('renderStatistics filters with isClosed', () => {
    const src = extractFunction('renderStatisticsContent');
    assert.match(src, /const closed\s+= trades\.filter\(isClosed\)/);
    assert.doesNotMatch(src, /exitPrice > 0 && t\.closedShares > 0/);
  });

  test('a partial close counts for both, not just one', () => {
    // Closed by isClosed (it has legs) but carries no exitPrice, so the old
    // renderStatistics test dropped it out of profit-factor and drawdown while
    // stats() still counted it in the win rate.
    const partial = { ls:'L', entryDate:'2026-03-02', entryPrice:10, shares:100,
                      closedShares:40, exitPrice:null, commission:0, ecn:0,
                      t:[{ shares:40, price:12 }] };
    assert.equal(isClosed(partial), true);
    assert.equal(stats([partial]).nClosed, 1);
    assert.ok(calcTotal(partial) > 0);
  });

  test('break-even is a loss for the win rate and for avgLoss alike', () => {
    const flat = { ls:'L', entryDate:'2026-03-03', closeDate:'2026-03-04', entryPrice:10,
                   shares:100, closedShares:100, exitPrice:10, commission:0, ecn:0, t:[] };
    const win  = { ls:'L', entryDate:'2026-03-05', closeDate:'2026-03-06', entryPrice:10,
                   shares:100, closedShares:100, exitPrice:11, commission:0, ecn:0, t:[] };
    const loss = { ls:'L', entryDate:'2026-03-07', closeDate:'2026-03-08', entryPrice:10,
                   shares:100, closedShares:100, exitPrice:9, commission:0, ecn:0, t:[] };
    assert.equal(calcTotal(flat), 0);
    const rows = [flat, win, loss];
    const st  = stats(rows);
    const adv = advancedStats(rows);
    assert.equal(st.losses, 2, 'break-even counts against the win rate');
    // Expectancy is wr*avgWin + (1-wr)*avgLoss, and both halves have to agree
    // on who the losers are. With avgLoss averaged over < 0 only, the flat
    // trade shrank the win rate to 1/3 while the remaining 2/3 was charged at
    // the full -100 of the one real loss — a trade that cost nothing was
    // priced as an average-sized loser.
    assert.equal(adv.avgLoss, -50, 'the flat trade dilutes the average loss');
    assert.ok(Math.abs((st.wr / 100 * adv.avgWin) + ((1 - st.wr / 100) * adv.avgLoss)) < 1e-9);
  });
});

describe('Interactive Israel (TLG) file import', () => {
  // tlgParse is welded to the DOM only for its status/preview elements, and it
  // stores the parsed trades on window before touching either — so with those
  // stubbed it runs headless and the matching can be tested for real.
  const runTlg = text => {
    const win = {};
    const factory = new Function('document', 'window', 'calcPL',
      `${extractFunction('tlgParse')}\ntlgParse(arguments[3]); return window._tlgPending;`);
    return factory({ getElementById: () => null }, win, () => 0, text) || [];
  };
  // STK_TRD|OrderID|Symbol|Name|Exchange|Action|OC|Date|Time|Currency|Qty|Mult|Price|Value|Commission
  const tlgFill = (sym, action, oc, date, qty, price, comm, time = '100000') =>
    `STK_TRD|1|${sym}|${sym} Inc|SMART|${action}|${oc}|${date}|${time}|USD|${qty}|1|${price}|0|${comm}|`;

  test('one sell cannot close two separate buys', () => {
    // The matcher bucketed fills into buys/sells and, for every buy, scanned the
    // whole sells list for anything dated on or after it. Nothing was consumed,
    // so both buys closed against the same sell: the P&L and that sell's
    // commission were each counted twice.
    const trades = runTlg([
      tlgFill('AAPL', 'BUY',  'O', '20260801', 100, 100, 1),
      tlgFill('AAPL', 'BUY',  'O', '20260802', 100, 110, 1),
      tlgFill('AAPL', 'SELL', 'C', '20260803', 100, 120, 1),
    ].join('\n'));
    assert.equal(trades.length, 2, 'two buys are two positions');
    const closed = trades.filter(t => t.closedShares > 0);
    assert.equal(closed.length, 1, 'only 100 shares were sold, so only one lot closed');
    assert.equal(trades.reduce((a, t) => a + t.closedShares, 0), 100,
      'total closed volume cannot exceed what was actually sold');
    // FIFO: the first lot is the one that closed.
    assert.equal(closed[0].entryPrice, 100);
    assert.equal(closed[0].exitPrice, 120);
    assert.equal(trades.reduce((a, t) => a + t.commission, 0), 3,
      'each fill is charged once across all the lots it touched');
  });

  test('a lot depletes as it is closed, so it cannot be closed twice', () => {
    // Without decrementing the lot's remaining size, the second sell sees the
    // full original 100 again and closes 60 more — 120 closed against a
    // 100-share position, which is the closed_shares > shares defect that
    // overstates P&L directly.
    const trades = runTlg([
      tlgFill('IBM', 'BUY',  'O', '20260801', 100, 10, 0),
      tlgFill('IBM', 'SELL', 'C', '20260802', 60, 12, 0),
      tlgFill('IBM', 'SELL', 'C', '20260803', 60, 13, 0),
    ].join('\n'));
    const long = trades.find(t => t.ls === 'L');
    assert.equal(long.shares, 100);
    assert.equal(long.closedShares, 100, 'a 100-share lot cannot close 120');
    assert.ok(long.closedShares <= long.shares + 1e-9);
    // The 20 shares the second sell had left over are a new short.
    const short = trades.find(t => t.ls === 'S');
    assert.ok(short, 'the unmatched remainder must open a short, not vanish');
    assert.equal(short.shares, 20);
  });

  test('one fill closing two lots splits its commission between them', () => {
    // The fill is charged a single commission for its whole size. Giving each
    // lot the full amount inflates costs by a factor of however many lots the
    // sell happened to span.
    const trades = runTlg([
      tlgFill('KO', 'BUY',  'O', '20260801', 50, 10, 0),
      tlgFill('KO', 'BUY',  'O', '20260802', 50, 11, 0, '110000'),
      tlgFill('KO', 'SELL', 'C', '20260803', 100, 12, 2),
    ].join('\n'));
    assert.equal(trades.length, 2);
    assert.equal(trades.reduce((a, t) => a + t.commission, 0), 2,
      'the sell was charged $2 once, not $2 per lot it closed');
    assert.equal(trades[0].commission, 1);
    assert.equal(trades[1].commission, 1);
  });

  test('a short position survives the import', () => {
    // ls was hardcoded to 'L' and every SELL went into the sells bucket, so a
    // short never became a position at all.
    const trades = runTlg([
      tlgFill('TSLA', 'SELL', 'O', '20260801', 50, 300, 1),
      tlgFill('TSLA', 'BUY',  'C', '20260802', 50, 280, 1),
    ].join('\n'));
    assert.equal(trades.length, 1);
    assert.equal(trades[0].ls, 'S');
    assert.equal(trades[0].shares, 50);
    assert.equal(trades[0].closedShares, 50);
    assert.equal(trades[0].entryPrice, 300);
    assert.equal(trades[0].exitPrice, 280);
  });

  test('an explicit Open marker never consumes an existing lot', () => {
    const trades = runTlg([
      tlgFill('NVDA', 'BUY',  'O', '20260801', 10, 100, 0),
      tlgFill('NVDA', 'SELL', 'O', '20260802', 10, 120, 0),
    ].join('\n'));
    assert.equal(trades.length, 2, 'the second fill is a new short, not a close');
    assert.equal(trades[1].ls, 'S');
    assert.equal(trades[0].closedShares, 0, 'the long must stay open');
  });

  test('a multi-leg exit leaves the final leg to exitPrice, not targets', () => {
    // closedShares is TOTAL closed volume and calcPL prices the remainder
    // (closedShares - sum(t[].shares)) at exitPrice, so listing every leg as a
    // target makes the remainder zero and the last leg disappears from P&L.
    const trades = runTlg([
      tlgFill('X', 'BUY',  'O', '20260801', 100, 10, 0),
      tlgFill('X', 'SELL', 'C', '20260802',  40, 12, 0),
      tlgFill('X', 'SELL', 'C', '20260803',  60, 14, 0),
    ].join('\n'));
    assert.equal(trades.length, 1);
    const t = trades[0];
    assert.equal(t.closedShares, 100);
    assert.equal(t.exitPrice, 14);
    assert.deepEqual(t.targets, [{ shares: 40, price: 12 }]);
    assert.equal(calcPL({ ...t, t: t.targets }), 320,
      '(12-10)*40 + (14-10)*60 — the final leg must still be priced');
  });

  test('fills are matched chronologically, not in file order', () => {
    const trades = runTlg([
      tlgFill('MU', 'SELL', 'C', '20260805', 10, 120, 0),
      tlgFill('MU', 'BUY',  'O', '20260801', 10, 100, 0, '090000'),
    ].join('\n'));
    assert.equal(trades.length, 1, 'the out-of-order sell still closes the buy');
    assert.equal(trades[0].closedShares, 10);
  });

  test('a partial close leaves the rest of the lot open', () => {
    const trades = runTlg([
      tlgFill('SOFI', 'BUY',  'O', '20260801', 90, 18, 0),
      tlgFill('SOFI', 'SELL', 'C', '20260802', 25, 19, 0),
    ].join('\n'));
    assert.equal(trades.length, 1);
    assert.equal(trades[0].shares, 90);
    assert.equal(trades[0].closedShares, 25);
    assert.equal(trades[0].targets.length, 0, 'a single leg belongs to exitPrice');
  });
});

// The personal STEM model approximates Minervini's, whose public description
// has two components: how many focus-list names closed down over the rolling
// 5-day window, AND how they are cumulatively performing. The first version
// shipped fetched the cumulative figure and then ignored it, so a book where
// only a few names were down but those names were collapsing still read green.
describe('personal STEM regime', () => {
  const { computePersonalStemState } = load('computePersonalStemState');

  test('a collapsing book is red even when few names are down', () => {
    assert.equal(computePersonalStemState(25, -3), 'red',
      'the cumulative-performance half must be able to force red on its own');
  });

  test('green needs both halves: few down AND the book up', () => {
    assert.equal(computePersonalStemState(25, 1.5), 'green');
    assert.equal(computePersonalStemState(25, 0), 'orange',
      'a flat book is not the easy-dollar environment green is meant to mean');
  });

  test('the down-count threshold is the 60% the model actually cites', () => {
    assert.equal(computePersonalStemState(60, 0.1), 'red');
    assert.equal(computePersonalStemState(59, 0.1), 'orange');
  });

  test('no data reads as unknown rather than a regime', () => {
    assert.equal(computePersonalStemState(null, null), null);
  });
});

// A market-environment model read off one or two symbols is that stock's week
// restated as a market verdict. The watchlist is empty for most users and the
// journal may hold a single open position, which is exactly the case that
// produced a confident-looking "100% positive" off n=1 in production.
describe('personal STEM sample size', () => {
  const { computePersonalStemState, PSTEM_MIN_SAMPLE } = load('PSTEM_MIN_SAMPLE', 'computePersonalStemState');

  test('a single-symbol focus list cannot produce a regime', () => {
    assert.equal(computePersonalStemState(0, 2.4, 1), 'thin',
      'n=1 at 100% positive is the exact case that shipped as a green "working" reading');
  });

  test('the guard lifts once the list is big enough', () => {
    assert.equal(computePersonalStemState(0, 2.4, PSTEM_MIN_SAMPLE), 'green');
    assert.equal(computePersonalStemState(0, 2.4, PSTEM_MIN_SAMPLE - 1), 'thin');
  });

  test('a thin sample outranks the regime thresholds', () => {
    assert.equal(computePersonalStemState(100, -9, 2), 'thin',
      'even an unambiguous red must not be reported off two symbols');
  });
});

// The live P&L card refetched quotes every 60s around the clock, including all
// night and all weekend when a US equity quote cannot move. The closed-market
// shortcut depends entirely on this predicate being right, including across the
// EST/EDT switch — a hardcoded UTC offset would silently drift by an hour.
describe('US market hours', () => {
  const { _isUSMarketOpen } = load('_isUSMarketOpen');
  const at = iso => _isUSMarketOpen(new Date(iso));

  test('the session opens at 09:30 ET, not before', () => {
    assert.equal(at('2026-08-26T13:25:00Z'), false, '09:25 ET is pre-market');
    assert.equal(at('2026-08-26T13:35:00Z'), true,  '09:35 ET is open');
  });

  test('the session closes at 16:00 ET', () => {
    assert.equal(at('2026-08-26T19:59:00Z'), true);
    assert.equal(at('2026-08-26T20:01:00Z'), false);
  });

  test('weekends are closed', () => {
    assert.equal(at('2026-08-29T15:00:00Z'), false, 'Saturday');
    assert.equal(at('2026-08-30T15:00:00Z'), false, 'Sunday');
  });

  test('daylight saving is handled by the timezone, not an offset', () => {
    assert.equal(at('2026-01-14T15:00:00Z'), true,
      '10:00 ET in January (EST) — a fixed EDT offset would read this as 11:00 and still pass, ' +
      'so pair it with the pre-open case below');
    assert.equal(at('2026-01-14T14:25:00Z'), false, '09:25 EST is pre-market');
  });

  test('midnight does not read as hour 24', () => {
    assert.equal(at('2026-08-26T04:00:00Z'), false);
  });
});

// A partial close leaves the rest of the lot open, so a row can be closed (it
// has realised P&L) and open (it still holds stock) at the same time. The
// open-position views tested `!exitPrice`, so setting any exit price at all made
// the still-held remainder invisible to live P&L, the STEM focus list and the
// exposure alert. Verified against raw IBKR Flex XML 2026-08-27: CRWV held 20
// shares while the journal's open-position views could only see 12.
describe('open positions include partial closes', () => {
  const { openShares, isOpenPosition } = load('openShares', 'isOpenPosition');
  const row = o => ({ symbol: 'CRWV', entryPrice: 99.77, shares: 15, ...o });

  test('a partially closed row is still an open position', () => {
    const t = row({ closedShares: 7, exitPrice: 102.82 });
    assert.equal(openShares(t), 8);
    assert.equal(isOpenPosition(t), true,
      'an exit price on a partial close must not hide the 8 shares still held');
  });

  test('a fully closed row is not an open position', () => {
    assert.equal(isOpenPosition(row({ closedShares: 15, exitPrice: 102.82 })), false);
  });

  test('an untouched position is open, with no closedShares recorded', () => {
    assert.equal(openShares(row({})), 15);
    assert.equal(isOpenPosition(row({})), true);
  });

  test('deleted, unnamed and zero-price rows are never open positions', () => {
    assert.equal(isOpenPosition(row({ deleted: true })), false);
    assert.equal(isOpenPosition(row({ symbol: '' })), false);
    assert.equal(isOpenPosition(row({ entryPrice: 0 })), false);
  });

  test('closing more than was bought does not read as a negative open position', () => {
    assert.equal(isOpenPosition(row({ closedShares: 20 })), false);
  });
});

// The Kelly suggestion writes straight into the position sizer, so an inverted
// or mis-signed result recommends a LARGER position off a worse edge — the one
// failure mode here that costs real money. f* = W - (1-W)/R, halved.
describe('Kelly position sizing', () => {
  const { kellyHalfPct } = load('kellyHalfPct');

  test('reproduces the textbook fraction, halved', () => {
    // W=0.6, R=2 -> f* = 0.6 - 0.4/2 = 0.4 -> half-Kelly 20% -> capped at 10%
    assert.equal(kellyHalfPct(60, 200, -100), 10);
    // W=0.5, R=2 -> f* = 0.5 - 0.5/2 = 0.25 -> half-Kelly 12.5% -> capped
    assert.equal(kellyHalfPct(50, 200, -100), 10);
    // W=0.4, R=2 -> f* = 0.4 - 0.6/2 = 0.10 -> half-Kelly 5%, under the cap
    assert.ok(Math.abs(kellyHalfPct(40, 200, -100) - 5) < 1e-9);
  });

  test('a losing edge suggests nothing rather than the floor', () => {
    // W=0.3, R=1 -> f* = 0.3 - 0.7 = -0.4. Returning the 0.1% floor here would
    // recommend sizing into a system with negative expectancy.
    assert.equal(kellyHalfPct(30, 100, -100), null);
    assert.equal(kellyHalfPct(50, 100, -300), null, 'break-even-or-worse R');
  });

  test('a better edge never suggests a smaller size', () => {
    const worse = kellyHalfPct(45, 150, -100);
    const better = kellyHalfPct(55, 150, -100);
    assert.ok(better > worse, `${better} should exceed ${worse} — an inversion would flip these`);
  });

  test('the suggestion is always inside the sizer input range', () => {
    for (const [w, win, loss] of [[41, 110, -100], [70, 400, -100], [50, 101, -100]]) {
      const p = kellyHalfPct(w, win, loss);
      if (p === null) continue;
      assert.ok(p >= 0.1 && p <= 10, `${p}% is outside the 0.1-10 the input accepts`);
    }
  });

  test('missing or nonsense inputs yield nothing, never NaN', () => {
    assert.equal(kellyHalfPct(50, 100, 0), null, 'no losses recorded yet');
    assert.equal(kellyHalfPct(NaN, 100, -100), null);
    assert.equal(kellyHalfPct(150, 100, -100), null, 'a win rate over 100%');
  });
});

// The market-wide risk gauge (VIX + % of the 11 SPDR sectors above their own
// 50-day SMA). Distinct from the personal STEM above: this one reads indices,
// not the trader's focus list. breadthPct replaced CNN's McClellan-based rating
// on 2026-08-26 — the old field was a different metric wearing the same name.
describe('market risk regime', () => {
  const { computeStemState } = load('computeStemState');

  test('a VIX spike is red on its own', () => {
    assert.equal(computeStemState(35, 80), 'red', 'high VIX outranks healthy breadth');
  });

  test('collapsing breadth is red even with a calm VIX', () => {
    assert.equal(computeStemState(14, 35), 'red');
  });

  test('green needs calm VIX and broad participation together', () => {
    assert.equal(computeStemState(15, 72), 'green');
    assert.equal(computeStemState(15, 50), 'orange', 'calm but narrow is not green');
    assert.equal(computeStemState(25, 72), 'orange', 'broad but jumpy is not green');
  });

  test('no VIX reading means no regime at all', () => {
    assert.equal(computeStemState(null, 72), null);
  });

  test('a missing breadth reading never fabricates green', () => {
    assert.equal(computeStemState(15, null), 'orange',
      'without breadth the calm-VIX half alone must not clear the bar');
  });
});


describe('missedFollowThrough', () => {
  const { missedFollowThrough } = load('missedFollowThrough');

  test('finds the earliest trade on the same symbol after the missed date', () => {
    const missed = { sym: 'AAPL', date: '2026-01-05' };
    const trades = [
      { symbol: 'AAPL', entryDate: '2026-02-10' },
      { symbol: 'AAPL', entryDate: '2026-01-20' },
      { symbol: 'MSFT', entryDate: '2026-01-10' },
    ];
    assert.deepEqual(missedFollowThrough(missed, trades), { symbol: 'AAPL', entryDate: '2026-01-20' });
  });

  test('a trade on or before the missed date does not count as follow-through', () => {
    const missed = { sym: 'AAPL', date: '2026-01-05' };
    const trades = [{ symbol: 'AAPL', entryDate: '2026-01-05' }, { symbol: 'AAPL', entryDate: '2025-12-01' }];
    assert.equal(missedFollowThrough(missed, trades), null);
  });

  test('no matching symbol at all returns null', () => {
    assert.equal(missedFollowThrough({ sym: 'NVDA', date: '2026-01-05' }, [{ symbol: 'AAPL', entryDate: '2026-02-01' }]), null);
  });
});

// ── The live P&L card must always end up with a value on screen ─────────────
// Two calls that overlap (loadDB's renderOverview, then the broker auto-sync's
// renderOverview a moment later) could cancel each other: the second bumped
// _livePLToken and then bailed out at the freshness guard without writing, and
// the first — the only one that was going to paint — saw its token had moved on
// and returned silently. The card sat on "מחשב..." forever, and because the
// cache is only written on a successful paint, every later session repeated it.
describe('live P&L never leaves the card on its placeholder', () => {
  const PLACEHOLDER = 'kpi_calculating';

  function makeCard({ marketOpen = true, ovScope = 'all', db, quotes, captureUrl } = {}) {
    // extractFunction() slices from the `function` keyword, dropping the
    // leading `async` — put it back or the body's awaits are a syntax error.
    const src = 'async ' + extractFunction('_updateLivePL');
    const el  = { textContent: PLACEHOLDER, className: '' };
    const sub = { textContent: '' };
    const els = { 'kpi-live-pl': el, 'kpi-live-sub': sub,
                  'tab-overview': { classList: { contains: () => true } } };
    let releaseFetch;
    const gate = new Promise(r => { releaseFetch = r; });
    const scope = {
      document: { getElementById: id => els[id] || null, hidden: false },
      db: db || { stocks: [{ symbol: 'AAPL', shares: 10, closedShares: 0, entryPrice: 100, ls: 'L', type: 'stock' }], crypto: [] },
      ovScope,
      isOpenPosition: () => true,
      _isUSMarketOpen: () => marketOpen,
      _cryptoBaseSymbol: sym => String(sym).replace(/\.P$/i, '').replace(/(USDT|USD|BUSD)$/i, ''),
      _readLivePLCache: () => null,
      _writeLivePLCache: () => {},
      _paintLivePL: (e, s, total) => { e.textContent = String(total); },
      _getToken: async () => 'tok',
      t: k => k,
      SUPABASE_URL: 'https://example.test',
      fetch: async (url) => { if (captureUrl) captureUrl(url); await gate; return { json: async () => (quotes || { AAPL: { c: 110 } }) }; },
      _LIVE_PL_MIN_INTERVAL: 20000,
      _LIVE_PL_CLOSED_INTERVAL: 900000,
    };
    const names = Object.keys(scope);
    const factory = new Function(...names,
      `let _livePLToken = 0, _lastLivePLTs = 0, _lastLivePLSymbols = '';\n${src}\nreturn _updateLivePL;`);
    return { update: factory(...names.map(n => scope[n])), el, sub, releaseFetch };
  }

  const settle = () => new Promise(r => setTimeout(r, 0));

  test('a second overlapping call does not cancel the one that paints', async () => {
    const { update, el, releaseFetch } = makeCard();
    const first = update();          // loadDB's renderOverview
    await settle();                  // it has stamped the freshness marker and is awaiting the quote
    const second = update();         // the broker auto-sync's renderOverview
    releaseFetch();
    await Promise.all([first, second]);
    assert.notEqual(el.textContent, PLACEHOLDER,
      'card still shows the "calculating" placeholder — both calls returned without writing');
    assert.equal(el.textContent, '100');   // 10 shares × (110 − 100)
  });

  test('a closed market does not keep the placeholder up either', async () => {
    const { update, el, releaseFetch } = makeCard({ marketOpen: false });
    const first = update();
    await settle();
    const second = update(true);
    releaseFetch();
    await Promise.all([first, second]);
    assert.notEqual(el.textContent, PLACEHOLDER);
  });

  test('a single uncontested call still paints', async () => {
    const { update, el, releaseFetch } = makeCard();
    releaseFetch();
    await update();
    assert.equal(el.textContent, '100');
  });

  // The card used to always sum stock+crypto together, ignoring the ovScope
  // selector every other Overview KPI card already respects.
  const mixedDb = {
    stocks: [{ symbol: 'AAPL', shares: 10, closedShares: 0, entryPrice: 100, ls: 'L', type: 'stock' }],
    crypto: [{ symbol: 'BTC', shares: 1, closedShares: 0, entryPrice: 70000, ls: 'L', type: 'crypto' }],
  };

  test('ovScope "stock" excludes the crypto position entirely', async () => {
    let requestedUrl = '';
    const { update, el, releaseFetch } = makeCard({
      ovScope: 'stock', db: mixedDb,
      quotes: { AAPL: { c: 110 } },
      captureUrl: url => { requestedUrl = url; },
    });
    releaseFetch();
    await update();
    assert.ok(!requestedUrl.includes('BTC'), `BTC should not be requested: ${requestedUrl}`);
    assert.equal(el.textContent, '100');   // only the AAPL leg
  });

  test('ovScope "crypto" excludes the stock position entirely', async () => {
    let requestedUrl = '';
    const { update, el, releaseFetch } = makeCard({
      ovScope: 'crypto', db: mixedDb,
      quotes: { 'BTC-USD': { c: 75000} },
      captureUrl: url => { requestedUrl = url; },
    });
    releaseFetch();
    await update();
    assert.ok(!requestedUrl.includes('AAPL'), `AAPL should not be requested: ${requestedUrl}`);
    assert.equal(el.textContent, '5000');   // 1 × (75000 − 70000)
  });

  test('ovScope "all" still combines both, as before', async () => {
    const { update, el, releaseFetch } = makeCard({
      ovScope: 'all', db: mixedDb,
      quotes: { AAPL: { c: 110 }, 'BTC-USD': { c: 75000 } },
    });
    releaseFetch();
    await update();
    assert.equal(el.textContent, '5100');   // 100 (stock) + 5000 (crypto)
  });

  // Regression: the very fix above (scoping the card to ovScope) silently
  // broke the card on first load for anyone whose only open position isn't in
  // ovScope's default bucket — a crypto-only user saw the card go blank again,
  // because the default was 'stock'. The default must be the bucket that can
  // never hide a position that exists: 'all'. Guard, not behavioural — the
  // module-level `let` runs at parse time on page load, which this suite
  // cannot execute, only inspect.
  test('the Overview scope defaults to "all", so it can never hide a position on load', () => {
    const decl = extractConst('ovScope');
    assert.equal(decl.replace(/\s+/g, ''), "letovScope='all';",
      `ovScope's default changed to ${decl.trim()} — a non-'all' default silently ` +
      `hides any open position outside that one bucket until the user manually switches`);
  });

  // The HTML's own "active" button must agree with the JS default above, or a
  // user opening the dropdown sees a highlighted bucket the card isn't actually
  // using yet.
  test('the ov-scope-menu HTML marks "all" active, matching the JS default', () => {
    const menu = SOURCE.slice(SOURCE.indexOf('id="ov-scope-menu"'), SOURCE.indexOf('id="ov-scope-menu"') + 400);
    const activeBtn = menu.match(/<button class="active"[^>]*onclick="setOvScope\('(\w+)'/);
    assert.ok(activeBtn, 'no active button found in ov-scope-menu');
    assert.equal(activeBtn[1], 'all');
  });
});

describe('_monthEndDate — last calendar day of a month key', () => {
  const { _monthEndDate } = load('_monthEndDate');
  test('a 31-day month', () => assert.equal(_monthEndDate('2026-12'), '2026-12-31'));
  test('a 30-day month', () => assert.equal(_monthEndDate('2026-04'), '2026-04-30'));
  test('February in a non-leap year', () => assert.equal(_monthEndDate('2026-02'), '2026-02-28'));
  test('February in a leap year', () => assert.equal(_monthEndDate('2024-02'), '2024-02-29'));
});

describe('_missedMonthAvgPct — a missed month is judged on its OWN move, not the drift since logged', () => {
  function build({ quotes = {}, hist = {} } = {}) {
    const src = [extractFunction('_missedIsCurrentMonth'), extractFunction('_missedMonthAvgPct')].join('\n');
    const factory = new Function('_missedQuotes', '_missedHistClose', `${src}\nreturn _missedMonthAvgPct;`);
    return factory(quotes, hist);
  }
  const thisMonth = new Date().toISOString().slice(0, 7);

  test('a past month uses that month\'s historical close, ignoring any live quote', () => {
    const fn = build({
      hist: { 'AAPL|2020-01': 220 },
      quotes: { AAPL: { p: 9999 } }, // must never be read for a past month
    });
    const r = fn([{ sym: 'AAPL', price: 200, date: '2020-01-05' }], '2020-01');
    assert.equal(r.avg, 10); // (220-200)/200*100
    assert.equal(r.n, 1);
  });

  test('the current month uses the live quote, since it has no historical close yet', () => {
    const fn = build({ hist: {}, quotes: { AAPL: { p: 250 } } });
    const r = fn([{ sym: 'AAPL', price: 200, date: thisMonth + '-05' }], thisMonth);
    assert.equal(r.avg, 25); // (250-200)/200*100
  });

  test('a row with no resolved price is excluded from the average, not counted as 0', () => {
    const fn = build({ hist: { 'AAPL|2020-01': 220, 'MSFT|2020-01': null } });
    const r = fn(
      [{ sym: 'AAPL', price: 200, date: '2020-01-05' }, { sym: 'MSFT', price: 100, date: '2020-01-10' }],
      '2020-01',
    );
    assert.equal(r.avg, 10);   // only AAPL counted
    assert.equal(r.n, 1);
    assert.equal(r.of, 2);    // but the total is still reported, for the "n of of" caveat
  });

  test('no priced rows at all returns null rather than a fabricated average', () => {
    const fn = build({ hist: {} });
    const r = fn([{ sym: 'AAPL', price: 200, date: '2020-01-05' }], '2020-01');
    assert.equal(r, null);
  });
});

// ── Overview charts must follow the active theme, not hardcoded hex ─────────
// getGridColor/getTickColor/cssVar/cssVar Rgb read the live theme; three of the
// four Chart.js charts used to override chartDefaults()'s theme-aware scales
// with fixed constants (#8faac8 etc.), so axis labels went nearly invisible in
// light mode (measured 1.87:1 contrast). Fixed 2026-09-13 — see dataviz audit.
describe('chart color helpers stay theme-aware', () => {
  function stubbed(theme, cssProps) {
    return {
      document: { documentElement: { getAttribute: k => (k === 'data-theme' ? theme : null) } },
      getComputedStyle: () => ({ getPropertyValue: name => cssProps[name] || '' }),
    };
  }

  test('getGridColor/getTickColor differ between dark and light', () => {
    const src = [extractFunction('getGridColor'), extractFunction('getTickColor')].join('\n');
    const build = theme => {
      const factory = new Function('document', `${src}\nreturn { getGridColor, getTickColor };`);
      return factory(stubbed(theme, {}).document);
    };
    const dark = build(null), light = build('light');
    assert.notEqual(dark.getTickColor(), light.getTickColor());
    assert.notEqual(dark.getGridColor(), light.getGridColor());
    assert.equal(light.getTickColor(), '#64748b');
  });

  test('cssVar/cssVarRgb read the live --green/--red custom properties', () => {
    const src = [extractFunction('cssVar'), extractFunction('cssVarRgb')].join('\n');
    const { document, getComputedStyle } = stubbed('dark', { '--green': '#0d9488', '--red': '#e11d48' });
    const factory = new Function('document', 'getComputedStyle', `${src}\nreturn { cssVar, cssVarRgb };`);
    const { cssVar, cssVarRgb } = factory(document, getComputedStyle);
    assert.equal(cssVar('--green'), '#0d9488');
    assert.equal(cssVarRgb('--green'), '13,148,136');
    assert.equal(cssVarRgb('--red'), '225,29,72');
  });

  // Guard tests: these three charts are Chart.js instances (DOM canvas +
  // ResizeObserver), so they cannot run headless — asserting on the source is
  // the only way to catch a re-introduced hardcoded override.
  test('renderCumChart/renderDrawdownChart/renderRHistogram scales call the live getters, not a fixed constant', () => {
    for (const name of ['renderCumChart', 'renderDrawdownChart', 'renderRHistogram']) {
      const src = extractFunction(name);
      assert.doesNotMatch(src, /\bTICK_COLOR\b/, `${name} still references the removed TICK_COLOR constant`);
      assert.doesNotMatch(src, /\bGRID_COLOR\b/, `${name} still references the removed GRID_COLOR constant`);
      assert.match(src, /getTickColor\(\)/, `${name} should call getTickColor()`);
      assert.match(src, /getGridColor\(\)/, `${name} should call getGridColor()`);
    }
  });

  test('win/loss chart colors come from cssVar, not a hardcoded hex', () => {
    for (const name of ['renderCumChart', 'renderDrawdownChart', 'renderRHistogram', 'renderDonut']) {
      const src = extractFunction(name);
      assert.doesNotMatch(src, /#2dd4a0|#ff6b8a|#e11d48|#0d9488/, `${name} should read colors via cssVar(), not hardcode them`);
    }
  });
});

describe('shadow-mode row mapping', () => {
  test("the shared rowToTrade stays identical to dashboard's _rowToTrade", () => {
    const { _rowToTrade } = load('_rowToTrade');
    const row = { id: 3, type: 'stock', entry_date: '2026-01-01', ls: 'Long', symbol: 'AAPL',
      entry_price: 150, shares: 10, stop: 140, targets: '[{"shares":4,"price":160}]',
      close_date: '2026-01-05', closed_shares: 10, exit_price: 165, ecn: 0, commission: 2,
      notes_keep: 'k', notes_improve: null, entry_reason: 'r', setup_type: 's', market_cond: null,
      process_score: 4, mood: 'm', ibkr_id: 't1', bybit_id: null, last_close_dt: '20260105;100000',
      deleted: false, deleted_at: null };
    assert.deepEqual(sharedRowToTrade(row), _rowToTrade(row));
  });
});

describe('_missedReason — why a setup was missed, from the free-text note', () => {
  const { _missedReason } = load('_missedReason');
  test('market conditions and rate decisions', () => {
    for (const n of ['השוק חלש היום', 'לפני החלטת ריבית', 'סביבת שוק קשה ולא פעלתי', 'שוק תנודתי']) assert.equal(_missedReason(n), 'market', n);
  });
  test('did not notice / forgot', () => {
    for (const n of ['הייתה במעקב ולא שמתי לב', 'שכחתי לשים פקודה', 'לא ראיתי אותה במסנן', 'הייתי במילואים']) assert.equal(_missedReason(n), 'noticed', n);
  });
  test('hesitation', () => {
    for (const n of ['חוסר ביטחון', 'פשוט לא פעלתי', 'לא הייתי סגור על זה', 'הייתי שאנן']) assert.equal(_missedReason(n), 'doubt', n);
  });
  test('the setup itself', () => {
    for (const n of ['פתחה בגאפ', 'סיכון גבוה מעל ממוצע 50', 'היה ניעור', 'רק נר אחד בלי LPS']) assert.equal(_missedReason(n), 'setup', n);
  });
  test('market wins when a note names both', () => {
    assert.equal(_missedReason('פשוט לא פעלתי בגלל סביבת השוק'), 'market');
  });
  test('logged automatically from the screener watchlist', () => {
    assert.equal(_missedReason('פרצה מ-Pivot $10.00 על ווליום ×1.6 — זוהה אוטומטית מרשימת המעקב'), 'auto');
  });
  test('empty or unrecognised', () => {
    assert.equal(_missedReason(''), 'none');
    assert.equal(_missedReason(null), 'none');
    assert.equal(_missedReason('משהו אחר לגמרי'), 'other');
  });
});

describe('_tradeFromScreener — prefill a new trade from the screener chart', () => {
  const { _tradeFromScreener } = load('_tradeFromScreener');
  test('maps each screener to its setup', () => {
    const s = k => _tradeFromScreener({ symbol: 'ABC', price: 10, setup: k }).setup;
    assert.equal(s('vcp'), 'vcp');
    assert.equal(s('cleanbase'), 'vcp');
    assert.equal(s('stage2'), 'breakout');
    assert.equal(s('power'), 'powerplay');
    assert.equal(s('sepa'), 'breakout');
    assert.equal(s('qulla'), 'breakout');
    assert.equal(s('growth'), '');
    assert.equal(s(null), '');
  });
  test('keeps symbol and price', () => {
    assert.deepEqual(_tradeFromScreener({ symbol: 'BRK.B', price: 412.5, setup: 'vcp' }), { symbol: 'BRK.B', price: 412.5, setup: 'vcp' });
  });
  test('drops a missing or bad price but keeps the trade', () => {
    assert.equal(_tradeFromScreener({ symbol: 'ABC', price: null }).price, null);
    assert.equal(_tradeFromScreener({ symbol: 'ABC', price: -3 }).price, null);
    assert.equal(_tradeFromScreener({ symbol: 'ABC', price: '5' }).price, null);
  });
  test('rejects anything that is not a ticker', () => {
    assert.equal(_tradeFromScreener({ symbol: '<img src=x>' }), null);
    assert.equal(_tradeFromScreener({ symbol: '' }), null);
    assert.equal(_tradeFromScreener({}), null);
  });
});

describe('_entryPivotDistance — how far the entry sat from the pre-entry Pivot', () => {
  const { _pivotFromBars, _entryPivotDistance } = load('_pivotFromBars', '_entryPivotDistance');
  const DAY = 86400;
  function makeBars(n, highFn, startTs = 1700000000) {
    return Array.from({ length: n }, (_, i) => ({ t: startTs + i * DAY, h: highFn(i), c: highFn(i) - 0.5 }));
  }
  test('pivot is the highest high in the 60 sessions before entry, ignoring later bars', () => {
    const bars = makeBars(80, i => (i < 60 ? 20 + i : 1000));
    const entryTs = bars[60].t;
    assert.equal(_pivotFromBars(bars, entryTs), 20 + 59);
  });
  test('needs at least 20 prior sessions or returns null', () => {
    const bars = makeBars(10, i => 20 + i);
    assert.equal(_pivotFromBars(bars, bars[9].t + DAY), null);
  });
  test('entry above the pivot gives a positive distance', () => {
    const bars = makeBars(70, () => 100);
    const r = _entryPivotDistance(bars, new Date((bars[69].t + DAY) * 1000).toISOString(), 110);
    assert.equal(r.pivot, 100);
    assert.ok(r.distPct > 0);
  });
  test('entry below the pivot gives a negative distance', () => {
    const bars = makeBars(70, () => 100);
    const r = _entryPivotDistance(bars, new Date((bars[69].t + DAY) * 1000).toISOString(), 90);
    assert.ok(r.distPct < 0);
  });
  test('an entry price far from that day\'s market range is flagged, not measured', () => {
    const bars = Array.from({ length: 70 }, (_, i) => ({ t: 1700000000 + i * DAY, h: 55, l: 52, c: 54 }));
    const entryISO = new Date(bars[69].t * 1000).toISOString();
    assert.deepEqual(_entryPivotDistance(bars, entryISO, 108), { mismatch: true });
    assert.equal(_entryPivotDistance(bars, entryISO, 54).mismatch, undefined);
  });
  test('bad entry price or date returns null', () => {
    const bars = makeBars(70, () => 100);
    const entryISO = new Date((bars[69].t + DAY) * 1000).toISOString();
    assert.equal(_entryPivotDistance(bars, entryISO, 0), null);
    assert.equal(_entryPivotDistance(bars, entryISO, null), null);
    assert.equal(_entryPivotDistance(bars, 'not-a-date', 90), null);
  });
});

describe('renderPivotDistance — fetch cache, crypto and stale renders', () => {
  // extractFunction drops the async keyword, so the two async ones are re-prefixed here
  const N = new Function([
    extractFunction('_pivotFromBars'), extractFunction('_entryPivotDistance'), extractConst('_pivotBarsCache'),
    'async ' + extractFunction('_fetchPivotBars'), extractConst('_pivotRenderSeq'),
    'async ' + extractFunction('renderPivotDistance'),
    'return { _pivotBarsCache, _fetchPivotBars, renderPivotDistance };',
  ].join('\n'))();
  const DAY = 86400, T0 = 1700000000;
  const bars = Array.from({ length: 70 }, (_, i) => ({ t: T0 + i * DAY, h: 100, l: 95, c: 98 }));
  const entryDate = new Date((T0 + 70 * DAY) * 1000).toISOString().slice(0, 10);
  const trade = (symbol, type = 'stock') => ({ symbol, type, entryDate, entryPrice: 99 });
  let host, calls, saved;
  const setup = fetchImpl => {
    N._pivotBarsCache.clear();
    calls = [];
    host = { innerHTML: '' };
    saved = { document: globalThis.document, fetch: globalThis.fetch };
    Object.assign(globalThis, { SUPABASE_URL: 'http://x', _getToken: async () => 't', esc: s => String(s) });
    globalThis.document = { getElementById: () => host };
    globalThis.fetch = (url) => { calls.push(url); return fetchImpl(url); };
  };
  const teardown = () => { globalThis.document = saved.document; globalThis.fetch = saved.fetch; };
  const okBars = () => Promise.resolve({ ok: true, json: async () => ({ bars }) });

  test('a failed fetch is not cached, so the next call retries', async () => {
    let n = 0;
    setup(() => (++n === 1 ? Promise.resolve({ ok: false }) : okBars()));
    try {
      assert.equal(await N._fetchPivotBars('AAA'), null);
      assert.equal((await N._fetchPivotBars('AAA')).length, 70);
      assert.equal(calls.length, 2);
    } finally { teardown(); }
  });
  test('a successful fetch is cached', async () => {
    setup(okBars);
    try {
      await N._fetchPivotBars('AAA'); await N._fetchPivotBars('AAA');
      assert.equal(calls.length, 1);
    } finally { teardown(); }
  });
  test('expired market history is refreshed rather than reused for the whole session', async () => {
    const originalNow=Date.now;let clock=originalNow();Date.now=()=>clock;
    setup(okBars);
    try {
      await N._fetchPivotBars('AAA');clock+=6*60*1000;
      await N._fetchPivotBars('AAA');assert.equal(calls.length,2);
    } finally { Date.now=originalNow;teardown(); }
  });
  test('crypto trades never reach the price service', async () => {
    setup(okBars);
    try {
      await N.renderPivotDistance([trade('BTCUSDT', 'crypto'), trade('AAA')]);
      assert.equal(calls.length, 1);
      assert.match(calls[0], /symbol=AAA/);
    } finally { teardown(); }
  });
  test('an older render that finishes late does not overwrite the newer one', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    setup(url => (url.includes('OLD') ? gate.then(okBars) : okBars()));
    try {
      const a = N.renderPivotDistance([trade('OLD')]);
      await N.renderPivotDistance([trade('NEW')]);
      release();
      await a;
      assert.ok(host.innerHTML.includes('NEW'));
      assert.ok(!host.innerHTML.includes('OLD'));
    } finally { teardown(); }
  });
});

describe('invRoomInfo — what is left of a category target, in money, shares and tranches', () => {
  const { invRoomInfo } = load('invRoomInfo');
  test('free room, whole shares and fractional tranches (the IBIT case)', () => {
    const r = invRoomInfo({ portfolioTotal: 32253, target: 0.05, catValue: 1038.62, price: 47.21, cost: 983.4 });
    assert.equal(r.catAmt, 1612.65);
    assert.ok(Math.abs(r.free - 574.03) < 0.01);
    assert.equal(r.over, 0);
    assert.equal(r.shares, 12);
    assert.ok(Math.abs(r.tranches - 574.03 / 983.4) < 1e-9);
  });
  test('a category over its target has no room and reports the excess', () => {
    const r = invRoomInfo({ portfolioTotal: 10000, target: 0.05, catValue: 700, price: 50, cost: 300 });
    assert.equal(r.free, 0);
    assert.equal(r.over, 200);
    assert.equal(r.shares, 0);
    assert.equal(r.tranches, 0);
  });
  test('missing price or cost leaves that figure out instead of inventing one', () => {
    const r = invRoomInfo({ portfolioTotal: 10000, target: 0.1, catValue: 0, price: 0, cost: 0 });
    assert.equal(r.free, 1000);
    assert.equal(r.shares, null);
    assert.equal(r.tranches, null);
  });
});

// Automatic trade-chart regressions are part of the standard CI logic suite.
import './trade-snapshot.test.mjs';

import './missed-loading.test.mjs';

describe('session recovery account boundaries', () => {
  function context() {
    const ctx = { URL, Headers, Request, location: { href: 'https://app.test/' }, SUPABASE_URL: 'https://project.supabase.co',
      _currentUser: { id: 'A' }, _currentSession: { user: { id: 'A' }, access_token: 'old' },
      _sb: { auth: {} }, _origFetch: async () => ({ status: 401 }) };
    vm.createContext(ctx);
    vm.runInContext('async ' + extractFunction('_fetchWithSessionRecovery'), ctx);
    vm.runInContext('async ' + extractFunction('_getToken'), ctx);
    return ctx;
  }
  test('third party URLs never receive refreshed credentials', async () => {
    const ctx = context(); let refreshes = 0;
    ctx._sb.auth.refreshSession = async () => { refreshes++; return {}; };
    await ctx._fetchWithSessionRecovery('https://other.test/functions/v1/test', { headers: { Authorization: 'Bearer old' } });
    assert.equal(refreshes, 0);
  });
  test('retry preserves Headers and uses the refreshed token', async () => {
    const ctx = context(); const calls = [];
    ctx._origFetch = async (input, init) => { calls.push(init); return { status: calls.length === 1 ? 401 : 200 }; };
    ctx._sb.auth.refreshSession = async () => ({ data: { session: { user: { id: 'A' }, access_token: 'new' } } });
    const result = await ctx._fetchWithSessionRecovery(ctx.SUPABASE_URL + '/functions/v1/test', { headers: new Headers({ Authorization: 'Bearer old', apikey: 'public', 'Content-Type': 'application/json' }) });
    assert.equal(result.status, 200);
    assert.equal(calls[1].headers.get('apikey'), 'public');
    assert.equal(calls[1].headers.get('Content-Type'), 'application/json');
    assert.equal(calls[1].headers.get('Authorization'), 'Bearer new');
  });
  test('account change during refresh cannot overwrite or retry the new session', async () => {
    const ctx = context(); let resolve, calls = 0;
    ctx._origFetch = async () => { calls++; return { status: 401 }; };
    ctx._sb.auth.refreshSession = () => new Promise(r => { resolve = r; });
    const pending = ctx._fetchWithSessionRecovery(ctx.SUPABASE_URL + '/functions/v1/test', { headers: { Authorization: 'Bearer old' } });
    await new Promise(r => setImmediate(r));
    ctx._currentUser = { id: 'B' }; ctx._currentSession = { user: { id: 'B' }, access_token: 'B' };
    resolve({ data: { session: { user: { id: 'A' }, access_token: 'new' } } });
    await pending; assert.equal(calls, 1); assert.equal(ctx._currentSession.access_token, 'B');
  });
  test('late getSession cannot restore the previous account', async () => {
    const ctx = context(); let resolve;
    ctx._sb.auth.getSession = () => new Promise(r => { resolve = r; });
    const pending = ctx._getToken();
    ctx._currentUser = { id: 'B' }; ctx._currentSession = null;
    resolve({ data: { session: { user: { id: 'A' }, access_token: 'old' } } });
    assert.equal(await pending, ''); assert.equal(ctx._currentSession, null);
  });
  test('failed settings save cannot roll back another account', async () => {
    let resolve;
    const ctx = { _currentUser: { id: 'A' }, _userSettings: { key: 'old' },
      _sb: { from: () => ({ upsert: () => new Promise(r => { resolve = r; }) }) }, console, toast() { throw Error('stale toast'); } };
    vm.createContext(ctx); vm.runInContext('async ' + extractFunction('_saveUserSettings'), ctx);
    const pending = ctx._saveUserSettings({ key: 'new' });
    ctx._currentUser = { id: 'B' }; ctx._userSettings = { key: 'B' };
    resolve({ error: new Error('offline') });
    assert.equal(await pending, false); assert.equal(ctx._userSettings.key, 'B');
  });
});

test('API key forms retain input and do not report success after a failed save', async () => {
  for (const [name, id] of [['saveFinnhubKey', 'finnhub-key-input'], ['saveFmpKey', 'fmp-key-input'], ['saveAvKey', 'av-key-input']]) {
    const input = { value: 'test-key' };
    const ctx = { document: { getElementById: key => key === id ? input : null }, _saveUserSettings: async () => false,
      toast() { throw Error('false success'); }, localStorage: { removeItem() { throw Error('unexpected cache clear'); } } };
    vm.createContext(ctx); vm.runInContext('async ' + extractFunction(name), ctx);
    await ctx[name](); assert.equal(input.value, 'test-key');
  }
});

describe('_fetchAllTrades — journals longer than one PostgREST page', () => {
  const _fetchAllTrades = new Function('return async ' + extractFunction('_fetchAllTrades'))();
  const mkSb = total => {
    const all = Array.from({ length: total }, (_, i) => ({ id: total - i }));
    const calls = [];
    const q = { select: () => q, eq: () => q, order: () => q, range: (a, b) => { calls.push([a, b]); return Promise.resolve({ data: all.slice(a, b + 1), error: null }); } };
    return { sb: { from: () => q }, calls };
  };
  const run = async total => { const { sb, calls } = mkSb(total); globalThis._sb = sb; const r = await _fetchAllTrades('u'); delete globalThis._sb; return { r, calls }; };

  test('2345 rows come back whole, in three pages', async () => {
    const { r, calls } = await run(2345);
    assert.equal(r.data.length, 2345, 'a single unpaged select stops at 1000');
    assert.equal(calls.length, 3);
  });

  test('an exact multiple of the page size still ends', async () => {
    const { r, calls } = await run(2000);
    assert.equal(r.data.length, 2000);
    assert.equal(calls.length, 3, 'a final empty page proves there is no more');
  });

  test('an error on any page is reported, not a partial list', async () => {
    const q = { select: () => q, eq: () => q, order: () => q, range: () => Promise.resolve({ data: null, error: { message: 'boom' } }) };
    globalThis._sb = { from: () => q };
    const r = await _fetchAllTrades('u'); delete globalThis._sb;
    assert.equal(r.data, null);
    assert.equal(r.error.message, 'boom');
  });
});

describe('investment deposit return display', () => {
  function render(total, holdings, deposited) {
    const elements = { 'dep-list': {}, 'dep-total-val': {}, 'dep-pnl-val': { style: {} }, 'inv-portfolio-total': { value: String(total) } };
    const ctx = { document: { getElementById: id => elements[id] }, invGetCurrency: () => '$', t: s => s };
    vm.createContext(ctx);
    vm.runInContext(extractFunction('invParseTotal'), ctx);
    vm.runInContext(extractFunction('invRenderDeposits'), ctx);
    ctx.invRenderDeposits([{ month: '2026-01', amount: deposited }], holdings);
    return elements['dep-pnl-val'].textContent;
  }
  test('loss has a minus sign on both amount and percentage', () => {
    assert.equal(render(900, 700, 1000), '-$100 (-10.0%)');
  });
  test('cash-only portfolios still have a return', () => {
    assert.equal(render(1100, 0, 1000), '+$100 (+10.0%)');
  });
  test('holdings exceeding equity do not replace the entered account equity', () => {
    assert.equal(render(900, 1200, 1000), '-$100 (-10.0%)');
  });
});

describe('calcPct and deposits', () => {
  const { calcPct } = load('calcPL', 'calcTotal', 'calcPct');
  const { invTotalAfterDelete } = load('invTotalAfterDelete');

  test('a partly closed row is measured on the shares that closed, as the monthly tracker does', () => {
    const t = { ls: 'L', entryPrice: 10, exitPrice: 12, shares: 90, closedShares: 25, commission: 0, ecn: 0 };
    assert.equal(calcPct(t), 20, 'was 5.6: P&L on 25 shares divided by the cost of all 90');
  });

  test('a fully closed row is unchanged', () => {
    const t = { ls: 'L', entryPrice: 10, exitPrice: 12, shares: 100, closedShares: 100, commission: 0, ecn: 0 };
    assert.equal(calcPct(t), 20);
  });

  test('deleting a deposit takes it back out of the total, never below zero', () => {
    assert.equal(invTotalAfterDelete(120000, 20000), 100000);
    assert.equal(invTotalAfterDelete(5000, 20000), 0);
    assert.equal(invTotalAfterDelete('100000', 'x'), 100000, 'a bad amount changes nothing');
  });
});

describe('invBuyInto — adding from the calculator', () => {
  test('a new symbol becomes a locked row at the quoted price', () => {
    const r = invBuyInto([], { symbol: 'qtum', shares: 11, price: 141.74, cat: 'yellow', sector: 'Tech' });
    assert.equal(r.merged, false);
    assert.deepEqual(r.holdings.map(h => [h.symbol, h.entryShares, h.entryPrice, h.cat, h.locked]), [['QTUM', 11, 141.74, 'yellow', true]]);
  });

  test('a held symbol is topped up at the weighted average cost, not duplicated', () => {
    const held = [{ symbol: 'QTUM', entryShares: 10, entryPrice: 100, cat: 'green', id: 'x' }];
    const r = invBuyInto(held, { symbol: 'QTUM', shares: 10, price: 150, cat: 'yellow' });
    assert.equal(r.holdings.length, 1);
    assert.equal(r.holdings[0].entryShares, 20);
    assert.equal(r.holdings[0].entryPrice, 125);
    assert.equal(r.holdings[0].cat, 'green', "the holding's own category is kept");
    assert.equal(r.holdings[0].id, 'x');
    assert.equal(held[0].entryShares, 10, 'the input list is not mutated');
  });

  test('nonsense input adds nothing', () => {
    for (const b of [{ symbol: '', shares: 5, price: 1 }, { symbol: 'A', shares: 0, price: 1 }, { symbol: 'A', shares: -3, price: 1 }, { symbol: 'A', shares: 5, price: 0 }, { symbol: 'A', shares: NaN, price: 1 }, null]) {
      assert.equal(invBuyInto([], b), null);
    }
  });
});

describe('accessibility guards found by axe after login', () => {
  const dashHtml = readFileSync(new URL('../dashboard.html', import.meta.url), 'utf8');
  const dashJs = readFileSync(new URL('../assets/js/dashboard.js', import.meta.url), 'utf8');
  test('the calendar scroll area can be reached with the keyboard', () => {
    assert.match(dashJs, /<div class="cal-scroll" tabindex="0" role="region" aria-label="[^"]+">/);
  });
  test('the portfolio picker has no aria-label that differs from its visible text', () => {
    const btn = dashHtml.match(/<button[^>]*toggleScopeDD\('inv-portfolio-dd'\)[^>]*>/)[0];
    assert.doesNotMatch(btn, /aria-label=/);
  });
});
