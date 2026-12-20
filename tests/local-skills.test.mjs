import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { sha256 } from '../scripts/lib/garden.mjs';
import { localSkillBinding, syncLocalSkills } from '../scripts/sync-local-skills.mjs';
import { verifyDiscovery, verifyLocalSkills } from '../scripts/verify-local-skills.mjs';

const script = path.resolve('scripts/link-skills.ps1');
const windows = { skip: process.platform !== 'win32' };
function fixture(t) {
  // Windows runners can expose TEMP through an 8.3 alias; PowerShell reports expanded paths.
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temporaryRoot, 'garden-sync-test-'));
  const source = path.join(root, 'source'), destination = path.join(root, 'destination');
  fs.mkdirSync(source); fs.mkdirSync(destination);
  const safe = p => {
    const absolute = path.resolve(root, p);
    assert.ok(absolute.startsWith(root + path.sep), `Test path escaped fixture: ${p}`);
    return absolute;
  };
  const put = (p, content) => { const f = safe(p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
  const skill = name => put(`source/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Example task.\n---\n\n## 概要\n\nExample.\n`);
  const remove = p => fs.rmSync(safe(p), { recursive: true, force: true });
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(temporaryRoot + path.sep));
    assert.equal(fs.lstatSync(root).isSymbolicLink(), false);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const run = (...extra) => spawnSync('pwsh.exe', ['-NoProfile', '-File', script, '-Source', source, '-Destination', destination, ...extra], { encoding: 'utf8', windowsHide: true });
  const sync = () => { const r = run(); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  return { root, source, destination, put, skill, remove, run, sync };
}

function gardenFixture(t) {
  const f = fixture(t), source = path.join(f.root, 'skills');
  const content = name => `---\nname: ${name}\ndescription: Example task.\n---\n\n## 概要\n\nExample.\n\n## 制約\n\nKeep scope.\n\n## フロー\n\nRead current inputs.\n`;
  for (const name of ['design-policy', 'writing-policy', 'example']) f.put(`skills/${name}/SKILL.md`, content(name));
  f.put('config/garden.json', JSON.stringify({ schemaVersion: 1, repository: 'owner/knowledge', ref: 'main', knowledgePath: 'knowledge' }));
  f.put('config/skill-policy.json', JSON.stringify({ schemaVersion: 1, policySkills: ['skills/design-policy', 'skills/writing-policy'] }));
  f.put('config/local-skills.json', JSON.stringify({ schemaVersion: 1, workspace: f.root, destination: f.destination }));
  const entry = { id: 'k-example', type: 'principle', title: 'Example', path: 'knowledge/principles/example.md', blob: 'b'.repeat(40), digest: 'c'.repeat(64), url: `https://github.com/owner/knowledge/blob/${'a'.repeat(40)}/knowledge/principles/example.md` };
  const { id, path: p, blob, digest } = entry;
  const state = { schemaVersion: 1, snapshot: { schemaVersion: 1, repository: 'owner/knowledge', commit: 'a'.repeat(40), tree: 'd'.repeat(40), entries: [entry] }, managed: { 'skills/example/SKILL.md': { digest: sha256(content('example')), sources: [{ id, path: p, blob, digest }] } }, reports: [], reviewedTree: null, applied: [] };
  const save = () => f.put('state/garden.json', JSON.stringify(state)); save();
  f.put('scripts/link-skills.ps1', fs.readFileSync(script, 'utf8'));
  // Only the local RPC result is simulated; exercise the production identity verifier, never the user's Codex inventory.
  f.put('scripts/verify-local-skills.mjs', `import fs from 'node:fs';import path from 'node:path';import {verifyDiscovery} from ${JSON.stringify(pathToFileURL(path.resolve('scripts/verify-local-skills.mjs')).href)};const source=process.argv[3];const names=process.argv[4]==='--expected-names'?JSON.parse(process.argv[5]):undefined;fs.writeFileSync(path.join(source,'..','discovery-called'),'yes');const skills=fs.readdirSync(source,{withFileTypes:true}).filter(e=>e.isDirectory()&&fs.existsSync(path.join(source,e.name,'SKILL.md'))).map(e=>({name:e.name,path:fs.realpathSync(path.join(source,e.name,'SKILL.md')),scope:'user',enabled:true}));console.log(JSON.stringify(verifyDiscovery(source,{data:[{skills,errors:[]}]},names)));\n`);
  return { ...f, source, state, save, content, sync: () => syncLocalSkills(f.root) };
}

test('active synchronization refuses a missing managed entry before changing any links or probing discovery', windows, t => {
  const {root,source,destination,sync}=gardenFixture(t); sync();
  const link=path.join(destination,'example'), stamp=fs.lstatSync(link).birthtimeMs;
  fs.unlinkSync(path.join(root,'discovery-called'));
  fs.unlinkSync(path.join(source,'example/SKILL.md'));
  assert.equal(fs.existsSync(path.join(source,'example')),true);
  assert.throws(()=>sync(),/Managed file conflict|inventory/);
  assert.equal(fs.lstatSync(link).isSymbolicLink(),true);
  assert.equal(fs.lstatSync(link).birthtimeMs,stamp);
  assert.equal(fs.existsSync(path.join(root,'discovery-called')),false);
  assert.deepEqual(fs.readdirSync(destination).sort(),['design-policy','example','writing-policy']);
});

test('active synchronization requires canonical state and policy inputs before link changes', windows, t => {
  for(const missing of ['state/garden.json','config/skill-policy.json']) {
    const {root,destination,sync}=gardenFixture(t); sync();
    const stamp=fs.lstatSync(path.join(destination,'example')).birthtimeMs;
    fs.unlinkSync(path.join(root,'discovery-called'));
    fs.unlinkSync(path.join(root,missing));
    assert.throws(()=>sync(),/Missing canonical Skill inventory/);
    assert.equal(fs.lstatSync(path.join(destination,'example')).birthtimeMs,stamp);
    assert.equal(fs.existsSync(path.join(root,'discovery-called')),false);
  }
});

test('declared PowerShell inventory rejects loss before mutation and permits an explicit retirement', windows, t => {
  const {source,destination,skill,put,sync,run}=fixture(t);
  skill('keep');skill('old');sync();
  fs.renameSync(path.join(source,'old/SKILL.md'),path.join(source,'old/notes.md'));
  put('destination/unmanaged/sentinel','keep');
  const failed=run('-ExpectedNamesJson',JSON.stringify(['keep','old']));
  assert.notEqual(failed.status,0);assert.match(failed.stderr,/inventory/);
  assert.equal(fs.lstatSync(path.join(destination,'old')).isSymbolicLink(),true);
  const retired=run('-ExpectedNamesJson',JSON.stringify(['keep']));
  assert.equal(retired.status,0,retired.stderr);
  assert.deepEqual(JSON.parse(retired.stdout).Removed,[path.join(destination,'old')]);
  assert.equal(fs.readFileSync(path.join(source,'old/notes.md'),'utf8').includes('name: old'),true);
  assert.equal(fs.readFileSync(path.join(destination,'unmanaged/sentinel'),'utf8'),'keep');
});

test('canonical synchronization preserves formal renames and retirement without touching unmanaged entries', windows, t => {
  const {root,source,destination,state,save,content,put,sync}=gardenFixture(t);sync();
  put('destination/unmanaged/sentinel','preserve');put('outside/sentinel','foreign');
  fs.symlinkSync(path.join(root,'outside'),path.join(destination,'foreign'),'junction');
  fs.renameSync(path.join(source,'example'),path.join(source,'renamed'));
  put('skills/renamed/SKILL.md',content('renamed'));
  state.managed['skills/renamed/SKILL.md']={...state.managed['skills/example/SKILL.md'],digest:sha256(content('renamed'))};
  delete state.managed['skills/example/SKILL.md'];save();
  const renamed=sync();
  assert.deepEqual(renamed.links.Created,[path.join(destination,'renamed')]);
  assert.deepEqual(renamed.links.Removed,[path.join(destination,'example')]);
  assert.deepEqual(renamed.discovery.recognized.sort(),['design-policy','renamed','writing-policy']);
  fs.renameSync(path.join(source,'renamed/SKILL.md'),path.join(source,'renamed/notes.md'));
  delete state.managed['skills/renamed/SKILL.md'];save();
  const retired=sync();assert.deepEqual(retired.links.Removed,[path.join(destination,'renamed')]);
  assert.equal(fs.readFileSync(path.join(source,'renamed/notes.md'),'utf8').includes('name: renamed'),true);
  assert.equal(fs.readFileSync(path.join(destination,'unmanaged/sentinel'),'utf8'),'preserve');
  assert.equal(fs.readFileSync(path.join(destination,'foreign/sentinel'),'utf8'),'foreign');
});

test('declared discovery expectations cannot shrink after source loss or defer validation until startup', async t => {
  const {root,source,skill}=fixture(t);skill('example');
  const response={data:[{skills:[],errors:[]}]};
  fs.unlinkSync(path.join(source,'example/SKILL.md'));
  assert.throws(()=>verifyDiscovery(source,response,['example']),/inventory|missing/);
  await assert.rejects(verifyLocalSkills(source,path.join(root,'missing-codex'),['example']),/inventory|missing/);
  skill('example');
  const entry={name:'example',path:fs.realpathSync(path.join(source,'example/SKILL.md')),scope:'user',enabled:true};
  const valid={data:[{skills:[entry],errors:[]}]};
  assert.equal(verifyDiscovery(source,valid,['example']).verified,true);
  for(const names of [undefined,null,[],['example','example'],['Example'],{}]) assert.throws(()=>verifyDiscovery(source,valid,names),/inventory|names/);
  assert.throws(()=>verifyDiscovery(source,response,Array(1)),/Invalid expected Skill names/);
});

test('declared inventory accepts count as a Skill name and does not retire it when missing', windows, t => {
  const {source,destination,skill,sync,run}=fixture(t);skill('keep');skill('count');sync();
  const args=['-ExpectedNamesJson',JSON.stringify(['keep','count'])];
  const complete=run(...args);assert.equal(complete.status,0,complete.stderr);
  assert.deepEqual(JSON.parse(complete.stdout).Removed,[]);
  fs.renameSync(path.join(source,'count/SKILL.md'),path.join(source,'count/notes.md'));
  const stamp=fs.lstatSync(path.join(destination,'count')).birthtimeMs;
  const missing=run(...args);assert.notEqual(missing.status,0);assert.match(missing.stderr,/inventory/);
  assert.equal(fs.lstatSync(path.join(destination,'count')).isSymbolicLink(),true);
  assert.equal(fs.lstatSync(path.join(destination,'count')).birthtimeMs,stamp);
  assert.equal(fs.readFileSync(path.join(source,'count/notes.md'),'utf8').includes('name: count'),true);
});

test('asynchronous discovery retains its original expected names when a library caller mutates the array', async t => {
  const {root,source,skill,put}=fixture(t);skill('example');
  const requested=path.join(root,'rpc-requested'),release=path.join(root,'rpc-release');
  put('fake-codex.mjs',`import fs from 'node:fs';import readline from 'node:readline';const input=readline.createInterface({input:process.stdin});input.on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n');if(m.method==='skills/list'){fs.writeFileSync(${JSON.stringify(requested)},'yes');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);process.stdout.write(JSON.stringify({id:m.id,result:{data:[{skills:[],errors:[]}]}})+'\\n');}},10);}});\n`);
  const names=['example'];
  const pending=verifyLocalSkills(source,[process.execPath,path.join(root,'fake-codex.mjs')],names).then(result=>({result}),error=>({error}));
  try {
    const deadline=Date.now()+10_000;
    while(!fs.existsSync(requested)) {assert.ok(Date.now()<deadline,'Fake Codex did not receive discovery request');await new Promise(resolve=>setTimeout(resolve,10));}
    fs.unlinkSync(path.join(source,'example/SKILL.md'));names.length=0;
  } finally {fs.writeFileSync(release,'yes');}
  const outcome=await pending;
  assert.match(outcome.error?.message??'',/inventory/);
});

test('junction diff handles addition, rename and broken retired targets while keeping existing links', windows, t => {
  const { source, destination, skill, remove, sync } = fixture(t);
  skill('keep'); skill('old');
  assert.equal(sync().Created.length, 2);
  const keep = path.join(destination, 'keep'), stamp = fs.lstatSync(keep).birthtimeMs;
  assert.equal(sync().Created.length, 0);
  assert.equal(fs.lstatSync(keep).birthtimeMs, stamp);
  fs.renameSync(path.join(source, 'old'), path.join(source, 'renamed'));
  // Name in SKILL.md is irrelevant to link ownership; discovery validates metadata separately.
  const renamed = sync();
  assert.deepEqual(renamed.Removed, [path.join(destination, 'old')]);
  assert.deepEqual(renamed.Created, [path.join(destination, 'renamed')]);
  assert.equal(fs.readFileSync(path.join(source, 'renamed/SKILL.md'), 'utf8').includes('name: old'), true);
  remove('source/renamed');
  assert.deepEqual(sync().Removed, [path.join(destination, 'renamed')]);
  assert.equal(fs.lstatSync(keep).birthtimeMs, stamp);
});

test('retiring a Skill removes only its junction and preserves source contents and unmanaged entries', windows, t => {
  const { source, destination, put, skill, sync } = fixture(t);
  skill('retire'); sync();
  fs.renameSync(path.join(source, 'retire/SKILL.md'), path.join(source, 'retire/notes.md'));
  put('destination/ordinary/SKILL.md', 'unmanaged directory');
  put('outside/SKILL.md', 'unmanaged target');
  fs.symlinkSync(path.join(path.dirname(source), 'outside'), path.join(destination, 'foreign'), 'junction');
  fs.symlinkSync(path.join(source, 'retire'), path.join(destination, 'different-alias'), 'junction');
  const result = sync();
  assert.deepEqual(result.Removed, [path.join(destination, 'retire')]);
  assert.equal(fs.readFileSync(path.join(source, 'retire/notes.md'), 'utf8').includes('name: retire'), true);
  assert.equal(fs.readFileSync(path.join(destination, 'ordinary/SKILL.md'), 'utf8'), 'unmanaged directory');
  assert.equal(fs.readFileSync(path.join(destination, 'foreign/SKILL.md'), 'utf8'), 'unmanaged target');
  assert.equal(fs.lstatSync(path.join(destination, 'different-alias')).isSymbolicLink(), true);
});

test('normal-directory and foreign-junction collisions fail before additions or retirements', windows, t => {
  for (const kind of ['directory', 'junction']) {
    const { source, destination, put, skill, run, sync } = fixture(t);
    skill('old'); sync();
    fs.renameSync(path.join(source, 'old/SKILL.md'), path.join(source, 'old/notes.md'));
    skill('added'); skill('collision');
    put('outside/sentinel', 'preserve');
    if (kind === 'directory') put('destination/collision/sentinel', 'preserve');
    else fs.symlinkSync(path.join(path.dirname(source), 'outside'), path.join(destination, 'collision'), 'junction');
    const result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /will not be replaced/);
    assert.equal(fs.existsSync(path.join(destination, 'added')), false);
    assert.equal(fs.lstatSync(path.join(destination, 'old')).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(destination, 'collision/sentinel'), 'utf8'), 'preserve');
  }
});

