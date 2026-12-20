import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Catalog } from '../src/engine/catalog.ts';
import { installPackage, sync, uninstallPackage } from '../src/engine/packages.ts';
import { withDatabase } from '../src/storage/database.ts';
import { activate, configurations, copy, save, setModel, updates } from '../src/engine/configurations.ts';
import { createTask, readTask, saveTask, listTasks, maintain } from '../src/tasks.ts';
import { compose } from '../src/engine/workflow.ts';
import { activity, execute } from '../src/engine/execution.ts';
import { actions } from '../src/ui/menu.ts';

const env = { cwd: '.', settings: {}, prompts: {} };
function release(id, version = 1) {
  const ref = `${id}@${version}`;
  return { id, name: id, version,
    schema: { create: `DEFINE TABLE ${id}_data SCHEMALESS;`, migrations: { 2: `UPDATE ${id}_data SET body.migrated = true;` } },
    data: { initial: () => ({ value: id }), read: `SELECT VALUE body FROM ONLY type::record('${id}_data', $task);`,
      write: `UPSERT type::record('${id}_data', $task) SET body = $data;`, delete: `DELETE type::record('${id}_data', $task);` },
    register(api) {
      api.type(ref, { name: id, phases: [ref] });
      api.phase(ref, { name: 'Test' });
      api.step(ref, { name: 'Example', routes: false, advancement: 'automatic', advance: () => ({ success: true }) });
      api.workflow({ type: ref, id: ref, name: id, steps: [[ref]] });
    } };
}
async function isolated(t, packages) {
  const dir = await mkdtemp(join(tmpdir(), 'foreman-packages-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const catalog = new Catalog();
  for (const pkg of packages) catalog.discover(pkg);
  return fn => withDatabase(dir, async db => { await sync(db, catalog); return fn(db, catalog); });
}

test('isolated package data, inactive installation, model editing and destructive uninstall', async t => {
  const a = release('one'), b = release('two');
  b.fixtures = { install: 'USE DB core; CREATE settings:example SET populated = true;', remove: 'USE DB core; DELETE settings:example;' };
  const dbOp = await isolated(t, [a,b]);
  const tasks = await dbOp(async (db,c) => {
    assert.equal(c.types.size, 0);
    await installPackage(db,c,a); await installPackage(db,c,b);
    assert.equal((await configurations(db,c)).get('two@1').active, false);
    await activate(db,c,'two@1',true);
    await createTask(db,c,'p','two@1','Doomed','',env);
    const tasks = [];
    for (const [i, steps] of [['one@1','two@1','one@1'],['two@1','one@1']].entries()) {
      const flow = compose(c,{ id:`test${i}`, name:'Example', type:'one@1', steps:[steps] });
      await save(db,c,flow,true);
      const task = await createTask(db,c,'p',flow.id,'Example','',env);
      if (!i) await execute(c,flow,task,env,{kind:'advance'});
      await saveTask(db,c,task);
      tasks.push(task);
    }
    await setModel(db,c,'test0',{ provider:'example', id:'local', thinking:'high' });
    return tasks;
  });
  await dbOp(async (db,c) => {
    assert.equal((await configurations(db,c)).get('test0').workflow.model.thinking,'high');
    assert.deepEqual((await readTask(db,c,'p',tasks[0].id)).data, { one:{value:'one'}, two:{value:'two'} });
    assert.equal((await db.query('SELECT * FROM settings:example'))[0].length,1);
    await uninstallPackage(db,c,b);
  });
  await dbOp(async (db,c) => {
    assert.equal((await db.query('SELECT * FROM settings:example'))[0].length,0);
    assert.equal((await listTasks(db,'p')).length,2);
    for (const {id,workflow} of tasks) {
      const task = await readTask(db,c,'p',id);
      const flow = (await configurations(db,c)).get(workflow).workflow;
      assert.deepEqual(task.data,{one:{value:'one'}});
      assert.equal(task.position[1], flow.phases[0].steps[0].id);
    }
    await installPackage(db,c,b);
  });
});

for (const [scenario, steps] of [
  ['removing the only following step ends a waiting workflow', [['a'], ['remote@1']]],
  ['emptying the completed phase leaves only manual advancement', [['remote@1'], ['a']]],
]) test(scenario, async t => {
  let endings = 0;
  const local = { id: 'local', name: 'Local', version: 1, register(api) {
    api.type('t', { name: 'Example', phases: ['p', 'q'] });
    api.phase('p', { name: 'First', end() { endings++; } });
    api.phase('q', { name: 'Next' });
    api.step('a', { name: 'A', routes: false, advancement: 'automatic', advance: () => ({ success: true }) });
  } };
  const imported = release('remote');
  const op = await isolated(t,[local,imported]);
  const id = await op(async (db,c) => {
    await installPackage(db,c,local);
    await installPackage(db,c,imported);
    const flow = compose(c,{ id:'example', type:'t', name:'Waiting', steps });
    await save(db,c,flow,true);
    const task = await createTask(db,c,'p',flow.id,'Example','',env);
    const { active } = await execute(c,flow,task,env,{kind:'advance'});
    assert.deepEqual([...actions({active, task}).keys()], ['Advance to Next', 'Repeat First']);
    await saveTask(db,c,task);
    await uninstallPackage(db,c,imported);
    return task.id;
  });
  await op(async (db,c) => {
    const task = await readTask(db,c,'p',id);
    assert.equal(task.status,'ACTIVE');
    if (steps[0][0] === 'remote@1') {
      assert.deepEqual(task.position, ['p']);
      const flow = (await configurations(db,c)).get('example').workflow;
      const active = activity(c,flow,task,env);
      assert.deepEqual([...actions({active, task})], [['Advance to Next', 'advance-phase']]);
      const next = await execute(c,flow,task,env,{kind:'owner', name:'advance-phase', input:{}});
      assert.equal(next.active.ctx.step, 'a');
    } else {
      assert.deepEqual(task.position,[]);
      await maintain(db,c,'p',id,'COMPLETE');
      assert.equal((await readTask(db,c,'p',id)).status,'COMPLETE');
    }
    assert.equal(endings,1);
  });
});

test('explicit upgrade preserves archived executions and pinned custom references', async t => {
  const a = release('one');
  const op = await isolated(t,[a]);
  const task = await op(async (db,c) => {
    await installPackage(db,c,a);
    await activate(db,c,'one@1',true);
    const flow = copy((await configurations(db,c)).get('one@1').workflow, 'Pinned');
    await save(db,c,flow,true);
    return createTask(db,c,'p',flow.id,'Example','',env);
  });
  await op(async (db,c) => {
    const v2 = { ...release('one',2), archives:[a] };
    c.packages.set('one', v2);
    assert.deepEqual((await updates(db,c)).upgrades,['one']);
    assert.equal((await readTask(db,c,'p',task.id)).data.one.migrated,undefined);
    await installPackage(db,c,v2);
    assert.equal((await readTask(db,c,'p',task.id)).data.one.migrated,true);
    assert.equal((await configurations(db,c)).get('one@1').source,'archive');
    assert.equal((await configurations(db,c)).get(task.workflow).active,true);
    assert.deepEqual((await updates(db,c)).used,['one@1']);
  });
});
