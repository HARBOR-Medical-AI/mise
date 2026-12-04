/**
 * @file The fake cloud keeps the driver contract, and counts what it is asked.
 */
import { describe, it, expect } from '@jest/globals';
import { FakeDriver, fakeCloud_sample, availabilityKey_make } from '../src/cloud/fake/driver.js';
import { FakeBuildWorld, FakeCloudBuilder } from '../src/cloud/fake/builder.js';
import { FakeChrisVm } from '../src/cloud/fake/chris.js';
import { CUBE_PYTHON_LINE } from '../src/chris/users.js';
import { PLUGIN_SYNC_LINE } from '../src/chris/plugins.js';
import { SPEC_DEFAULT } from '../src/cluster/spec.js';
import { driverContract_describe } from './support/driverContract.js';

driverContract_describe('the fake cloud', () => new FakeDriver(fakeCloud_sample()));

describe('the fake cloud', () => {
  it('nests containers and answers availability by key', async () => {
    const driver = new FakeDriver(fakeCloud_sample('acme'));
    const root = await driver.root_get();
    expect(root.name).toBe('acme');
    const sandbox = (await driver.containers_list(root.id)).find((c) => c.name === 'sandbox');
    expect(sandbox).toBeDefined();
    expect((await driver.containers_list(sandbox!.id)).map((c) => c.name)).toEqual(['scratch-a']);
    expect(await driver.limitAvailability_get('us-ashburn-1', 'vcn', 'vcn-count')).toEqual({ used: 1, available: 49 });
    expect(await driver.limitAvailability_get('us-ashburn-1', 'vcn', 'nothing')).toBeNull();
    expect(availabilityKey_make('r', 's', 'n')).toBe('r/s/n');
    expect(availabilityKey_make('r', 's', 'n', 'z')).toBe('r/s/n/z');
    expect(driver.calls['containers_list']).toBe(2);
  });

  it('answers what the fake builder applied once it sees the world: a machine as an instance, a data stack by its tag', async () => {
    const world: FakeBuildWorld = new FakeBuildWorld(0);
    const driver: FakeDriver = new FakeDriver(fakeCloud_sample()).built_see(world);
    const before: number = (await driver.instances_find('us-ashburn-1')).length;
    world.moduleStacks.set('stack-m', { module: 'vmMachine', owner: 'smk', tag: 'mise-vm', placeId: 'ocid1.compartment.oc1..fake-scratch', planned: {}, applied: { vcpu: '2', memory: '8' } });
    world.moduleStacks.set('stack-d', { module: 'vmData', owner: 'smk', tag: 'mise-vm', placeId: 'ocid1.compartment.oc1..fake-scratch', planned: {}, applied: {} });
    world.moduleStacks.set('stack-p', { module: 'vmMachine', owner: 'planned', tag: 'mise-vm', placeId: 'ocid1.compartment.oc1..fake-scratch', planned: {}, applied: null });
    const instances = await driver.instances_find('us-ashburn-1');
    expect(instances.length).toBe(before + 1);
    expect(instances.find((one) => one.name === 'smk')).toMatchObject({ id: 'ocid1.instance.oc1..fake-smk', state: 'running', vcpus: 2, memoryGib: 8, tags: { 'mise-service': 'smk' } });
    expect((await driver.clusters_find('mise-vm', 'us-ashburn-1')).map((one) => one.name)).toEqual(['smk']);
    // A network's stack stands from the plan that made it, before any apply, as OCI lists it.
    world.moduleStacks.set('stack-n', { module: 'net', owner: 'scratch2', tag: 'mise-net', placeId: 'ocid1.compartment.oc1..fake-scratch2', planned: {}, applied: null });
    expect((await driver.clusters_find('mise-net', 'us-ashburn-1')).find((one) => one.name === 'scratch2')?.stack).toEqual({ id: 'stack-n', state: 'active', compartmentId: 'ocid1.compartment.oc1..fake-scratch2' });
  });

  it('refuses a fixture with no root', async () => {
    const cloud = fakeCloud_sample();
    const driver = new FakeDriver({ ...cloud, containers: cloud.containers.filter((c) => c.parentId !== null) });
    await expect(driver.root_get()).rejects.toThrow('no root container');
  });

  it('answers an unknown region with nothing', async () => {
    const driver = new FakeDriver(fakeCloud_sample());
    expect(await driver.zones_list('eu-nowhere-1')).toEqual([]);
    expect(await driver.limitServices_list('eu-nowhere-1')).toEqual([]);
    expect(await driver.limits_list('eu-nowhere-1', 'compute')).toEqual([]);
    expect(await driver.shapes_list('eu-nowhere-1')).toEqual([]);
  });

  it('lists volumes and counts resources for built clusters with workers and VM stacks, and plans module changes', async () => {
    const world: FakeBuildWorld = new FakeBuildWorld(0);
    const driver: FakeDriver = new FakeDriver(fakeCloud_sample()).built_see(world);
    const builder: FakeCloudBuilder = new FakeCloudBuilder(world);
    const cid: string = 'ocid1.compartment.oc1..fake-c';
    world.held.set(cid, { instances: 4, volumes: 0 });
    world.heldSpec.set(cid, { ...SPEC_DEFAULT, workers: { ...SPEC_DEFAULT.workers, count: 1 } });
    world.moduleStacks.set('s-d0', { module: 'vmData', owner: 'v0', tag: 'mise-vm', placeId: 'ocid1.compartment.oc1..fake-donly', planned: {}, applied: { data: '100' } });
    world.moduleStacks.set('s-m0', { module: 'vmMachine', owner: 'v0', tag: 'mise-vm', placeId: 'ocid1.compartment.oc1..fake-monly', planned: {}, applied: { disk: '50' } });
    world.moduleStacks.set('s-m1', { module: 'vmMachine', owner: 'v1', tag: 'mise-vm', placeId: cid, planned: {}, applied: { disk: '50' } });
    world.moduleStacks.set('s-m2', { module: 'vmMachine', owner: 'v2', tag: 'mise-vm', placeId: cid, planned: {}, applied: { disk: '60' } });
    world.moduleStacks.set('s-d1', { module: 'vmData', owner: 'v1', tag: 'mise-vm', placeId: cid, planned: {}, applied: { data: '100' } });
    world.moduleStacks.set('s-d2', { module: 'vmData', owner: 'v2', tag: 'mise-vm', placeId: 'other', planned: {}, applied: { data: '100' } });
    const vols = await driver.volumes_list(cid, 'us-ashburn-1');
    expect(vols.some((v) => v.vpusPerGib === 10)).toBe(true);
    expect(await driver.resources_search('ocid1.compartment.oc1..fake-donly', 'us-ashburn-1')).toEqual({ volumes: 1 });
    expect(await driver.resources_search('ocid1.compartment.oc1..fake-monly', 'us-ashburn-1')).toEqual({ instances: 1, volumes: 1 });
    const counts = await driver.resources_search(cid, 'us-ashburn-1');
    expect(counts).toMatchObject({ instances: 6, volumes: 3 });
    const call = { log: (): void => undefined, signal: new AbortController().signal };
    const mPlan1 = await builder.modulePlan_run({ module: 'vmMachine', placeId: cid, region: 'us-ashburn-1', owner: { name: 'v3', tag: 'mise-vm' }, inputs: { image: 'img-1' } }, call);
    await builder.moduleApply_run({ region: 'us-ashburn-1', stackRef: mPlan1.stackRef!, plan: mPlan1, label: 'm' }, call);
    const mPlan2 = await builder.modulePlan_run({ module: 'vmMachine', placeId: cid, region: 'us-ashburn-1', stackRef: mPlan1.stackRef, owner: { name: 'v3', tag: 'mise-vm' }, inputs: { vcpu: '4', image: 'img-2' } }, call);
    expect(mPlan2.rows.map((r) => `${r.action}:${r.kind}`)).toEqual(['change:instances', 'destroy:instances', 'create:instances']);
    const dPlan1 = await builder.modulePlan_run({ module: 'vmData', placeId: cid, region: 'us-ashburn-1', owner: { name: 'v3', tag: 'mise-vm' }, inputs: { dataBackup: 'none' } }, call);
    await builder.moduleApply_run({ region: 'us-ashburn-1', stackRef: dPlan1.stackRef!, plan: dPlan1, label: 'd' }, call);
    const dPlan2 = await builder.modulePlan_run({ module: 'vmData', placeId: cid, region: 'us-ashburn-1', stackRef: dPlan1.stackRef, owner: { name: 'v3', tag: 'mise-vm' }, inputs: { dataBackup: 'daily' } }, call);
    expect(dPlan2.rows).toEqual([{ action: 'create', kind: 'backuppolicies', type: 'oci_core_volume_backup_policy_assignment', name: 'oci_core_volume_backup_policy_assignment.v3' }]);
    await builder.moduleApply_run({ region: 'us-ashburn-1', stackRef: dPlan1.stackRef!, plan: dPlan2, label: 'd' }, call);
    const dPlan3 = await builder.modulePlan_run({ module: 'vmData', placeId: cid, region: 'us-ashburn-1', stackRef: dPlan1.stackRef, owner: { name: 'v3', tag: 'mise-vm' }, inputs: { dataBackup: 'none' } }, call);
    expect(dPlan3.rows).toEqual([{ action: 'destroy', kind: 'backuppolicies', type: 'oci_core_volume_backup_policy_assignment', name: 'oci_core_volume_backup_policy_assignment.v3' }]);
  });

  it('answers FakeChrisVm lines across timed runs, missing inputs, and account branches', async () => {
    const vm: FakeChrisVm = new FakeChrisVm(1);
    expect((await vm.run('true')).code).toBe(0);
    expect((await vm.run(PLUGIN_SYNC_LINE)).code).toBe(2);
    expect((await vm.run('cd /srv/data/chris && docker compose up -d')).code).toBe(0);
    expect(vm.launcherUp).toBe(false);
    vm.passwords.set('chris', 'secret');
    expect((await vm.run('curl -s -K - http://127.0.0.1:8000/api/v1/')).stdout).toBe('{}\n401');
    expect((await vm.run('cat > /tmp/empty.new')).code).toBe(0);
    expect(vm.files.get('/tmp/empty')).toBe('');
    const py = (payload: Record<string, unknown>, extra: string = ''): string => `${extra}b64decode('${Buffer.from(JSON.stringify(payload)).toString('base64')}')`;
    expect((await vm.run(CUBE_PYTHON_LINE, py({ username: 'chris' }, 'set_password\n'))).stdout).toBe('stratus-user changed\n');
    expect(vm.passwords.get('chris')).toBe('');
    // Account update branches (password === undefined):
    expect((await vm.run(CUBE_PYTHON_LINE, py({ username: 'ghost' }))).stdout).toBe('stratus-user absent\n');
    vm.users.set('alice', 'alice@example.org');
    expect((await vm.run(CUBE_PYTHON_LINE, py({ username: 'alice', email: 'dev@babymri.org' }))).stdout).toBe('stratus-user email-taken "chris"\n');
    expect((await vm.run(CUBE_PYTHON_LINE, py({ username: 'alice', groups: ['nope'] }))).stdout).toBe('stratus-user no-group ["nope"]\n');
    expect((await vm.run(CUBE_PYTHON_LINE, py({ username: 'alice' }))).stdout).toBe('stratus-user changed\n');
    // Account creation branches (password !== undefined):
    expect((await vm.run(CUBE_PYTHON_LINE, py({ username: 'bob', password: 'pw', groups: ['nope'] }))).stdout).toBe('stratus-user no-group ["nope"]\n');
    expect((await vm.run(CUBE_PYTHON_LINE, py({ username: 'bob', password: 'pw' }))).stdout).toBe('stratus-user added\n');
    expect(vm.users.get('bob')).toBe('');
  });
});
