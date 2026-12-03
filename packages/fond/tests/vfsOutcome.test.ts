import { errorStack } from '../src/errorStack';
import { Ok, Err } from '../src/result';
import {
  vfs_ok, vfs_fail, vfs_failFromStack, vfsOutcome_convertFromResult, vfsOutcome_convertFromBoolean, vfsOutcome_convertToResult, vfsRefusal_text,
} from '../src/vfs/outcome';

beforeEach(() => errorStack.stack_clear());

describe('what an operator reads when an operation failed', () => {
  it('is the mount\'s own reason when it gave one', () => {
    expect(vfsRefusal_text('rm', { errno: 'EIO', reason: 'the mount says no' }, '/a')).toBe('the mount says no');
  });

  it.each([
    ['read', 'EROFS', undefined, 'File read not supported for path: /a'],
    ['read', 'ENOENT', undefined, '/a: No such file or directory'],
    ['readBinary', 'EROFS', undefined, 'Binary file read not supported for path: /a'],
    ['readBinary', 'EISDIR', undefined, '/a: Is a directory'],
    ['write', 'EROFS', undefined, 'File write not supported for path: /a'],
    ['write', 'EACCES', undefined, '/a: Permission denied'],
    ['mkdir', 'EEXIST', undefined, "mkdir: cannot create directory '/a': File exists"],
    ['rmdir', 'ENOTEMPTY', undefined, "rmdir: failed to remove '/a': Directory not empty"],
    ['rename', 'EXDEV', '/b', "mv: cannot move '/a' to '/b': Invalid cross-device link"],
    ['rename', 'EXDEV', undefined, "mv: cannot move '/a' to '': Invalid cross-device link"],
    ['rename', 'EROFS', '/b', "mv: cannot move '/a': Read-only file system"],
    ['rm', 'EPERM', undefined, "rm: cannot remove '/a': Operation not permitted"],
    ['cp', 'EIO', '/b', "cp: cannot copy '/a' to '/b': Input/output error"],
    ['cp', 'EIO', undefined, "cp: cannot copy '/a' to '': Input/output error"],
  ] as const)('%s failing %s (to %s) reads %j', (operation, errno, dest, text) => {
    expect(vfsRefusal_text(operation, { errno }, '/a', dest)).toBe(text);
  });
});

describe('a failure whose words were pushed deeper down', () => {
  it('carries the newest message as its reason, stamp removed, and takes it off the stack', () => {
    errorStack.stack_push('error', 'File exists: a file already holds /a');
    expect(vfs_failFromStack('EEXIST')).toEqual({ ok: false, errno: 'EEXIST', reason: 'File exists: a file already holds /a' });
    expect(errorStack.stack_pop()).toBeUndefined();
  });

  it('is the bare errno when nothing was said', () => {
    expect(vfs_failFromStack('EIO')).toEqual({ ok: false, errno: 'EIO' });
  });
});

describe('an outcome from what older calls answer', () => {
  it('reads a Result: its value, or its failure with the stack\'s words', () => {
    expect(vfsOutcome_convertFromResult(Ok('text'), 'EIO')).toEqual(vfs_ok('text'));
    errorStack.stack_push('error', 'File not found: x');
    expect(vfsOutcome_convertFromResult(Err(), 'ENOENT')).toEqual(vfs_fail('ENOENT', 'File not found: x'));
  });

  it('reads a boolean the same way', () => {
    expect(vfsOutcome_convertFromBoolean(true, 'EIO')).toEqual(vfs_ok(true));
    expect(vfsOutcome_convertFromBoolean(false, 'EIO')).toEqual(vfs_fail('EIO'));
  });
});

describe('an outcome given back as a Result', () => {
  it('passes the value through, untouched stack', () => {
    expect(vfsOutcome_convertToResult(vfs_ok(7), 'read', '/x')).toEqual(Ok(7));
    expect(errorStack.stack_pop()).toBeUndefined();
  });

  it('says the failure in the operator\'s words on the stack', () => {
    expect(vfsOutcome_convertToResult(vfs_fail('ENOTEMPTY'), 'rmdir', '/d').ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain("rmdir: failed to remove '/d': Directory not empty");
    expect(vfsOutcome_convertToResult(vfs_fail('EXDEV'), 'cp', '/a').ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain("cp: cannot copy '/a' to '': Invalid cross-device link");
    expect(vfsOutcome_convertToResult(vfs_fail('EXDEV'), 'rename', '/a').ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain("mv: cannot move '/a' to '': Invalid cross-device link");
    expect(vfsOutcome_convertToResult(vfs_fail('EISDIR'), 'readBinary', '/d').ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('/d: Is a directory');
    expect(vfsOutcome_convertToResult(vfs_fail('ENOENT'), 'write', '/n/x').ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('/n/x: No such file or directory');
  });
});
