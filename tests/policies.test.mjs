import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { policyStatus, recordAssessment, requireAssessment } from '../scripts/policies.mjs';
import { applyPlan, loadGarden, objectDigest, preparePlan, repositoryDigest, resumePlan, reviewBundle, sha256, validateGarden } from '../scripts/lib/garden.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-policies-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (p, content) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), content); };
  put('config/skill-policy.json', JSON.stringify({ schemaVersion: 1, policySkills: ['skills/design-policy', 'skills/writing-policy'] }));
  for (const name of ['design-policy', 'writing-policy', 'example']) put(`skills/${name}/SKILL.md`, `# ${name}\n`);
  put('.agents/skills/maintain/SKILL.md', '# Maintain\n');
  put('scripts/maintain.mjs', '// original\n');
  put('config/garden.json', JSON.stringify({schemaVersion:1, repository:'owner/knowledge', ref:'main', knowledgePath:'knowledge'}));
  put('state/garden.json', JSON.stringify({schemaVersion:1,snapshot:null,managed:{},reports:[],reviewedTree:null,applied:[]}));
  const assess = () => {
    const s = policyStatus(root);
    return {schemaVersion:1,policyDigest:s.policyDigest,scopeDigest:s.scopeDigest,evaluations:s.targets.map(target => ({...target,outcome:'unchanged',reason:'The current scope and execution boundary already meet the policy.'}))};
  };
  return { root, put, assess };
}

test('policy edits invalidate every skill, policy itself and maintenance even while upstream sleeps', t => {
  const { root, put, assess } = fixture(t);
  assert.equal(recordAssessment(root, assess()).valid, true);
  put('skills/design-policy/references/verbs.md', '# Changed reference\n');
  const status = policyStatus(root);
  assert.equal(status.pending.length, 5);
  assert.ok(status.pending.some(t => t.path === '@maintenance'));
  assert.throws(() => requireAssessment(root), /assessment required/);
  const cli = spawnSync(process.execPath, [path.resolve('scripts/garden.mjs'), 'next', '--root', root], {encoding:'utf8'});
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).kind, 'policy');
  assert.equal(JSON.parse(cli.stdout).baseStateDigest, objectDigest(loadGarden(root).state));
});

test('individual changes require reevaluation without rewriting unrelated skill bytes', t => {
  const { root, put, assess } = fixture(t);
  recordAssessment(root, assess());
  const untouched = fs.readFileSync(path.join(root, 'skills/design-policy/SKILL.md'));
  put('skills/example/SKILL.md', '# Changed example\n');
  assert.deepEqual(policyStatus(root).pending.map(t => t.path), ['skills/example']);
  assert.equal(recordAssessment(root, assess()).valid, true);
  assert.deepEqual(fs.readFileSync(path.join(root, 'skills/design-policy/SKILL.md')), untouched);
  put('scripts/maintain.mjs', '// self improvement\n');
  assert.deepEqual(policyStatus(root).pending.map(t => t.path), ['@maintenance']);
});

test('new and retired skills invalidate the full target inventory', t => {
  const { root, put, assess } = fixture(t);
  recordAssessment(root, assess());
  put('skills/another/SKILL.md', '# New\n');
  assert.equal(policyStatus(root).pending.length, 6);
  recordAssessment(root, assess());
  fs.unlinkSync(path.join(root, 'skills/another/SKILL.md'));
  assert.equal(policyStatus(root).pending.length, 5);
});

test('stale, missing, duplicate and unexplained assessments cannot satisfy the gate', t => {
  const { root, put, assess } = fixture(t);
  for (const mutate of [a => { a.policyDigest = 'old'; }, a => {a.scopeDigest='old';}, a => { a.evaluations.pop(); }, a => { a.evaluations[0] = a.evaluations[1]; }, a => { a.evaluations[0].digest='old'; }, a => { a.evaluations[0].reason=' '; }]) {
    const input = assess(); mutate(input);
    assert.throws(() => recordAssessment(root, input));
  }
  const before = assess(); put('scripts/maintain.mjs', '// changed during evaluation\n');
  assert.throws(() => recordAssessment(root, before), /stale/);
  put('state/journal.json', '{}');
  assert.throws(() => recordAssessment(root, assess()), /journal/);
});

