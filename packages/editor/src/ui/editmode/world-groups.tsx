/**
 * The Layers panel's material groups: which painted materials of the world
 * are broken up, each with what, how much of its surface and in patches of
 * what size. A group is started by picking the material it breaks up; it is
 * sent with its first member, and goes with its last.
 *
 * Every change is one `setMaterialGroups` (the command MCP sends, one undo);
 * the ground follows as the world compiles, nearest the camera first.
 *
 * Browser-only (React).
 */
import { useEffect, useRef, useState, type JSX } from 'react';
import type { MaterialDef } from '@thirdlight/project-model';
import { MATERIAL_GROUP_LIMITS, type MaterialGroup } from '@thirdlight/voxel';

import { biomeGroundOptions } from '../../session/biome-edits';
import { groupArgs, groupRest, groupsOf, newMember, type StackLayer } from '../../session/voxel-layers';
import { NumberField } from '../material/NumberField';

type Option = { readonly id: number; readonly label: string };

/** A material to add, picked from a list that then goes back to its heading. */
function AddMaterial({ aria, heading, options, onPick }: { aria: string; heading: string; options: readonly Option[]; onPick(id: number): void }): JSX.Element {
  return (
    <select className="tl-input" aria-label={aria} value="" disabled={options.length === 0} onChange={(e) => e.target.value !== '' && onPick(Number(e.target.value))}>
      <option value="">{heading}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function MaterialGroupsEditor({ world, stack, materials, send }: { world: string; stack: readonly StackLayer[] | null; materials: readonly MaterialDef[]; send(args: Record<string, unknown>): Promise<boolean> }): JSX.Element {
  // The list goes whole, so a change made before the last one is read back builds on that one: it is shown until then.
  const [sent, setSent] = useState<readonly MaterialGroup[] | null>(null);
  const latest = useRef<readonly MaterialGroup[] | null>(null);
  const answered = useRef(true);
  const put = (v: readonly MaterialGroup[] | null): void => {
    latest.current = v;
    setSent(v);
  };
  useEffect(() => {
    if (answered.current) put(null);
  }, [stack]);
  const groups = sent ?? groupsOf(stack);
  const [started, setStarted] = useState<number | null>(null);
  const options = biomeGroundOptions(materials);
  const label = (id: number): string => options.find((o) => o.id === id)?.label ?? `${id} (missing)`;
  const shown: readonly MaterialGroup[] = started === null || groups.some((g) => g.material === started) ? groups : [...groups, { material: started, members: [] }];
  const change = (g: MaterialGroup, members: MaterialGroup['members']): void => {
    const args = groupArgs(world, latest.current ?? groupsOf(stack), g.material, members);
    const mine = args['groups'] as readonly MaterialGroup[];
    put(mine);
    answered.current = false;
    void send(args).then((ok) => {
      if (latest.current !== mine) return;
      answered.current = true;
      if (!ok) put(null);
    });
  };
  return (
    <div role="group" aria-label="material groups">
      <p className="tl-hint">Break up a painted material with others in natural patches, over the whole world. Go on painting the first one: the patches follow.</p>
      {shown.map((g) => {
        const rest = groupRest(g);
        const others = options.filter((o) => newMember(g, o.id) !== null);
        return (
          <fieldset key={g.material} className="tl-world-groups" aria-label={`group of ${label(g.material)}`}>
            <legend>
              {label(g.material)} keeps {rest}%
            </legend>
            {g.members.length > 0 && (
              <div className="tl-world-groups__row tl-hint" aria-hidden="true">
                <span />
                <span>%</span>
                <span>patch, m</span>
                <span />
              </div>
            )}
            {g.members.map((m, i) => {
              const patched = (patch: Partial<typeof m>): MaterialGroup['members'] => g.members.map((x, k) => (k === i ? { ...x, ...patch } : x));
              return (
                <div key={m.material} className="tl-world-groups__row">
                  <span className="tl-world-groups__name" title={label(m.material)}>{label(m.material)}</span>
                  <NumberField placeholder="%" aria={`percent of ${label(m.material)}`} value={m.percent} min={0.1} max={Math.round((rest + m.percent) * 100) / 100} step={1} onCommit={(percent) => percent !== undefined && change(g, patched({ percent }))} />
                  <NumberField placeholder="m" aria={`patch size of ${label(m.material)}`} value={m.patchM} min={MATERIAL_GROUP_LIMITS.patchMin} max={MATERIAL_GROUP_LIMITS.patchMax} step={1} onCommit={(patchM) => patchM !== undefined && change(g, patched({ patchM }))} />
                  <button type="button" className="tl-btn tl-btn--small" aria-label={`take ${label(m.material)} out of the group`} onClick={() => change(g, g.members.filter((x) => x !== m))}>
                    ✕
                  </button>
                </div>
              );
            })}
            <AddMaterial aria={`add a material to the group of ${label(g.material)}`} heading={rest > 0 ? '+ Mix in…' : 'The percentages add up to 100'} options={rest > 0 ? others : []} onPick={(id) => change(g, [...g.members, newMember(g, id)!])} />
          </fieldset>
        );
      })}
      <AddMaterial aria="material to break up" heading="+ Break up a material…" options={options.filter((o) => !shown.some((g) => g.material === o.id))} onPick={setStarted} />
    </div>
  );
}
