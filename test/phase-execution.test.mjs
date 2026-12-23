import test from 'node:test';
import assert from 'node:assert/strict';
import { Artifact, prompt } from '../src/api.ts';
import { Catalog } from '../src/engine/catalog.ts';
import { activity, execute, inspectTask } from '../src/engine/execution.ts';
import { compose, occurrence } from '../src/engine/workflow.ts';
import { controls } from '../src/settings.ts';
import { guidance } from '../src/pi/tools.ts';

const env = { cwd: '.', settings: {}, prompts: {} };
const advance = { kind: 'advance' };
const owner = name => ({ kind: 'owner', name, input: {} });
function fixture(options = {}) {
  const catalog = new Catalog();
  const limit = initial => ({ limit: { label: 'Limit', initial } });
  catalog.discover({ id: 'a', version: 1, register(api) {
    api.type('t', { name: 'Example', phases: ['p', 'empty', 'q'], settings: limit(1),
      after: { back: { label: 'Go back', run(ctx) { ctx.routeTo('first', true); return {}; } } }, ...options.type });
    api.phase('p', { name: 'Plan', settings: limit(2), guidance: prompt('Phase'), ...options.phase });
    api.phase('empty', { name: 'Skip' });
    api.phase('q', { name: 'Write', ...options.final });
    api.step('last', { name: 'Last', routes: false, routingId: 'target', advancement: 'automatic', advance: () => ({ success: true }) });
  }});
  catalog.discover({ id: 'b', version: 1, register(api) {
    api.step('import', { name: 'Imported', routes: false, routingId: 'first', advancement: 'automatic', settings: limit(3),
      guidance: prompt('Step'), advance: () => ({ success: true }), ...options.step });
  }});
  catalog.resolve(new Map([['a',1], ['b',1]]));
  const workflow = compose(catalog, { name: 'Demo', id: 'w', type: 't', steps: [['import'], [], ['last']] });
  const run = { type: 't', status: 'ACTIVE', data: { a: { x: 1 }, b: { x: 2 } }, position: [] };
  return { catalog, workflow, run, view: () => activity(catalog, workflow, run, env),
    send: request => execute(catalog, workflow, run, env, request ?? { kind: 'initialize' }) };
}

test('phase boundaries, repeat guidance, free conversation and post-workflow routing', async () => {
  const { send, run, view } = fixture();
  await send();
  const { ctx } = view();
  assert.deepEqual([ctx.typeSettings.limit,ctx.phaseSettings.limit,ctx.settings.limit], [1,2,3]);
  assert.equal(ctx.state.x, 2);
  assert.equal(ctx.routeTo, undefined);
  assert.equal(view().guidance, '## Phase guidance\nPhase\n\n## Step guidance\nStep');
  assert.match((await send(advance)).announcement, /Plan.*Write/);
  assert.deepEqual(run.position, ['p']);
  assert.equal(guidance(view()), '');
  await send(owner('repeat-phase'));
  assert.match(view().guidance, /being repeated/);
  await send(advance);
  await send(owner('advance-phase'));
  assert.equal(view().step.name, 'Last');
  await send(advance);
  assert.deepEqual(run.position, []);
  assert.equal(guidance(view()), '');
  assert.equal(run.status, 'ACTIVE');
  await send(owner('back'));
  assert.match(view().guidance, /being repeated/);
});

