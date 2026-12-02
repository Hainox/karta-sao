import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createYardPathLayerRouter} from '../src/tpu-points/yard-path-layer.js';
test('AVD ownership, transfer and isolation without changing frames',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'avd-dts-'));
 const p={id:'district-point',district:'Беговой',balance:'Беговой',street:'test',coordinates:[37.56,55.78],slots:[{id:'slot-district',azimuth:50}]};
 const a={...p,id:'avd-point',balance:'АвД САО',slots:[{id:'slot-avd',azimuth:50}]};
 const d={...p,id:'deu-point',balance:'ДЭУ 1',slots:[{id:'slot-deu',azimuth:50}]};
 const catalogPath=join(dir,'catalog.json');await writeFile(catalogPath,JSON.stringify({version:1,points:[p,a,d]}));
 const app=express();app.use(express.json());app.use(createYardPathLayerRouter({catalogPath,editsPath:join(dir,'edits.json'),pool:{query:async()=>({rows:[]})},authenticate(req,res,next){if(!req.get('x-role'))return res.sendStatus(401);req.user={role:req.get('x-role'),district:decodeURIComponent(req.get('x-district')||'')};next();}}));
 const srv=app.listen(0);await new Promise(r=>srv.once('listening',r));const base='http://127.0.0.1:'+srv.address().port;
 const rq=(path,role='district_editor',district='Беговой',body)=>fetch(base+path,{method:body?'PATCH':'GET',headers:{'x-role':role,'x-district':encodeURIComponent(district),'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const points=async(path,role,district)=>{const r=await rq(path,role,district);assert.equal(r.status,200);return (await r.json()).points};
 try{
 assert.deepEqual((await points('/district')).map(x=>x.id),['district-point']);
 assert.deepEqual((await points('/avd','district_editor','АвД САО')).map(x=>x.id),['avd-point','deu-point']);
 assert.equal((await rq('/avd')).status,403);
 assert.equal((await rq('/district','district_editor','АвД САО')).status,403);
 assert.equal((await rq('/district-point','district_editor','Беговой',{balance:'АвД САО'})).status,403);
 assert.equal((await rq('/district-point','district_editor','АвД САО',{noSidewalk:true})).status,404);
 assert.equal((await rq('/avd-point','district_editor','АвД САО',{noSidewalk:true})).status,200);
 assert.equal((await rq('/avd-point','district_editor','АвД САО',{azimuth:90,slotId:'slot-avd'})).status,403);
 assert.equal((await rq('/district-point','prefecture_admin','',{balance:'АВД города'})).status,422);
 assert.equal((await rq('/district-point','prefecture_admin','',{balance:'АвД САО'})).status,200);
 const moved=await points('/avd','district_editor','АвД САО');assert.equal(moved.length,3);assert.equal(moved.find(x=>x.id===p.id).slots[0].id,'slot-district');
 assert.equal((await points('/district')).length,0);
 assert.equal((await rq('/district-point','prefecture_admin','',{balance:'Беговой'})).status,200);
 assert.equal((await points('/district')).length,1);
 }finally{await new Promise(r=>srv.close(r));await rm(dir,{recursive:true,force:true});}
});