test('missing source and linked source roots do not trigger mass unlinking', windows, t => {
  const { root, source, destination, skill, remove, run, sync } = fixture(t);
  skill('keep'); sync();
  remove('source');
  assert.notEqual(run().status, 0);
  assert.equal(fs.lstatSync(path.join(destination, 'keep')).isSymbolicLink(), true);
  fs.mkdirSync(path.join(root, 'elsewhere'));
  fs.symlinkSync(path.join(root, 'elsewhere'), source, 'junction');
  assert.notEqual(run().status, 0);
  assert.equal(fs.lstatSync(path.join(destination, 'keep')).isSymbolicLink(), true);
});

test('discovery requires canonical user-scope enabled entries and rejects stale managed entries', t => {
  const { source, skill } = fixture(t); skill('example');
  const expected = { name: 'example', path: fs.realpathSync(path.join(source, 'example/SKILL.md')), scope: 'user', enabled: true };
  const response = entries => ({ data: [{ skills: entries, errors: [] }] });
  assert.equal(verifyDiscovery(source, response([expected]), ['example']).verified, true);
  for (const entry of [{...expected,scope:'repo'}, {...expected,enabled:false}, {...expected,path:path.join(os.tmpdir(),'other/SKILL.md')}]) assert.throws(() => verifyDiscovery(source, response([entry]), ['example']), /missing/);
  assert.throws(() => verifyDiscovery(source, response([expected,{...expected,name:'retired',path:path.join(source,'retired/SKILL.md')}]), ['example']), /stale/);
  assert.throws(() => verifyDiscovery(source, {data:[{skills:[expected],errors:[{path:expected.path,message:'Cannot read'}]}]}, ['example']), /could not load/);
  assert.throws(() => verifyDiscovery(source, {}, ['example']), /Invalid/);
});

test('Codex startup failure cannot be reported as verified discovery', async t => {
  const { source, root } = fixture(t);
  await assert.rejects(verifyLocalSkills(source, path.join(root, 'missing-codex'), []), /ENOENT/);
});

test('CI and another checkout cannot activate the configured local binding', t => {
  const {root,put} = fixture(t);
  put('config/local-skills.json', JSON.stringify({schemaVersion:1,workspace:'C:/different/checkout',destination:'C:/Users/example/.codex/skills'}));
  assert.equal(localSkillBinding(root), null);
  assert.equal(syncLocalSkills(root).skipped, true);
});

test('an active Windows binding refuses synchronization while a journal is unfinished', windows, t => {
  const {root,destination,put} = fixture(t);
  put('config/local-skills.json', JSON.stringify({schemaVersion:1,workspace:root,destination}));
  put('state/journal.json', '{}');
  assert.notEqual(localSkillBinding(root), null);
  assert.throws(() => syncLocalSkills(root), /unfinished journal/);
  assert.deepEqual(fs.readdirSync(destination), []);
});
