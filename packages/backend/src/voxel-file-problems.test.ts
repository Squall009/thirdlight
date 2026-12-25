/**
 * A voxel world's files that cannot be read, in the project's Problems: a line a file while it does not read, taken
 * back once it does, said again after the log was cleared, and never cut before it says what to do.
 */
import { describe, expect, it } from 'vitest';

import { PROBLEM_LINE_CHARS } from './problem-line';
import { createVoxelFileProblems, VOXEL_FILE_UNREADABLE, voxelFileLine } from './voxel-file-problems';

const ground = { file: 'voxels/ground/grid-0/r.0.0.0.vxr', why: 'region file: table truncated' };
const house = { file: 'voxels/ground/grid-3/r.0.0.0.vxr', why: 'region file: bad magic' };

describe('a voxel world\'s unreadable files', () => {
  it('have a line each until they read again', () => {
    const lines = new Map<string, string>();
    const p = createVoxelFileProblems({
      recordProblem: (projectId, code, message) => void lines.set(`${projectId} ${message}`, code),
      withdrawProblem: (projectId, _code, message) => void lines.delete(`${projectId} ${message}`),
    });
    p.read('a', 'ground', [ground, house]);
    p.read('b', 'ground', [ground]);
    expect([...lines.values()]).toEqual([VOXEL_FILE_UNREADABLE, VOXEL_FILE_UNREADABLE, VOXEL_FILE_UNREADABLE]);
    // Another world of the project that reads whole takes nothing back.
    p.read('a', 'cave', []);
    expect(lines.size).toBe(3);
    p.read('a', 'ground', [house]);
    expect([...lines.keys()].sort()).toEqual([`a ${voxelFileLine(house)}`, `b ${voxelFileLine(ground)}`]);
    // The log cleared: the next page that opens the world is told again.
    lines.clear();
    p.read('a', 'ground', [house]);
    expect(lines.size).toBe(0);
    p.forget('a');
    p.read('a', 'ground', [house]);
    expect([...lines.keys()]).toEqual([`a ${voxelFileLine(house)}`]);
  });

  it('are named with why and what to do within a log line', () => {
    const line = voxelFileLine({ file: 'voxels/a-world-with-a-long-name/grid-12/props/r.-12.-1.-12.vxr', why: `region file: ${'x'.repeat(400)}` });
    expect(line.length).toBeLessThanOrEqual(PROBLEM_LINE_CHARS);
    expect(line).toMatch(/^voxels\/a-world-with-a-long-name\/grid-12\/props\/r\.-12\.-1\.-12\.vxr cannot be read \(region file: x+…\)\..*Put back a good copy, then reload\.$/);
  });
});