test('journal recovery outranks policy reevaluation without requiring network or snapshot', t => {
  const { root, put } = fixture(t);
  put('state/journal.json', JSON.stringify({planDigest:'pending',plan:{kind:'policy'}}));
  const cli = spawnSync(process.execPath, [path.resolve('scripts/garden.mjs'), 'next', '--root', root], {encoding:'utf8'});
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).kind, 'resume');
});

test('saved evaluation inventories reject duplicates and unknown targets just as recording does', t => {
  const {root,put,assess}=fixture(t);
  const good=assess(); recordAssessment(root,good);
  for(const mutate of [
    a=>a.evaluations.push({...a.evaluations[0]}),
    a=>a.evaluations.push({...a.evaluations[0],outcome:'rejected',reason:'Conflicts with the first record.'}),
    a=>{a.evaluations[0]={...a.evaluations[1]};},
    a=>a.evaluations.push({...a.evaluations[0],path:'skills/unknown'}),
    a=>{a.evaluations[0].path='skills/unknown';},
    a=>a.evaluations.pop()
  ]) {
    const input=structuredClone(good); mutate(input);
    assert.throws(()=>recordAssessment(root,input));
    put('state/policy-assessment.json',JSON.stringify(input));
    const status=policyStatus(root);
    assert.equal(status.valid,false);
    assert.deepEqual(status.pending,status.targets);
    assert.throws(()=>requireAssessment(root),/assessment required/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'state/policy-assessment.json'))),input);
  }
  assert.equal(recordAssessment(root,{...good,evaluations:[...good.evaluations].reverse()}).valid,true);
});

test('malformed saved evaluation records fail closed without a reader type error and can be repaired', t => {
  const {root,put,assess}=fixture(t); const good=assess();
  for(const input of [null,[],{...good,evaluations:null},{...good,evaluations:{}},{...good,evaluations:[null,...good.evaluations.slice(1)]},{...good,evaluations:[[],...good.evaluations.slice(1)]},{...good,evaluations:[{...good.evaluations[0],path:17},...good.evaluations.slice(1)]}]) {
    put('state/policy-assessment.json',JSON.stringify(input));
    assert.throws(()=>recordAssessment(root,input));
    const status=policyStatus(root);
    assert.equal(status.valid,false);assert.deepEqual(status.pending,status.targets);
    assert.throws(()=>requireAssessment(root),/assessment required/);
    assert.equal(recordAssessment(root,structuredClone(good)).valid,true);
  }
});

test('an invalid individual evaluation retains partial pending and writer-reader agreement', t => {
  const {root,put,assess}=fixture(t);const good=assess();
  for(const change of [{digest:'old'},{outcome:'rejected'},{reason:' '},{reason:null}]) {
    const input=structuredClone(good);Object.assign(input.evaluations[1],change);
    put('state/policy-assessment.json',JSON.stringify(input));
    assert.deepEqual(policyStatus(root).pending.map(t=>t.path),[good.evaluations[1].path]);
    assert.throws(()=>recordAssessment(root,input));
    assert.throws(()=>requireAssessment(root),/assessment required/);
  }
  for(const change of [{schemaVersion:2},{policyDigest:'old'},{scopeDigest:'old'}]) {
    put('state/policy-assessment.json',JSON.stringify({...good,...change}));
    const status=policyStatus(root);assert.deepEqual(status.pending,status.targets);
  }
});

test('persisted duplicate evaluations stop CLI gates and select policy before source work', t => {
  const {root,put,assess,snapshot}=seeded(t);const good=assess();
  const input=structuredClone(good);input.evaluations.push({...input.evaluations[0]});
  put('state/policy-assessment.json',JSON.stringify(input));
  for(const [script,args] of [['scripts/policies.mjs',['check']],['scripts/garden.mjs',['validate','--root',root]]]) {
    const cli=spawnSync(process.execPath,[path.resolve(script),...args],{cwd:root,encoding:'utf8'});
    assert.equal(cli.status,1,cli.stdout);assert.match(cli.stderr,/assessment required/);
  }
  const next=spawnSync(process.execPath,[path.resolve('scripts/garden.mjs'),'next','--root',root],{cwd:root,encoding:'utf8'});
  assert.equal(next.status,0,next.stderr);assert.equal(JSON.parse(next.stdout).kind,'policy');
  const plan={schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'review',rationale:'Invalid assessment must not allow source work.',snapshot,operations:[],provenance:[],reports:[],reviewComplete:true};
  assert.throws(()=>applyPlan(root,plan),/policy assessment required/);
  assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
  assert.equal(recordAssessment(root,good).valid,true);
  assert.equal(requireAssessment(root).valid,true);
});

