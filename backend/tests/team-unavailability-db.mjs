import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

const root=fileURLToPath(new URL('../../', import.meta.url))
const pkg=process.env.RANGKAI_PGLITE_DIST
assert.ok(pkg, 'Set RANGKAI_PGLITE_DIST to the @electric-sql/pglite dist directory')
const {PGlite}=await import(pathToFileURL(join(pkg,'index.js')))
const {btree_gist}=await import(pathToFileURL(join(pkg,'contrib/btree_gist.js')))
const db=new PGlite({extensions:{btree_gist}})
await db.exec("create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; grant usage on schema auth to authenticated;")
const dir=join(root,'supabase/migrations')
const files=(await readdir(dir)).filter(x=>x.endsWith('.sql')).sort()
const unavailability=files.indexOf('20261211100000_team_unavailability.sql')
const management=files.indexOf('20261211120000_manage_team_tasks.sql')
const deadlineOnly=files.indexOf('20261211130000_team_deadline_only_tasks.sql')
assert.ok(unavailability >= 0)
assert.ok(management > unavailability)
assert.ok(deadlineOnly > management)
for(const file of files.slice(0,unavailability)) await db.exec(await readFile(join(dir,file),'utf8'))
const users=Object.fromEntries(Array.from('abcdef',(ch,i)=>[ch,{id:'00000000-0000-0000-0000-00000000000'+(i+1),email:ch+'@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}}]))
for(const [ch,user] of Object.entries(users)){
  await db.query('insert into auth.users values ($1)',[user.id])
  await db.query('insert into profiles(id,display_name) values ($1,$2)',[user.id,'Akun '+ch.toUpperCase()])
}
async function actor(tx,ch){ await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[users[ch].id]); await tx.exec('set local role authenticated') }
async function rpc(ch,name,values={}){
  assert.match(name,/^rangkai_team_[a-z_]+$/)
  return db.transaction(async tx=>{
    await actor(tx,ch)
    const args=Object.keys(values).map((key,i)=>{assert.match(key,/^p_[a-z_]+$/);return key+'=> $'+(i+1)})
    return (await tx.query('select public.'+name+'('+args.join(',')+') as value',Object.values(values))).rows[0].value
  })
}
const call=(ch,op,values)=>rpc(ch,'rangkai_team_'+op,values)
const team=await call('a','create',{p_name:'Tim Lima'})
const detail=ch=>call(ch,'detail',{p_team:team})
const code=(await detail('a')).invite_code
for(const ch of 'bcde') await call(ch,'join',{p_code:code})
await db.transaction(async tx=>{
  await actor(tx,'b')
  assert.equal((await tx.query('update profiles set display_name=$1 where id=$2 returning display_name',
    ['Nama tidak sah',users.a.id])).rows.length,0)
  assert.deepEqual((await tx.query('update profiles set display_name=$1 where id=$2 returning display_name',
    ['Anggota Baru',users.b.id])).rows,
    [{display_name:'Anggota Baru'}])
})
assert.equal((await detail('a')).members.find(member=>member.id===users.b.id).name,'Anggota Baru')
assert.equal((await detail('a')).members.find(member=>member.id===users.a.id).name,'Akun A')
const day=new Date(Date.now()+86400000).toISOString().slice(0,10)
const time=(hh,mm='00')=>day+'T'+String(hh).padStart(2,'0')+':'+mm+':00Z'
const assign=(title,due,priority)=>call('a','assign',{p_team:team,p_assignee:users.b.id,p_title:title,p_duration:60,p_due:due,p_priority:priority})
const propose=(id,at,version)=>call('b','propose',{p_team:team,p_task:id,p_start:at,...(version===undefined?{}:{p_version:version})})
const decide=(id,approve=true)=>call('a','decide',{p_team:team,p_proposal:id,p_approve:approve})
const urgent=await assign('Tugas mendesak',time(10),'high')
const movable=await assign('Tugas bisa dipindah',time(14),'medium')
const pending=await assign('Tugas masih usulan',time(14),'low')
assert.equal(await decide(await propose(urgent,time(7))),'approved')
assert.equal(await decide(await propose(movable,time(8))),'approved')
const pendingId=await propose(pending,time(6))
for(const file of files.slice(unavailability,management)) await db.exec(await readFile(join(dir,file),'utf8'))
const legacyProgress=await assign('Progres sebelum migrasi',time(23),'medium')
await call('b','status',{p_team:team,p_task:legacyProgress,p_status:'in_progress'})
for(const file of files.slice(management,deadlineOnly)) await db.exec(await readFile(join(dir,file),'utf8'))
const legacyAssignment={p_team:team,p_assignee:users.b.id,p_title:'Legacy sesi',p_duration:60,
  p_due:time(23),p_priority:'medium',p_request:randomUUID()}
await call('a','assign',legacyAssignment)
for(const file of files.slice(deadlineOnly)) await db.exec(await readFile(join(dir,file),'utf8'))
async function agenda(ch,start,end,title='Judul Personal rahasia'){
  return db.transaction(async tx=>{
    await actor(tx,ch)
    return (await tx.query('insert into calendar_slots(title,starts_at,ends_at) values($1,$2,$3) returning id,title,kind,starts_at,ends_at',[title,start,end])).rows[0]
  })
}

const range=(from,until)=>({p_task:null,p_from:from,p_until:until})
const impact=(scope)=>call('b','impact',{p_team:team,...scope})
async function report(scope, preview, requestId=randomUUID()){
  return call('b','report',{p_team:team,p_request:requestId,p_note:'Catatan terbatas',p_review:preview.review,...scope})
}
const options=(actor,id,from,until)=>call(actor,'report_options',{p_team:team,p_report:id,p_from:from,p_until:until})
const taskBy=(snapshot,id)=>snapshot.tasks.find(t=>t.id===id)
const absent=e=>e.code==='PT409'&&e.message==='team_reported_unavailable'
const slotAt=(slot,start,end)=>assert.deepEqual([Date.parse(slot.starts_at),Date.parse(slot.ends_at)],
  [Date.parse(start),Date.parse(end)])
try{
  const pendingScope=range(time(6),time(7))
  const pendingPreview=await impact(pendingScope)
  assert.equal(pendingPreview.items.length,1)
  assert.equal(pendingPreview.items[0].approved,null)
  assert.equal(pendingPreview.items[0].pending.id,pendingId)
  const pendingReport=await report(pendingScope,pendingPreview)
  assert.equal(await report(pendingScope,pendingPreview),pendingReport)
  const first=(await detail('a')).range_reports.find(r=>r.report_id===pendingReport)
  assert.deepEqual(first.pending_impacts,[{task_id:pending,proposal_id:pendingId}])
  assert.equal(first.note,'Catatan terbatas')
  assert.deepEqual((await detail('c')).range_reports,[])
  await assert.rejects(()=>propose(pending,time(6)),absent)
  assert.equal(await decide(pendingId),'conflict')
  assert.equal(await decide(pendingId),'conflict')
  assert.equal(taskBy(await detail('a'),pending).slot,null)
  const afterPending=await assign('Setelah usulan lama ditutup',time(14),'low')
  await assert.rejects(()=>propose(afterPending,time(6)),absent)
  assert.deepEqual(await options('a',pendingReport,time(6),time(10)),[])
  console.log('PASS pending-only report, role-scoped impact, approval denial, repeat decision and new proposal after pending conflict')

  const scope=range(time(7),time(9))
  const reportId=await report(scope,await impact(scope))
  for(const ch of 'de') await agenda(ch,time(9),time(10))
  await agenda('b',time(9,'30'),time(10))
  let snapshot=await options('a',reportId,time(9),time(13))
  const urgentOption=snapshot.find(t=>t.task_id===urgent)
  assert.equal(urgentOption.longest_minutes,30)
  assert.deepEqual(urgentOption.candidates,[])
  assert.deepEqual(urgentOption.alternatives.map(a=>a.member_id),[users.c.id])
  assert.deepEqual(Object.keys(urgentOption.alternatives[0]).sort(),['member_id','slot'])
  assert.deepEqual(Object.keys(urgentOption.alternatives[0].slot).sort(),['ends_at','slack_minutes','starts_at'])
  slotAt(urgentOption.alternatives[0].slot,time(9),time(10))
  assert.deepEqual((await options('b',reportId,time(9),time(13))).find(t=>t.task_id===urgent).alternatives,[])
  await assert.rejects(()=>options('c',reportId,time(9),time(13)),e=>e.code==='PT403')
  await assert.rejects(()=>options('f',reportId,time(9),time(13)),e=>e.code==='PT403')
  await assert.rejects(()=>db.transaction(async tx=>{
    await actor(tx,'a')
    await tx.query("select public.rangkai_team_free_gaps($1,$2,null,$3,$4,'{}')",[team,users.c.id,time(9),time(13)])
  }),e=>e.code==='42501')
  assert.deepEqual((await db.query("select to_regprocedure('public.rangkai_team_report_busy(uuid,uuid,timestamptz,timestamptz)') AS old")).rows, [{old:null}])
  await agenda('c',time(9),time(10))
  snapshot=await options('a',reportId,time(9),time(13))
  assert.deepEqual(snapshot.find(t=>t.task_id===urgent).alternatives,[])
  assert.equal(JSON.stringify(snapshot).includes('Judul Personal rahasia'),false)

  const candidate=snapshot.find(t=>t.task_id===movable).recommended
  slotAt(candidate,time(10),time(11))
  const late=await propose(movable,candidate.starts_at)
  await agenda('b',candidate.starts_at,candidate.ends_at)
  assert.equal(await decide(late),'conflict')
  slotAt(taskBy(await detail('b'),movable).slot,time(8),time(9))
  assert.equal(taskBy(await detail('b'),movable).unavailability.report_id,reportId)
  const moved=await propose(movable,time(11))
  assert.equal(await decide(moved),'approved')
  assert.equal(await decide(moved),'approved')
  await call('a','status',{p_team:team,p_task:urgent,p_status:'done'})
  const closed=await detail('a')
  assert.equal(taskBy(closed,urgent).unavailability,null)
  assert.equal(taskBy(closed,movable).unavailability,null)
  assert.ok(closed.range_reports.some(r=>r.report_id===reportId))
  assert.deepEqual(await options('a',reportId,time(7),time(13)),[])
  const afterClose=await assign('Tugas baru setelah dampak ditutup',time(14),'medium')
  await assert.rejects(()=>propose(afterClose,time(8)),absent)
  const replacement=await propose(afterClose,time(12))
  assert.equal(await decide(replacement),'approved')
  assert.equal((await db.query('select count(*)::int n from calendar_slots where team_task_id=$1',[movable])).rows[0].n,1)
  assert.equal(JSON.stringify(closed).includes('Judul Personal rahasia'),false)
  console.log('PASS minimum candidate payload, no raw RPC, late Personal conflict, successful move, and range active after all task impacts close')

  const high=await assign('Prioritas tinggi',time(16),'high')
  const low=await assign('Prioritas rendah',time(16),'low')
  assert.equal(await decide(await propose(high,time(2))),'approved')
  assert.equal(await decide(await propose(low,time(3))),'approved')
  const priorityScope=range(time(2),time(4))
  const priorityReport=await report(priorityScope,await impact(priorityScope))
  const tight=await options('b',priorityReport,time(13),time(14))
  slotAt(tight.find(t=>t.task_id===high).recommended,time(13),time(14))
  assert.equal(tight.find(t=>t.task_id===low).recommended,null)
  const joint=await options('b',priorityReport,time(13),time(15))
  slotAt(joint.find(t=>t.task_id===high).recommended,time(13),time(14))
  slotAt(joint.find(t=>t.task_id===low).recommended,time(14),time(15))
  const later=await options('b',priorityReport,time(6),time(10))
  for(const task of later) for(const choice of task.candidates) assert.ok(Date.parse(choice.starts_at)>=Date.parse(time(9)))
  console.log('PASS priority, non-overlapping recommendations, deadline and continued search exclusion after impacts close')

  const single = await assign('Satu slot', time(23), 'medium')
  assert.equal(await decide(await propose(single, time(18))), 'approved')
  await agenda('b', time(19, '30'), time(20))
  const singleScope = {p_task:single,p_from:null,p_until:null}
  const singleReport = await report(singleScope, await impact(singleScope))
  const [singleOption] = await options('b', singleReport, time(18), time(21))
  slotAt(singleOption.recommended, time(18, '01'), time(19, '01'))
  assert.ok(singleOption.candidates.length <= 3)
  for (const slot of singleOption.candidates) {
    assert.ok(Date.parse(slot.ends_at) <= Date.parse(time(19, '30')) || Date.parse(slot.starts_at) >= Date.parse(time(20)))
  }

  const yesterday = new Date(Date.now() - 86_400_000)
  const beforeYesterday = new Date(yesterday.getTime() - 3_600_000)
  const expired = randomUUID()
  await db.query('insert into team_unavailability(id,team_id,reporter_id,starts_at,ends_at,note) values($1,$2,$3,$4,$5,$6)',
    [expired,team,users.b.id,beforeYesterday,yesterday,'Catatan laporan berakhir'])
  const blocked = await db.query('select public.rangkai_team_report_blocks($1,$2,$3,$4) as blocked',
    [team,users.b.id,beforeYesterday,yesterday])
  assert.equal(blocked.rows[0].blocked,false)
  assert.ok(!(await detail('a')).range_reports.some(r=>r.report_id===expired))
  console.log('PASS only own slot excluded, candidate cap, and expiry independent of impacts')

  const requestId = randomUUID()
  const assignment = {p_team:team,p_assignee:users.b.id,p_title:'Judul yang sama',p_duration:60,
    p_due:time(23),p_priority:'medium',p_request:requestId}
  // Discard the first response after commit, then retry with the identical request ID.
  await call('a','assign',assignment)
  assert.equal(await call('a','assign',assignment),requestId)
  assert.equal((await detail('a')).tasks.filter(task=>task.title===assignment.p_title).length,1)
  await assert.rejects(()=>call('a','assign',{...assignment,p_title:'Isian berubah'}),
    e=>e.code==='PT409' && e.message==='team_assignment_request_mismatch')
  await assert.rejects(()=>call('b','assign',assignment),e=>e.code==='PT403')
  const nextId = randomUUID()
  assert.equal(await call('a','assign',{...assignment,p_request:nextId}),nextId)
  assert.equal((await detail('a')).tasks.filter(task=>task.title===assignment.p_title).length,2)
  console.log('PASS assignment idempotency, changed-payload conflict, role gate and deliberate duplicate title')

  const editTask=(id,title,description)=>call('a','edit_task',{p_team:team,p_task:id,p_title:title,p_description:description})
  const deleteTask=(id,by='a',inTeam=team)=>call(by,'delete_task',{p_team:inTeam,p_task:id})
  const blockedBy=message=>error=>error.code==='PT409'&&error.message===message
  const otherTeam=await call('f','create',{p_name:'Tim Lain'})
  await assert.rejects(()=>deleteTask(nextId,'a',otherTeam),e=>e.code==='PT403')
  await assert.rejects(()=>deleteTask(nextId,'f',otherTeam),e=>e.code==='PT404')
  await assert.rejects(()=>deleteTask(nextId,'b'),e=>e.code==='PT403')
  await assert.rejects(()=>call('b','edit_task',{p_team:team,p_task:nextId,p_title:'X',p_description:''}),e=>e.code==='PT403')
  await assert.rejects(()=>call('f','edit_task',{p_team:otherTeam,p_task:nextId,p_title:'X',p_description:''}),e=>e.code==='PT404')
  await deleteTask(nextId)
  assert.deepEqual((await detail('a')).tasks.filter(task=>task.title===assignment.p_title).map(task=>task.id),[requestId])
  await assert.rejects(()=>call('a','assign',{...assignment,p_request:nextId}),blockedBy('team_assignment_task_deleted'))
  await editTask(requestId,'Judul diperbarui','Deskripsi dua baris\nBaris kedua')
  assert.equal(await call('a','assign',assignment),requestId)
  const edited=taskBy(await detail('b'),requestId)
  assert.equal(edited.title,'Judul diperbarui')
  assert.equal(edited.description,'Deskripsi dua baris\nBaris kedua')
  assert.equal(edited.duration_minutes,60)
  console.log('PASS delete by ID with duplicate titles, permissions, edit and original creation receipt')

  const taskWithLateProposal=await assign('Usulan setelah konfirmasi dibuka',time(23),'low')
  assert.deepEqual(taskBy(await detail('a'),taskWithLateProposal).proposals,[])
  const lateProposal=await propose(taskWithLateProposal,time(16))
  assert.equal(taskBy(await detail('a'),taskWithLateProposal).proposals[0].id,lateProposal)
  await deleteTask(taskWithLateProposal)
  await assert.rejects(()=>decide(lateProposal),e=>e.code==='PT404')
  const beforeSlot=taskBy(await detail('a'),movable).slot
  await editTask(movable,'Judul di Kalender','Tugas dengan jadwal')
  assert.deepEqual(taskBy(await detail('a'),movable).slot,beforeSlot)
  assert.equal((await db.query('select title from calendar_slots where team_task_id=$1',[movable])).rows[0].title,'Judul di Kalender')

  const checklistTask=await assign('Pernah punya checklist',time(23),'medium')
  await call('b','checklist',{p_team:team,p_task:checklistTask,p_item:null,p_title:'Item',p_completed:null,p_remove:false})
  const item=taskBy(await detail('b'),checklistTask).checklist[0]
  await call('b','checklist',{p_team:team,p_task:checklistTask,p_item:item.id,p_title:null,p_completed:null,p_remove:true})
  assert.deepEqual(taskBy(await detail('b'),checklistTask).checklist,[])
  const statusTask=await assign('Status sempat berubah',time(23),'medium')
  await call('b','status',{p_team:team,p_task:statusTask,p_status:'in_progress'})
  for(const id of [legacyProgress,statusTask]){
    await call('b','status',{p_team:team,p_task:id,p_status:'not_started'})
    assert.equal((await db.query('select has_progress_history from team_tasks where id=$1',[id])).rows[0].has_progress_history,true)
  }
  console.log('PASS deletion after a late proposal, calendar title and persistent progress history')

  assert.equal(await call('a','assign',legacyAssignment),legacyAssignment.p_request)
  const legacyProposal=await propose(legacyAssignment.p_request,time(21))
  assert.equal(await decide(legacyProposal),'approved')
  const baselineAssignment={...legacyAssignment,p_title:'Siapkan baseline AI',p_duration:null,p_request:randomUUID()}
  const baseline=await call('a','assign',baselineAssignment)
  assert.equal(await call('a','assign',baselineAssignment),baseline)
  await assert.rejects(()=>call('a','assign',{...baselineAssignment,p_duration:60}),blockedBy('team_assignment_request_mismatch'))
  await assert.rejects(()=>call('a','assign',{...baselineAssignment,p_duration:0,p_request:randomUUID()}),e=>e.code==='23514')
  await assert.rejects(()=>propose(baseline,time(22)),e=>e.code==='PT422'&&e.message==='team_task_needs_no_slot')
  assert.deepEqual((await impact({p_task:baseline,p_from:null,p_until:null})).items,[])
  await call('b','checklist',{p_team:team,p_task:baseline,p_item:null,p_title:'Baseline siap',p_completed:null,p_remove:false})
  for(const status of ['in_progress','done']) await call('b','status',{p_team:team,p_task:baseline,p_status:status})
  await editTask(baseline,'Siapkan baseline AI','Tugas tanpa sesi')
  const completedBaseline=taskBy(await detail('b'),baseline)
  assert.equal(completedBaseline.duration_minutes,null)
  assert.equal(completedBaseline.work_status,'done')
  assert.equal(completedBaseline.checklist.length,1)
  assert.equal(completedBaseline.slot,null)
  console.log('PASS deadline-only assignment, progress, edit, no proposal or report, retry, positive duration and legacy retry/approval')

  const nextMidnight=new Date(new Date(time(17)).getTime()+24*60*60*1000).toISOString()
  const searchEnd=new Date(Date.parse(nextMidnight)+2*60*60*1000).toISOString()
  const midpointTask=await assign('Review baseline AI',searchEnd,'medium')
  const early=await propose(midpointTask,time(22))
  assert.equal(await decide(early),'approved')
  const midnightScope={p_task:midpointTask,p_from:null,p_until:null}
  const midnightReport=await report(midnightScope,await impact(midnightScope))
  const [midnightOption]=await options('b',midnightReport,nextMidnight,searchEnd)
  assert.equal(Date.parse(midnightOption.recommended.starts_at),Date.parse(nextMidnight))
  assert.equal(midnightOption.recommended.slack_minutes,60)
  console.log('PASS midnight WIB search returns the earliest fully available slot in the chosen range')

  const cancelTask=(id,by='a',inTeam=team)=>call(by,'cancel_task',{p_team:inTeam,p_task:id})
  const laterDay=new Date(Date.parse(day+'T00:00:00Z')+2*86400000).toISOString().slice(0,10)
  const cancelDayTime=h=>laterDay+'T'+String(h).padStart(2,'0')+':00:00Z'
  const cancelledTask=await assign('Batalkan setelah dijadwalkan',cancelDayTime(23),'medium')
  const originalApproval=await propose(cancelledTask,cancelDayTime(9))
  assert.equal(await decide(originalApproval),'approved')
  await call('b','status',{p_team:team,p_task:cancelledTask,p_status:'in_progress'})
  const cancelScope=range(cancelDayTime(9),cancelDayTime(10))
  const cancelReport=await report(cancelScope,await impact(cancelScope))
  const pendingReplacement=await propose(cancelledTask,cancelDayTime(11))
  assert.deepEqual(await options('a',cancelReport,cancelDayTime(10),cancelDayTime(16)),[])
  await assert.rejects(()=>cancelTask(cancelledTask,'b'),e=>e.code==='PT403')
  await assert.rejects(()=>cancelTask(cancelledTask,'f',otherTeam),e=>e.code==='PT404')
  await cancelTask(cancelledTask)
  const cancelledSnapshot=taskBy(await detail('b'),cancelledTask)
  assert.ok(cancelledSnapshot.cancelled_at)
  assert.equal(cancelledSnapshot.cancelled_by,users.a.id)
  assert.equal(cancelledSnapshot.work_status,'in_progress')
  assert.equal(cancelledSnapshot.slot,null)
  assert.equal(cancelledSnapshot.unavailability,null)
  assert.equal(cancelledSnapshot.proposals.find(p=>p.id===pendingReplacement).status,'cancelled')
  assert.equal(cancelledSnapshot.proposals.find(p=>p.id===originalApproval).status,'approved')
  await cancelTask(cancelledTask)
  assert.equal(taskBy(await detail('b'),cancelledTask).cancelled_at,cancelledSnapshot.cancelled_at)
  await assert.rejects(()=>decide(pendingReplacement),blockedBy('team_task_cancelled'))
  assert.ok((await detail('b')).range_reports.some(r=>r.report_id===cancelReport))
  const reuse=await assign('Pengguna slot dibebaskan',cancelDayTime(23),'medium')
  // The member's declared absence still blocks 09:00.
  await assert.rejects(()=>propose(reuse,cancelDayTime(9)),absent)
  assert.equal(await decide(await propose(reuse,cancelDayTime(11))),'approved')
  const past=await assign('Riwayat sesi lampau',cancelDayTime(23),'medium')
  await db.query("insert into calendar_slots(owner_id,kind,team_task_id,title,starts_at,ends_at) values($1,'team_task',$2,'Riwayat sesi lampau',now()-interval '3 hours',now()-interval '2 hours')",
    [users.b.id,past])
  await cancelTask(past)
  assert.ok(taskBy(await detail('b'),past).slot)
  console.log('PASS cancel closes pending, preserves history and active absence, rejects invalid roles, retries safely and preserves past slots')

  const deadlineAssign=(title)=>call('a','assign',{...baselineAssignment,p_title:title,p_request:randomUUID(),p_due:time(12)})
  const requestDeadline=(id,due=time(18),by='b')=>call(by,'request_deadline',{
    p_team:team,p_task:id,p_due:due,p_reason:'Perlu waktu menyelesaikan revisi',
  })
  const decideDeadline=(id,approve=true,by='a',inTeam=team)=>call(by,'decide_deadline',{
    p_team:inTeam,p_request:id,p_approve:approve,
  })
  const extensionTask=await deadlineAssign('Tugas perpanjangan')
  await assert.rejects(()=>requestDeadline(extensionTask,time(12)),e=>e.code==='PT422')
  await assert.rejects(()=>requestDeadline(extensionTask,time(18),'c'),e=>e.code==='PT403')
  await assert.rejects(()=>requestDeadline(midpointTask,time(23)),blockedBy('team_deadline_task_ineligible'))
  const extension=await requestDeadline(extensionTask)
  assert.equal(await requestDeadline(extensionTask),extension)
  await assert.rejects(()=>requestDeadline(extensionTask,time(19)),blockedBy('team_extension_pending'))
  assert.equal(Date.parse(taskBy(await detail('b'),extensionTask).due_at),Date.parse(time(12)))
  assert.equal(taskBy(await detail('c'),extensionTask).deadline_requests[0].reason,null)
  await assert.rejects(()=>decideDeadline(extension,true,'b'),e=>e.code==='PT403')
  await assert.rejects(()=>decideDeadline(extension,true,'f',otherTeam),e=>e.code==='PT404')
  assert.equal(await decideDeadline(extension,false),'rejected')
  assert.equal(Date.parse(taskBy(await detail('b'),extensionTask).due_at),Date.parse(time(12)))
  const approvedExtension=await requestDeadline(extensionTask)
  assert.equal(await decideDeadline(approvedExtension),'approved')
  assert.equal(await decideDeadline(approvedExtension),'approved')
  const extended=taskBy(await detail('b'),extensionTask)
  assert.equal(Date.parse(extended.due_at),Date.parse(time(18)))
  assert.deepEqual(extended.deadline_requests.map(item=>item.status).sort(),['approved','rejected'])

  for(const close of ['complete','cancel','stale']){
    const id=await deadlineAssign('Perpanjangan '+close)
    const pending=await requestDeadline(id)
    if(close==='complete') await call('b','status',{p_team:team,p_task:id,p_status:'done'})
    if(close==='cancel') await cancelTask(id)
    if(close==='stale') await db.query('update team_tasks set due_at=$1 where id=$2',[time(13),id])
    assert.equal(await decideDeadline(pending),'closed')
    const task=taskBy(await detail('a'),id)
    assert.equal(Date.parse(task.due_at),Date.parse(time(close==='stale'?13:12)))
    assert.equal(task.deadline_requests[0].status,'closed')
    assert.equal(task.deadline_requests[0].closed_reason,close==='stale'?'deadline_changed':'task_inactive')
  }
  console.log('PASS deadline extension: single pending, role and team checks, reject, approve, history, completion/cancellation, and stale original deadline')

  const competingDay=new Date(Date.parse(day+'T00:00:00Z')+5*86400000).toISOString().slice(0,10)
  const competingTime=h=>competingDay+'T'+String(h).padStart(2,'0')+':00:00+07:00'
  const flexibleHigh=await assign('High tenggat 14',competingTime(14),'high')
  const tightMedium=await assign('Medium tenggat 13',competingTime(13),'medium')
  assert.equal(await decide(await propose(flexibleHigh,competingTime(8))),'approved')
  assert.equal(await decide(await propose(tightMedium,competingTime(9))),'approved')
  const competingScope=range(competingTime(8),competingTime(10))
  const competingReport=await report(competingScope,await impact(competingScope))
  const competing=await options('b',competingReport,competingTime(12),competingTime(14))
  const highTogether=competing.find(item=>item.task_id===flexibleHigh)
  slotAt(highTogether.recommended,competingTime(13),competingTime(14))
  slotAt(competing.find(item=>item.task_id===tightMedium).recommended,competingTime(12),competingTime(13))
  const highAlone=highTogether.individual_candidates.find(item=>Date.parse(item.starts_at)===Date.parse(competingTime(12)))
  assert.equal(highAlone.joint_compatible,false)
  assert.ok(!highTogether.candidates.some(item=>Date.parse(item.starts_at)===Date.parse(competingTime(12))))
  assert.deepEqual(competing,(await options('b',competingReport,competingTime(12),competingTime(14))))
  const singleCompeting=await options('b',competingReport,competingTime(12),competingTime(13))
  slotAt(singleCompeting.find(item=>item.task_id===flexibleHigh).recommended,competingTime(12),competingTime(13))
  const missedMedium=singleCompeting.find(item=>item.task_id===tightMedium)
  assert.equal(missedMedium.recommended,null)
  assert.equal(missedMedium.unplaced_reason,'competes_for_slot')
  assert.equal(missedMedium.individual_candidates[0].joint_compatible,false)
  assert.deepEqual(missedMedium.candidates,[])
  console.log('PASS joint recommendations: Medium 12–13 + High 13–14; High wins the one-slot case; individual options labelled')

  const fragmentedDay=new Date(Date.parse(competingDay+'T00:00:00Z')+86400000).toISOString().slice(0,10)
  const fragmentTime=(h,m='00')=>fragmentedDay+'T'+String(h).padStart(2,'0')+':'+m+':00+07:00'
  const earlier=await assign('High tenggat 13',fragmentTime(13),'high')
  const laterDeadline=await assign('High tenggat 16',fragmentTime(16),'high')
  assert.equal(await decide(await propose(earlier,fragmentTime(8))),'approved')
  assert.equal(await decide(await propose(laterDeadline,fragmentTime(9))),'approved')
  const fragmentScope=range(fragmentTime(8),fragmentTime(10))
  const fragmentReport=await report(fragmentScope,await impact(fragmentScope))
  const equalPriority=await options('b',fragmentReport,fragmentTime(12),fragmentTime(13))
  slotAt(equalPriority.find(item=>item.task_id===earlier).recommended,fragmentTime(12),fragmentTime(13))
  assert.equal(equalPriority.find(item=>item.task_id===laterDeadline).recommended,null)
  await agenda('b',fragmentTime(13),fragmentTime(14))
  const split=await options('b',fragmentReport,fragmentTime(12),fragmentTime(15))
  slotAt(split.find(item=>item.task_id===earlier).recommended,fragmentTime(12),fragmentTime(13))
  slotAt(split.find(item=>item.task_id===laterDeadline).recommended,fragmentTime(14),fragmentTime(15))
  await agenda('b',fragmentTime(12,'30'),fragmentTime(13))
  const noFit=await options('b',fragmentReport,fragmentTime(12),fragmentTime(14,'30'))
  assert.ok(noFit.every(item=>item.recommended===null && item.candidates.length===0
    && item.individual_candidates.length===0 && item.unplaced_reason==='no_available_slot'))
  assert.equal(JSON.stringify(split).includes('Judul Personal rahasia'),false)
  console.log('PASS same-priority deadline tie-break, split free windows, and no complete slot')

  const limitDay=new Date(Date.parse(fragmentedDay+'T00:00:00Z')+86400000).toISOString().slice(0,10)
  const limitTime=h=>limitDay+'T'+String(h).padStart(2,'0')+':00:00+07:00'
  for(let i=0;i<9;i++){
    const task=await assign('Batas pencarian '+i,limitTime(23),'medium')
    assert.equal(await decide(await propose(task,limitTime(i))),'approved')
  }
  const limitScope=range(limitTime(0),limitTime(9))
  const limitReport=await report(limitScope,await impact(limitScope))
  const capped=await options('b',limitReport,limitTime(12),limitTime(21))
  assert.equal(capped.length,9)
  assert.ok(capped.every(item=>item.search_limited && item.recommended))
  assert.equal(new Set(capped.map(item=>item.recommended.starts_at)).size,9)
  console.log('PASS bounded search on reports with more than eight sessions')

  const notifyDay = new Date(Date.parse(limitDay + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  const notifyTime = hour => notifyDay + 'T' + String(hour).padStart(2, '0') + ':00:00+07:00'
  const inbox = ch => call(ch, 'notifications')
  const actionsFor = async (ch, source) => (await inbox(ch)).items.filter(item => item.source_id === source)
  const readNotice = (ch, id) => call(ch, 'read_notification', { p_notification: id })
  const notifiedTask = await assign('Uji notifikasi jadwal', notifyTime(23), 'medium')
  const initial = await propose(notifiedTask, notifyTime(9), 0)
  assert.equal(await propose(notifiedTask, notifyTime(9), 0), initial)
  const [savedNotice, ...duplicates] = await actionsFor('a', initial)
  assert.deepEqual(duplicates, [])
  assert.equal(savedNotice.task_id, notifiedTask)
  assert.equal(savedNotice.team_id, team)
  assert.equal(savedNotice.kind, 'schedule')
  assert.equal(savedNotice.status, 'pending')
  assert.equal(savedNotice.read_at, null)
  assert.deepEqual(await actionsFor('b', initial), [])
  assert.deepEqual(await inbox('f'), { unread_count: 0, items: [] })
  await assert.rejects(() => readNotice('b', savedNotice.id), error => error.code === 'PT404')
  await assert.rejects(() => readNotice('f', savedNotice.id), error => error.code === 'PT404')
  await assert.rejects(() => db.transaction(async tx => {
    await actor(tx, 'b')
    await tx.query('select * from public.team_notifications')
  }), error => error.code === '42501')
  const unread = (await inbox('a')).unread_count
  const readAt = await readNotice('a', savedNotice.id)
  assert.deepEqual(await readNotice('a', savedNotice.id), readAt)
  assert.equal((await inbox('a')).unread_count, unread - 1)
  assert.equal(await decide(initial), 'approved')
  assert.equal(await decide(initial), 'approved')
  assert.equal(await propose(notifiedTask, notifyTime(9), 0), initial)
  assert.deepEqual((await actionsFor('b', initial)).map(item => item.status), ['approved'])

  const replacementInput = {
    p_team: team, p_task: notifiedTask, p_request: randomUUID(),
    p_at: notifyTime(11), p_kind: 'schedule', p_version: 1, p_reason: null,
  }
  const notificationReplacement = await call('b', 'submit_once', replacementInput)
  assert.equal(await call('b', 'submit_once', replacementInput), notificationReplacement)
  assert.deepEqual((await actionsFor('a', notificationReplacement)).map(item => item.kind), ['replacement'])
  await agenda('b', notifyTime(11), notifyTime(12), 'Judul Personal notifikasi rahasia')
  assert.equal(await decide(notificationReplacement), 'conflict')
  assert.equal(await decide(notificationReplacement), 'conflict')
  assert.equal(await call('b', 'submit_once', replacementInput), notificationReplacement)
  await assert.rejects(() => call('b', 'submit_once', { ...replacementInput, p_at: notifyTime(13) }),
    error => error.code === 'PT409' && error.message === 'team_submission_request_mismatch')
  assert.deepEqual((await actionsFor('b', notificationReplacement)).map(item => item.status), ['conflict'])
  assert.equal(JSON.stringify(await inbox('b')).includes('Judul Personal notifikasi rahasia'), false)
  slotAt(taskBy(await detail('a'), notifiedTask).slot, notifyTime(9), notifyTime(10))
  const unreadBeforeError = (await inbox('a')).unread_count
  await assert.rejects(() => propose(notifiedTask, notifyTime(11), 1), error => error.code === 'PT409')
  assert.equal((await inbox('a')).unread_count, unreadBeforeError)
  let uncommitted
  await assert.rejects(() => db.transaction(async tx => {
    await actor(tx, 'b')
    uncommitted = (await tx.query('select public.rangkai_team_propose($1,$2,$3,1) as id', [
      team, notifiedTask, notifyTime(13),
    ])).rows[0].id
    throw new Error('rollback fixture')
  }), /rollback fixture/)
  assert.deepEqual(await actionsFor('a', uncommitted), [])
  assert.equal((await inbox('a')).unread_count, unreadBeforeError)
  assert.equal(taskBy(await detail('a'), notifiedTask).proposals.some(item => item.id === uncommitted), false)

  const notificationDeadlineTask = await call('a', 'assign', {
    p_team: team, p_assignee: users.b.id, p_title: 'Uji notifikasi tenggat',
    p_due: notifyTime(18), p_duration: null, p_priority: 'medium',
  })
  const deadlineNoticeInput = {
    p_team: team, p_task: notificationDeadlineTask, p_request: randomUUID(), p_at: notifyTime(20),
    p_kind: 'deadline', p_version: null, p_reason: 'Alasan pribadi uji',
  }
  const extensionRequest = await call('b', 'submit_once', deadlineNoticeInput)
  assert.equal(await call('b', 'submit_once', deadlineNoticeInput), extensionRequest)
  assert.deepEqual((await actionsFor('a', extensionRequest)).map(item => item.kind), ['deadline'])
  assert.equal(JSON.stringify(await inbox('a')).includes(deadlineNoticeInput.p_reason), false)
  const denial = { p_team: team, p_request: extensionRequest, p_approve: false }
  assert.equal(await call('a', 'decide_deadline', denial), 'rejected')
  assert.equal(await call('a', 'decide_deadline', denial), 'rejected')
  assert.equal(await call('b', 'submit_once', deadlineNoticeInput), extensionRequest)
  assert.equal(taskBy(await detail('a'), notificationDeadlineTask).deadline_requests.length, 1)
  assert.deepEqual((await actionsFor('b', extensionRequest)).map(item => item.status), ['rejected'])
  const revisedAttempt = { ...deadlineNoticeInput, p_request: randomUUID() }
  const revisedRequest = await call('b', 'submit_once', revisedAttempt)
  assert.notEqual(revisedRequest, extensionRequest)
  assert.equal((await actionsFor('a', revisedRequest)).length, 1)
  const acceptedExtension = { p_team: team, p_request: revisedRequest, p_approve: true }
  assert.equal(await call('a', 'decide_deadline', acceptedExtension), 'approved')
  assert.equal(await call('b', 'submit_once', revisedAttempt), revisedRequest)
  assert.deepEqual((await actionsFor('b', revisedRequest)).map(item => item.status), ['approved'])
  assert.deepEqual((await actionsFor('b', notificationDeadlineTask)).map(item => item.kind), ['assignment'])
  console.log('PASS approval inbox: initial and replacement proposals, extension, results, replay, recipient gate, and transaction rollback')

  const responsibility = async (ch, taskId) => (await inbox(ch)).items
    .filter(item => item.task_id === taskId).map(item => [item.kind, item.status])
  assert.deepEqual(await responsibility('b', urgent), [])
  const newAssignment = duration => ({
    p_team: team, p_assignee: users.c.id, p_title: duration ? 'Notifikasi tugas bersesi' : 'Notifikasi tugas deadline',
    p_due: notifyTime(23), p_duration: duration, p_priority: 'medium', p_request: randomUUID(),
  })
  for (const duration of [null, 60]) {
    const input = newAssignment(duration)
    const id = await call('a', 'assign', input)
    assert.equal(await call('a', 'assign', input), id)
    const notices = await actionsFor('c', id)
    assert.equal(notices.length, 1)
    assert.deepEqual([notices[0].kind, notices[0].status, notices[0].task_id], ['assignment', 'assigned', id])
    assert.equal(notices[0].read_at, null)
    for (const other of ['a', 'b', 'f']) assert.deepEqual(await actionsFor(other, id), [])
    await assert.rejects(() => readNotice('b', notices[0].id), error => error.code === 'PT404')
    await assert.rejects(() => readNotice('f', notices[0].id), error => error.code === 'PT404')
    await readNotice('c', notices[0].id)
    await call('a', 'edit_task', { p_team: team, p_task: id, p_title: input.p_title, p_description: '' })
    assert.deepEqual(await responsibility('c', id), [['assignment', 'assigned']])

    const source = duration
      ? await call('c', 'propose', { p_team: team, p_task: id, p_start: notifyTime(16), p_version: 0 })
      : await call('c', 'request_deadline', {
        p_team: team, p_task: id, p_due: new Date(Date.parse(notifyTime(23)) + 86400000).toISOString(),
        p_reason: 'Uji pembatalan',
      })
    await assert.rejects(() => db.transaction(async tx => {
      await actor(tx, 'a')
      await tx.query('select public.rangkai_team_cancel_task($1,$2)', [team, id])
      throw new Error('rollback pembatalan')
    }), /rollback pembatalan/)
    assert.equal(taskBy(await detail('c'), id).cancelled_at, null)
    assert.deepEqual(await responsibility('c', id), [['assignment', 'assigned']])

    await cancelTask(id)
    await cancelTask(id)
    const cancelled = taskBy(await detail('c'), id)
    assert.ok(cancelled.cancelled_at)
    assert.equal(duration
      ? cancelled.proposals.find(item => item.id === source).status
      : cancelled.deadline_requests.find(item => item.id === source).status, duration ? 'cancelled' : 'closed')
    assert.deepEqual(await responsibility('c', id), [['task_cancelled', 'cancelled'], ['assignment', 'assigned']])
    for (const other of ['a', 'b', 'f']) assert.deepEqual(await actionsFor(other, id), [])
    await assert.rejects(() => detail('f'), error => error.code === 'PT403')
  }
  const rolledBack = newAssignment(null)
  await assert.rejects(() => db.transaction(async tx => {
    await actor(tx, 'a')
    const { p_team, p_assignee, p_title, p_duration, p_due, p_priority, p_request } = rolledBack
    await tx.query('select public.rangkai_team_assign($1,$2,$3,$4,$5,$6,$7)', [
      p_team, p_assignee, p_title, p_duration, p_due, p_priority, p_request,
    ])
    throw new Error('rollback penugasan')
  }), /rollback penugasan/)
  assert.deepEqual(await actionsFor('c', rolledBack.p_request), [])
  assert.ok(!(await detail('c')).tasks.some(task => task.id === rolledBack.p_request))
  const done = await call('a', 'assign', rolledBack)
  await call('c', 'status', { p_team: team, p_task: done, p_status: 'done' })
  await assert.rejects(() => cancelTask(done), error => error.code === 'PT409')
  assert.deepEqual(await responsibility('c', done), [['assignment', 'assigned']])
  console.log('PASS responsibility inbox: both assignment types, no-op edit, replay and rollback, cancellation with pending requests, recipient isolation')

  const future = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)
  const makeTask = title => db.transaction(async tx => {
    await actor(tx, 'f')
    return (await tx.query("insert into personal_tasks(title,duration_minutes,priority) values ($1,60,'medium') returning id", [title])).rows[0].id
  })
  const savePersonal = (who, taskId, from, to) => db.transaction(async tx => {
    await actor(tx, who)
    return (await tx.query('select public.save_personal_task_schedule($1,$2::jsonb) as result', [
      taskId, JSON.stringify([{ starts_at: from, ends_at: to }]),
    ])).rows[0].result
  })
  const countPersonal = async id => (await db.query(
    'select count(*)::int as count from calendar_slots where personal_task_id=$1', [id],
  )).rows[0].count
  const checked = await makeTask('Usulan Asisten')
  const from = future + 'T08:00:00+07:00'
  const to = future + 'T09:00:00+07:00'
  assert.equal(await countPersonal(checked), 0)
  await assert.rejects(() => savePersonal('a', checked, from, to), e => e.code === 'PT404')
  await assert.rejects(() => savePersonal('f', checked, from, future + 'T08:30:00+07:00'), e => e.code === 'PT422')
  await assert.rejects(() => savePersonal('f', checked, '2025-01-01T08:00:00Z', '2025-01-01T09:00:00Z'),
    e => e.code === 'PT409' && e.message === 'slot_expired')
  await agenda('f', from, to)
  await assert.rejects(() => savePersonal('f', checked, from, to), e => e.code === '23P01')
  assert.equal(await countPersonal(checked), 0)
  const openFrom = future + 'T10:00:00+07:00'
  const openTo = future + 'T11:00:00+07:00'
  assert.equal((await savePersonal('f', checked, openFrom, openTo)).already_saved, false)
  assert.equal((await savePersonal('f', checked, openFrom, openTo)).already_saved, true)
  assert.equal(await countPersonal(checked), 1)
  console.log('PASS Personal task creation alone, ownership, duration, expiry, fresh conflict, and idempotent confirmation')

  const editPersonal = (who, taskId, { title = 'Edit judul', duration = 90, due = null, sessions = 1 } = {}) =>
    db.transaction(async tx => {
      await actor(tx, who)
      return (await tx.query("select * from public.rangkai_personal_edit_task($1,$2,$3,$4,'high',$5)",
        [taskId, title, duration, due, sessions])).rows[0]
    })
  const editable = await makeTask('Tugas dapat diedit')
  await assert.rejects(() => editPersonal('a', editable), e => e.code === 'PT404')
  await assert.rejects(() => editPersonal('f', editable, { duration: 0 }), e => e.code === '23514')
  const completionAs = (who, value) => db.transaction(async tx => {
    await actor(tx, who)
    return (await tx.query('update public.personal_tasks set completed = $1 where id = $2 returning completed',
      [value, editable])).rows
  })
  assert.deepEqual(await completionAs('a', true), [])
  assert.deepEqual(await completionAs('f', true), [{ completed: true }])
  for (const [column, value] of [['title', 'Lewati RPC'], ['duration_minutes', 30], ['due_at', openTo],
    ['priority', 'low'], ['session_count', 3]]) {
    for (const id of [editable, checked]) {
      await assert.rejects(() => db.transaction(async tx => {
        await actor(tx, 'f')
        await tx.query(`update public.personal_tasks set ${column} = $1 where id = $2`, [value, id])
      }), e => e.code === '42501')
    }
  }
  const editedPersonal = await editPersonal('f', editable, { due: openTo, sessions: 2 })
  assert.deepEqual([editedPersonal.id, editedPersonal.title, editedPersonal.duration_minutes, editedPersonal.session_count, editedPersonal.priority, editedPersonal.completed],
    [editable, 'Edit judul', 90, 2, 'high', true])
  assert.equal(new Date(editedPersonal.due_at).toISOString(), new Date(openTo).toISOString())
  assert.equal(await countPersonal(editable), 0)
  assert.deepEqual(await completionAs('f', false), [{ completed: false }])
  await assert.rejects(() => editPersonal('f', checked, { duration: 60 }), e => e.code === 'PT409' && e.message === 'task_already_scheduled')
  const savedRow = (await db.query('select title, ends_at from calendar_slots where personal_task_id=$1',[checked])).rows[0]
  assert.equal(savedRow.title, 'Usulan Asisten')
  assert.equal(new Date(savedRow.ends_at).toISOString(), new Date(openTo).toISOString())

  const editWins = await makeTask('Edit menang sebelum simpan sesi')
  await editPersonal('f', editWins)
  await assert.rejects(() => savePersonal('f', editWins, future + 'T12:00:00+07:00', future + 'T13:00:00+07:00'),
    e => e.code === 'PT422' && e.message === 'schedule_invalid')
  assert.equal(await countPersonal(editWins), 0)
  assert.equal((await savePersonal('f', editWins, future + 'T12:00:00+07:00', future + 'T13:30:00+07:00')).session_count, 1)
  console.log('PASS Personal edit checks owner, input, metadata and status, with stale edit and stale slot rejected')

  await db.query(`insert into public.team_notifications(team_id,recipient_id,task_id,source_id,kind,status)
    select $1,$2,$3,gen_random_uuid(),'assignment','assigned' from generate_series(1,57)`,
  [team, users.b.id, notifiedTask])
  const priorA = await inbox('a')
  const priorB = await inbox('b')
  assert.equal(priorB.items.length, 50)
  assert.ok(priorB.unread_count > priorB.items.length)
  const firstRead = await readNotice('b', priorB.items[0].id)
  const readB = await call('b', 'read_all_notifications')
  assert.equal(readB.unread_count, 0)
  assert.equal(readB.items.length, 50)
  assert.ok(readB.items.every(item => item.read_at && item.task_id && item.source_id))
  assert.deepEqual(await inbox('a'), priorA)
  assert.deepEqual(await readNotice('b', priorB.items[0].id), firstRead)
  assert.deepEqual(await call('b', 'read_all_notifications'), readB)
  assert.deepEqual(await call('f', 'read_all_notifications'), { unread_count: 0, items: [] })
  console.log('PASS read-all includes rows beyond first page, preserves original read time and links, and isolates accounts')

  const scheduled = await assign('Sesi untuk dihapus permanen',cancelDayTime(23),'medium')
  const approved = await propose(scheduled,cancelDayTime(15))
  assert.equal(await decide(approved),'approved')
  const pendingAtDeletion = await propose(scheduled,cancelDayTime(16))
  assert.ok(taskBy(await detail('b'),scheduled).slot)
  for (const [label, id] of [
    ['approved and pending schedule', scheduled], ['deadline history', extensionTask],
    ['completed with checklist', baseline], ['cancelled with past session', past],
    ['cancelled with reported impact', cancelledTask],
  ]) {
    await assert.rejects(()=>deleteTask(id,'b'),e=>e.code==='PT403')
    await assert.rejects(()=>deleteTask(id,'f'),e=>e.code==='PT403')
    await assert.rejects(()=>deleteTask(id,'f',otherTeam),e=>e.code==='PT404')
    assert.ok(taskBy(await detail('b'),id),label)
    await deleteTask(id)
    assert.ok(!(await detail('b')).tasks.some(task=>task.id===id),label)
    for (const table of ['calendar_slots','team_schedule_proposals','team_deadline_requests',
      'team_task_checklist','team_unavailability_tasks','team_notifications']) {
      const key = table === 'calendar_slots' ? 'team_task_id' : 'task_id'
      assert.deepEqual((await db.query(`select 1 from ${table} where ${key}=$1`,[id])).rows,[],`${label}: ${table}`)
    }
  }
  await assert.rejects(()=>decide(pendingAtDeletion),e=>e.code==='PT404')
  await assert.rejects(()=>decideDeadline(approvedExtension),e=>e.code==='PT404')
  assert.ok((await detail('b')).range_reports.some(report=>report.report_id===cancelReport))
  await agenda('b',cancelDayTime(15),cancelDayTime(16))
  console.log('PASS permanent deletion by role and status, cascades, obsolete approvals and slot reuse')
} finally {
  await db.close()
}
