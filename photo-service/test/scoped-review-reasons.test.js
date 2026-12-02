import test from 'node:test';
import assert from 'node:assert/strict';
import {rankScopedReviewReasons,validReviewScope,loadScopedReviewReasons} from '../src/review-reasons.js';
test('counts distinct rejection records, splits multi-reason comments and normalizes duplicates',()=>{
 const rows=[{reason:'Наледь; Наледь; Неверный ракурс',n:2},{reason:'наледь.',n:3},{reason:'Неверный ракурс',n:1},{reason:'Один случай',n:1}];
 assert.deepEqual(rankScopedReviewReasons(rows,'stairs').map(x=>[x.text.toLowerCase().replace(/\.$/,''),x.count]),[['наледь',5],['неверный ракурс',3]]);
});
test('foreign legacy comments and contacts excluded',()=>{
 const rows=[{reason:'Не видны парковочные карманы',n:9},{reason:'Переснять по стрелке',n:8},{reason:'Наледь',n:2},{reason:'Позвонить +7 999 123-45-67',n:5},{reason:'https://example.com',n:5}];
 assert.deepEqual(rankScopedReviewReasons(rows,'stairs'),[{text:'Наледь',count:2}]);
 assert.ok(rankScopedReviewReasons(rows,'parking').some(x=>x.text.includes('парковочные')));
});
test('query is scoped and unknown scopes fail closed',async()=>{
 const calls=[];const db={query:async(sql,params)=>{calls.push([sql,params]);return {rows:calls.length===1?[{name:'stair_slot_photos'}]:[{reason:'Наледь',n:3}]}}};
 assert.deepEqual(await loadScopedReviewReasons(db,'stairs'),[{text:'Наледь',count:3}]);
 assert.match(calls[1][0],/FROM stair_slot_photos/);assert.doesNotMatch(calls[1][0],/yard_path|UNION/);
 assert.equal(validReviewScope('__proto__'),false);await assert.rejects(loadScopedReviewReasons(db,'invalid'));
});