test('policy plans preserve source snapshot and reports and recover partial writes', t => {
  const { root, put } = fixture(t);
  const commit = 'a'.repeat(40);
  const source = {id:'k-example',type:'principle',title:'Example',path:'knowledge/principles/example.md',blob:'b'.repeat(40),digest:'c'.repeat(64),url:`https://github.com/owner/knowledge/blob/${commit}/knowledge/principles/example.md`};
  const snapshot = {schemaVersion:1,repository:'owner/knowledge',commit,tree:'d'.repeat(40),entries:[source]};
  const {id,path:sourcePath,blob,digest} = source;
  const original = '# example\n';
  const state = {schemaVersion:1,snapshot,managed:{'skills/example/SKILL.md':{digest:sha256(original),sources:[{id,path:sourcePath,blob,digest}]}},reports:[{status:'open',fingerprint:'keep'}],reviewedTree:snapshot.tree,applied:[]};
  put('state/garden.json', JSON.stringify(state));
  const plan = {schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Apply current design policy without unrelated source/report work.',snapshot,operations:[{path:'skills/example/SKILL.md',expectedDigest:sha256(original),content:'# Revised example\n'}],provenance:[],reports:[]};
  assert.throws(() => applyPlan(root, {...plan,snapshot:{...snapshot,commit:'e'.repeat(40),entries:[{...source,url:source.url.replace(commit,'e'.repeat(40))}]}}), /preserve/);
  assert.throws(() => applyPlan(root, {...plan,resolution:{outcome:'unrelated'}}), /cannot resolve/);
  assert.throws(() => applyPlan(root, {...plan,operations:[{path:'skills/design-policy/SKILL.md',expectedDigest:sha256('# design-policy\n'),content:'# Changed\n'}]}), /Git history/);
  assert.throws(() => applyPlan(root, plan, {afterOperation:() => {throw new Error('simulated interruption');}}), /interruption/);
  assert.equal(resumePlan(root).applied, true);
  const after = loadGarden(root).state;
  assert.deepEqual(after.snapshot, snapshot);
  assert.deepEqual(after.reports, state.reports);
  assert.equal(after.reviewedTree, null);
  assert.equal(after.managed['skills/example/SKILL.md'].digest, sha256('# Revised example\n'));
});

function seeded(t) {
  const f=fixture(t), commit='a'.repeat(40);
  const source={id:'k-example',type:'principle',title:'Example',path:'knowledge/principles/example.md',blob:'b'.repeat(40),digest:'c'.repeat(64),url:`https://github.com/owner/knowledge/blob/${commit}/knowledge/principles/example.md`};
  const snapshot={schemaVersion:1,repository:'owner/knowledge',commit,tree:'d'.repeat(40),entries:[source]};
  const {id,path:p,blob,digest}=source;
  f.put('state/garden.json',JSON.stringify({schemaVersion:1,snapshot,managed:{'skills/example/SKILL.md':{digest:sha256('# example\n'),sources:[{id,path:p,blob,digest}]}},reports:[],reviewedTree:null,applied:[]}));
  return {...f,snapshot};
}

test('new reviews reject file operations and provenance-only changes before creating a journal', t => {
  const {root,put,assess,snapshot}=seeded(t);
  const alternative={...snapshot.entries[0],id:'k-alternative',path:'knowledge/principles/alternative.md',blob:'e'.repeat(40),digest:'f'.repeat(64),url:`https://github.com/owner/knowledge/blob/${snapshot.commit}/knowledge/principles/alternative.md`};
  snapshot.entries.push(alternative);
  const state=loadGarden(root).state; state.snapshot=snapshot; put('state/garden.json',JSON.stringify(state));
  recordAssessment(root,assess());
  const p='skills/example/SKILL.md', original=fs.readFileSync(path.join(root,p));
  const {id,path:sourcePath,blob,digest}=alternative;
  const source={id,path:sourcePath,blob,digest};
  const cases=[
    {operations:[{path:p,expectedDigest:sha256(original),content:'# Changed\n'}],provenance:[]},
    {operations:[{path:p,expectedDigest:sha256(original),content:null}],provenance:[]},
    {operations:[{path:'skills/new/SKILL.md',expectedDigest:null,content:'# New\n'}],provenance:[{path:'skills/new/SKILL.md',sources:[source]}]},
    {operations:[],provenance:[{path:p,sources:[source]}]}
  ];
  const before=repositoryDigest(root), stateBytes=fs.readFileSync(path.join(root,'state/garden.json'));
  for(const changes of cases) {
    const plan={schemaVersion:1,baseStateDigest:objectDigest(state),kind:'review',rationale:'Review cannot also implement changes.',snapshot,reviewComplete:true,reports:[],...changes};
    assert.throws(()=>applyPlan(root,plan),/Review plans cannot change/);
    assert.deepEqual(repositoryDigest(root),before);
    assert.deepEqual(fs.readFileSync(path.join(root,'state/garden.json')),stateBytes);
    assert.deepEqual(fs.readFileSync(path.join(root,p)),original);
    assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
    assert.equal(fs.existsSync(path.join(root,'skills/new/SKILL.md')),false);
  }
});

test('empty reviews record findings or issue-free results and resume without changing generated files', t => {
  for(const findings of [false,true]) {
    const {root,assess,snapshot}=seeded(t); recordAssessment(root,assess());
    const initial=loadGarden(root).state, before=fs.readFileSync(path.join(root,'skills/example/SKILL.md'));
    const report={title:'Investigate scope',detail:'Review this judgment before changing the Skill.',scope:'skills/example',prevention:{kind:'review',reference:'docs/review.md#meaning',reason:'Meaning needs independent evaluation.'}};
    const plan={schemaVersion:1,baseStateDigest:objectDigest(initial),kind:'review',rationale:'Record only assessment results.',snapshot,operations:[],provenance:[],reports:findings?[report]:[],reviewComplete:true};
    assert.throws(()=>applyPlan(root,plan,{afterJournal:()=>{throw new Error('interrupted review');}}),/interrupted review/);
    assert.equal(resumePlan(root).applied,true);
    assert.equal(applyPlan(root,plan).alreadyApplied,true);
    const state=loadGarden(root).state;
    assert.deepEqual(state.managed,initial.managed);
    assert.deepEqual(fs.readFileSync(path.join(root,'skills/example/SKILL.md')),before);
    assert.equal(state.reviewedTree,findings?null:snapshot.tree);
    assert.equal(state.reports.filter(r=>r.status==='open').length,findings?1:0);
  }
});

test('previously saved mutating review journals retain exact recovery and applied retry compatibility', t => {
  for(const phase of ['journal','files','state']) {
    const {root,put,assess,snapshot}=seeded(t); recordAssessment(root,assess());
    const current=loadGarden(root);
    const legacy={schemaVersion:1,baseStateDigest:objectDigest(current.state),kind:'review',rationale:'Previously accepted review journal.',snapshot,operations:[{path:'skills/example/SKILL.md',expectedDigest:sha256('# example\n'),content:'# legacy\n'}],provenance:[],reports:[],reviewComplete:true};
    const journal=preparePlan(root,legacy,{...current,journal:null});
    put('state/journal.json',JSON.stringify(journal));
    if(phase!=='journal')put('skills/example/SKILL.md','# legacy\n');
    if(phase==='state')put('state/garden.json',JSON.stringify(journal.targetState));
    assert.equal(resumePlan(root).applied,true);
    assert.deepEqual(loadGarden(root).state,journal.targetState);
    assert.equal(fs.readFileSync(path.join(root,'skills/example/SKILL.md'),'utf8'),'# legacy\n');
    assert.equal(applyPlan(root,legacy).alreadyApplied,true);
    assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
  }
});

test('policy paths cannot enter generated operations through casing or new resources', t => {
  const {root,snapshot}=seeded(t);
  const before=fs.readFileSync(path.join(root,'state/garden.json'));
  const original=fs.readFileSync(path.join(root,'skills/design-policy/SKILL.md'));
  const source=loadGarden(root).state.managed['skills/example/SKILL.md'].sources;
  for(const p of ['skills/design-policy/SKILL.md','skills/Design-Policy/SKILL.md','skills/DESIGN-POLICY/SKILL.md','skills/Writing-Policy/SKILL.md']) {
    const name=p.toLowerCase().includes('writing-policy')?'writing-policy':'design-policy';
    for(const content of ['# Replaced\n',null]) {
      const plan={schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Exercise authored path protection.',snapshot,
        operations:[{path:p,expectedDigest:sha256(`# ${name}\n`),content}],provenance:content===null?[]:[{path:p,sources:source}]};
      assert.throws(()=>applyPlan(root,plan),/Policy skills use Git history/);
      assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
      assert.deepEqual(fs.readFileSync(path.join(root,'state/garden.json')),before);
      assert.deepEqual(fs.readFileSync(path.join(root,'skills/design-policy/SKILL.md')),original);
      assert.equal(fs.readFileSync(path.join(root,'skills/writing-policy/SKILL.md'),'utf8'),'# writing-policy\n');
    }
  }
  const p='skills/Design-Policy/references/new.md';
  assert.throws(()=>applyPlan(root,{schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Exercise new authored resource protection.',snapshot,
    operations:[{path:p,expectedDigest:null,content:'# New\n'}],provenance:[{path:p,sources:source}]}),/Policy skills use Git history/);
  assert.equal(fs.existsSync(path.join(root,p)),false);
  assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
  assert.deepEqual(fs.readFileSync(path.join(root,'state/garden.json')),before);
});

test('existing updates require the exact managed path and its state digest', t => {
  const {root,put,snapshot}=seeded(t);
  put('skills/unmanaged/SKILL.md','# Unmanaged\n');
  const before=fs.readFileSync(path.join(root,'state/garden.json'));
  const source=loadGarden(root).state.managed['skills/example/SKILL.md'].sources;
  for(const [p,expectedDigest] of [
    ['skills/unmanaged/SKILL.md',sha256('# Unmanaged\n')],
    ['skills/Example/SKILL.md',sha256('# example\n')],
    ['skills/example/SKILL.md',sha256('# wrong baseline\n')]
  ]) {
    const plan={schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Exercise managed update identity.',snapshot,
      operations:[{path:p,expectedDigest,content:'# Replaced\n'}],provenance:[{path:p,sources:source}]};
    assert.throws(()=>applyPlan(root,plan),/managed path and digest|canonical lowercase Skill name/);
    assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
    assert.deepEqual(fs.readFileSync(path.join(root,'state/garden.json')),before);
    assert.equal(fs.readFileSync(path.join(root,'skills/unmanaged/SKILL.md'),'utf8'),'# Unmanaged\n');
    assert.equal(fs.readFileSync(path.join(root,'skills/example/SKILL.md'),'utf8'),'# example\n');
  }
});

test('validation and review input reject authored paths in generated state', t => {
  const {root,put,snapshot}=seeded(t);
  const initial=loadGarden(root).state;
  for(const p of ['skills/design-policy/SKILL.md','skills/Design-Policy/SKILL.md']) {
    put(p,'# design-policy\n');
    const state=structuredClone(initial);
    state.managed[p]={digest:sha256('# design-policy\n'),sources:initial.managed['skills/example/SKILL.md'].sources};
    put('state/garden.json',JSON.stringify(state));
    assert.throws(()=>validateGarden(root),/Policy skills use Git history|canonical lowercase Skill name/);
    assert.throws(()=>reviewBundle(root,'.garden-cache/review.json',()=>assert.fail('No source request before state validation')),/Policy skills use Git history|canonical lowercase Skill name/);
    assert.throws(()=>applyPlan(root,{schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Reject authored provenance in current state.',snapshot,operations:[],provenance:[]}),/Policy skills use Git history|canonical lowercase Skill name/);
    assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
    assert.deepEqual(loadGarden(root).state,state);
  }
});

test('new generated skills sharing a policy name prefix still apply and recover', t => {
  const {root,snapshot}=seeded(t);
  const p='skills/design-policy-extra/SKILL.md';
  const source=loadGarden(root).state.managed['skills/example/SKILL.md'].sources;
  const plan={schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Add a generated sibling outside the authored directory.',snapshot,
    operations:[{path:p,expectedDigest:null,content:'# Extra\n'}],provenance:[{path:p,sources:source}]};
  assert.throws(()=>applyPlan(root,plan,{afterOperation:()=>{throw new Error('interrupted new sibling');}}),/interrupted/);
  assert.equal(resumePlan(root).applied,true);
  assert.equal(validateGarden(root).managedFiles,2);
  assert.equal(fs.readFileSync(path.join(root,p),'utf8'),'# Extra\n');
  assert.equal(fs.readFileSync(path.join(root,'skills/design-policy/SKILL.md'),'utf8'),'# design-policy\n');
  assert.equal(applyPlan(root,plan).alreadyApplied,true);
});

test('noncanonical Skill names and short-name aliases cannot enter plans or managed state', t => {
  const {root,put,snapshot}=seeded(t);
  const initial=loadGarden(root).state;
  const source=initial.managed['skills/example/SKILL.md'].sources;
  for(const name of ['DESIGN~1','design~1','with_underscore']) {
    const p=`skills/${name}/SKILL.md`;
    const create={schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Reject noncanonical directory identity.',snapshot,
      operations:[{path:p,expectedDigest:null,content:'# Alias\n'}],provenance:[{path:p,sources:source}]};
    assert.throws(()=>applyPlan(root,create),/canonical lowercase Skill name/);
    assert.deepEqual(loadGarden(root).state,initial);
    assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
    // The guard must not depend on 8.3 support: even a real directory with an alias-shaped name is invalid.
    put(p,'# design-policy\n');
    const contaminated=structuredClone(initial);
    contaminated.managed[p]={digest:sha256('# design-policy\n'),sources:source};
    put('state/garden.json',JSON.stringify(contaminated));
    const original=fs.readFileSync(path.join(root,p));
    assert.throws(()=>validateGarden(root),/canonical lowercase Skill name/);
    assert.throws(()=>reviewBundle(root,'.garden-cache/review.json',()=>assert.fail('No source request for a noncanonical path')),/canonical lowercase Skill name/);
    for(const content of ['# Replaced\n',null]) {
      const update={...create,baseStateDigest:objectDigest(loadGarden(root).state),operations:[{path:p,expectedDigest:sha256(original),content}]};
      assert.throws(()=>applyPlan(root,update),/canonical lowercase Skill name/);
      assert.equal(fs.existsSync(path.join(root,'state/journal.json')),false);
      assert.deepEqual(loadGarden(root).state,contaminated);
      assert.deepEqual(fs.readFileSync(path.join(root,p)),original);
      assert.equal(fs.readFileSync(path.join(root,'skills/design-policy/SKILL.md'),'utf8'),'# design-policy\n');
    }
    put('state/garden.json',JSON.stringify(initial));
  }
});

test('restoring assessed bytes cannot invalidate recovery of an interrupted policy journal', t => {
  const {root,assess,snapshot}=seeded(t);
  recordAssessment(root,assess());
  const changedSnapshot={...snapshot,tree:'e'.repeat(40)};
  const change={schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'ingest',rationale:'Update a generated skill through new source work.',snapshot:changedSnapshot,operations:[{path:'skills/example/SKILL.md',expectedDigest:sha256('# example\n'),content:'# intermediate\n'}],provenance:[]};
  applyPlan(root,change);
  assert.equal(policyStatus(root).valid,false);
  const restore={...change,baseStateDigest:objectDigest(loadGarden(root).state),kind:'policy',rationale:'Restore content that already satisfied the policy.',reviewComplete:undefined,operations:[{path:'skills/example/SKILL.md',expectedDigest:sha256('# intermediate\n'),content:'# example\n'}]};
  assert.throws(()=>applyPlan(root,restore,{afterOperation:()=>{throw new Error('interrupted after restore');}}),/interrupted/);
  assert.equal(policyStatus(root).valid,true);
  assert.equal(resumePlan(root).applied,true);
  assert.equal(loadGarden(root).state.managed['skills/example/SKILL.md'].digest,sha256('# example\n'));
});

test('new source plans obey policy priority while journal recovery and applied retries remain valid', t => {
  const {root,put,assess,snapshot}=seeded(t);
  const plan={schemaVersion:1,baseStateDigest:objectDigest(loadGarden(root).state),kind:'review',rationale:'Complete source review.',snapshot,operations:[],provenance:[],reviewComplete:true};
  for(const kind of ['ingest','report','review']) assert.throws(()=>applyPlan(root,{...plan,kind}),/policy assessment required/);
  recordAssessment(root,assess());
  assert.throws(()=>applyPlan(root,plan,{afterJournal:()=>{throw new Error('interrupted before writes');}}),/interrupted/);
  put('skills/design-policy/references/new.md','# A changed policy\n');
  assert.equal(policyStatus(root).valid,false);
  assert.equal(resumePlan(root).applied,true);
  assert.equal(applyPlan(root,plan).alreadyApplied,true);
});