test('workflow context identifies the active imported step and can be customized and reset independently', async () => {
  const { catalog, workflow, run, send } = fixture({
    step: { guide: { current: () => ({ id: 'Q1', instructions: 'Inspect the caption' }) } },
  });
  run.title = 'Poster';
  run.description = 'Print captions';
  await send();
  const prompts = {};
  const render = () => guidance(activity(catalog, workflow, run, { ...env, prompts }));
  const initial = render();
  const spec = controls(catalog, workflow).get('').prompts.workflowContext;
  assert.match(spec.default, /workflow managed by Foreman[\s\S]*ordered phases[\s\S]*responsible only for the current step/);
  assert.ok(initial.includes(spec.default));
  assert.match(initial, /Current workflow: Demo\nCurrent phase: Plan\nCurrent step: Imported\n\n## Task\nPoster\n\nPrint captions/);
  assert.match(initial, /## Phase guidance\nPhase\n\n## Step guidance\nStep\n\n## Guided item\nQ1: Inspect the caption/);
  prompts.workflowContext = 'Custom workflow explanation';
  assert.equal(render(), initial.replace(spec.default, prompts.workflowContext));
  delete prompts.workflowContext;
  assert.equal(render(), initial);
});

class Part extends Artifact {
  label = 'Part';
  description = 'A numbered part';
  load(state) { this.content = String(state.x); }
  save(state) { state.x = Number(this.content); }
  increment() { this.content = String(Number(this.content) + 1); }
  complete() { return this.content === '3'; }
}

test('phase and imported step artifacts save to their declarations, not the current caller', async () => {
  const { send, run, view, workflow, catalog } = fixture({
    phase: { artifacts: { document: Part } },
    step: { artifacts: { part: Part }, advance({ artifacts }) {
      const doc = artifacts.get('document');
      doc.increment();
      artifacts.save(doc);
      return {success:true};
    } },
    final: { end({ artifacts }) {
      const part = artifacts.get('part');
      part.increment();
      artifacts.save(part);
    } },
  });
  await send();
  await send(advance);
  assert.deepEqual(run.data, {a:{x:2}, b:{x:2}});
  await send(owner('advance-phase'));
  await send(advance);
  assert.deepEqual(run.data, {a:{x:2}, b:{x:3}});
  workflow.phases[0].steps.push(occurrence(catalog, workflow, 'import'));
  assert.deepEqual(view().artifacts.all().map(a => [a.id,a.content,a.complete()]), [['document','2',false],['part','3',true]]);
});

test('internal artifacts remain accessible across packages without becoming phase deliverables or Task View entries', async () => {
  class Internal extends Artifact {
    exposed = false;
    load(state) { this.content = { count: state.x }; }
    save(state) { state.x = this.content.count; }
  }
  const { send, run, view, catalog, workflow } = fixture({
    step: { artifacts: { internal: Internal } },
    phase: { artifacts: { visible: Part }, end({ artifacts }, result) {
      assert.deepEqual(result.artifacts.map(a => a.id), ['visible']);
      assert.equal(result.complete, true);
      const item = artifacts.get('internal');
      item.content.count++;
      artifacts.save(item);
    } },
  });
  run.data.a.x = 3;
  await send();
  assert.equal(view().ctx.artifacts.get('visible').exposed, true);
  await send(advance);
  assert.deepEqual(run.data, {a:{x:3}, b:{x:3}});
  assert.equal(view().ctx.artifacts.find('internal').content.count, 3);
  assert.deepEqual(inspectTask(catalog,workflow,run,env).artifacts.map(a=>a.id), ['visible']);
});

test('phase code precedes navigation and owns the decision on incomplete imported artifacts', async () => {
  const { send, run, view, catalog, workflow } = fixture({
    step: { artifacts: { part: Part } },
    phase: { end(ctx, result) {
      assert.equal(result.complete, false);
      assert.equal(ctx.state.x, 1);
      if (!result.answer) return { title: 'Ready?', choices: { yes: 'Yes' } };
    } }, final: { end: () => 'complete' },
  });
  await send();
  assert.equal(inspectTask(catalog, workflow, run, env).artifacts[0].content, '2');
  assert.equal((await send(advance)).announcement, undefined);
  assert.equal(view().navigation, undefined);
  assert.equal(view().decision().title, 'Ready?');
  assert.match((await send(owner('yes'))).announcement, /Write/);
  await send(owner('advance-phase'));
  await send(advance);
  assert.equal(run.status, 'COMPLETE');
});

test('explicit routing on failure skips phase-end handling; manual advancement is contributor controlled', async () => {
  const { send, view } = fixture({ step: { routes: true, advance(ctx) { ctx.routeTo('target'); return { success: false }; } },
    phase: { end() { assert.fail(); } } });
  await send(); await send(advance);
  assert.equal(view().step.name, 'Last');
  const manual = fixture({ step: { advancement: 'manual' } });
  await manual.send(); await manual.send(advance);
  assert.equal(manual.run.waiting, true);
  assert.match((await manual.send(owner('advance-step'))).announcement, /Write/);
});

test('entry routing enters and observes the destination instead of the original step', async () => {
  const events = [];
  const { send, run, catalog, workflow } = fixture({
    step: {
      routes: true,
      enter(ctx) { events.push('first'); ctx.routeTo('target', true); },
      observe() { assert.fail('redirected step must not be observed'); },
    },
    phase: { end() { assert.fail('entry routes bypass phase-end handling'); } },
  });
  const last = catalog.steps.get('last').value;
  last.enter = ctx => events.push(['last', ctx.repeating]);
  last.observe = async (_, event) => events.push(event);
  const { active } = await send();
  assert.deepEqual(run.position, ['q', workflow.phases[2].steps[0].id]);
  assert.equal(active.step, last);
  assert.deepEqual(events, ['first', ['last', true], 'entry']);
});

test('initialization, scoped prompts and first occurrence across phases', async () => {
  const { send, view, catalog, workflow } = fixture({ type: { initialization: { prompts: { init: prompt('Ready?') },
    run: (ctx, answer) => answer ? undefined : { title: ctx.prompt('init'), choices: { ok: 'OK' } } } } });
  await send();
  assert.equal(view().step, undefined);
  assert.equal(view().decision().title, 'Ready?');
  await send(owner('ok'));
  assert.equal(view().step.name, 'Imported');
  assert.equal(Object.values(controls(catalog, workflow).get('b').prompts)[0].default, 'Step');
  const second = occurrence(catalog, workflow, 'import');
  workflow.phases[2].steps.push(second);
  assert.equal(second.routingId, undefined);
  workflow.phases[0].steps.pop();
  assert.equal(occurrence(catalog, workflow, 'import').routingId, undefined);
  workflow.phases[2].steps.pop();
  assert.equal(occurrence(catalog, workflow, 'import').routingId, 'first');
});
