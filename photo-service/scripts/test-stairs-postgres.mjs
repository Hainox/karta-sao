import assert from 'node:assert/strict';
import express from 'express';
import {Pool} from 'pg';
import {readFile} from 'node:fs/promises';
import {createStairLayerRouter} from '../src/tpu-points/stair-layer.js';
const pool=new Pool({connectionString:process.env.STAIR_TEST_DATABASE_URL});
await pool.query('CREATE TABLE users(id text PRIMARY KEY); CREATE TABLE audit_log(actor_user_id text, action text, object_key text, metadata jsonb); INSERT INTO users VALUES (\'tester\')');
await pool.query(await readFile(new URL('../migrations/038_stair_digitization.sql',import.meta.url),'utf8'));
const app=express();app.use(express.json());app.use('/stairs',createStairLayerRouter({pool,authenticate(req,res,next){if(!req.get('x-role'))return res.sendStatus(401);req.user={id:'tester',role:req.get('x-role'),district:decodeURIComponent(req.get('x-district')||'')};next();}}));
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:err.message});});
const server=app.listen(0);await new Promise(r=>server.once('listening',r));
const base='http://127.0.0.1:'+server.address().port+'/stairs';
const admin='prefecture_admin',ed='district_editor', district='Аэропорт';
const req=(path,role=admin,d= district,options={})=>fetch(base+path,{...options,headers:{...(role?{'x-role':role,'x-district':encodeURIComponent(d)}:{}),...options.headers}});
const js=async (path,role,d,opt)=>{const r=await req(path,role,d,opt);assert.equal(r.status,200,await r.clone().text());return r.json();};
const jpeg=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64');
const upload=(id,d=district)=>req('/district/frames/'+id+'/photo',ed,d,{method:'PUT',headers:{'Content-Type':'image/png','X-Photo-Filename':'test.png'},body:jpeg});
const review=(id,photo,decision,comment='')=>req('/district/frames/'+id+'/photos/'+photo+'/review',admin,district,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision,comment})});
try{
 const all=await js('/district');assert.equal(all.points.length,937);assert.ok(all.points.every(p=>p.slots.length===1&&!Object.hasOwn(p.slots[0],'azimuth')));
 const counts={};for(const p of all.points)counts[p.district]=(counts[p.district]||0)+1;
 for(const [d,n] of Object.entries(counts)){const list=await js('/district',ed,d);assert.equal(list.points.length,n);assert.ok(list.points.every(p=>p.district===d));}
 assert.equal((await req('/district',null)).status,401);assert.equal((await req('/district/queue',ed)).status,403);assert.equal((await req('/?district='+encodeURIComponent(district),ed)).status,403);
 const own=await js('/district',ed,district);assert.equal(own.points.length,27);const p=own.points[0],slot=p.slots[0].id;
 assert.equal((await upload(slot,'Беговой')).status,404);
 let r=await upload(slot);assert.equal(r.status,201,await r.clone().text());let photo=(await r.json()).photo;
 assert.equal((await upload(slot)).status,409);
 let q=await js('/district/queue');assert.equal(q.counts.pending,1);assert.equal(q.pending[0].heading,null);assert.equal(q.pending[0].source_point_id,p.id);
 assert.equal((await req('/district/frames/'+slot+'/photos/'+photo.id,ed,'Беговой')).status,404);
 assert.equal((await req('/district/frames/'+slot+'/photos/'+photo.id,ed,district)).status,200);
 r=await review(slot,photo.id,'rejected','Повторить фото');assert.equal(r.status,200,await r.clone().text());assert.equal((await js('/district/queue')).counts.rework,1);
 r=await upload(slot);assert.equal(r.status,201,await r.clone().text());photo=(await r.json()).photo;
 r=await review(slot,photo.id,'accepted');assert.equal(r.status,200,await r.clone().text());
 q=await js('/district/queue');assert.equal(q.counts.accepted,1);assert.equal(q.counts.total,937);
 r=await req('/district/report.xlsx');assert.equal(r.status,200,await r.clone().text());assert.ok((await r.arrayBuffer()).byteLength>1000);
 r=await req('/district/accepted.xlsx');assert.equal(r.status,200,await r.clone().text());assert.ok((await r.arrayBuffer()).byteLength>1000);
 assert.equal((await req('/'+p.id,ed,district,{method:'DELETE'})).status,404);
 console.log('STAIR_INTEGRATION_OK',JSON.stringify({counts,queue:q.counts}));
}finally{await new Promise(r=>server.close(r));await pool.end();}
