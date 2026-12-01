/** What a check found. `none`: it holds, and nothing can be made to let it through, so there is no control. */
export interface Claim { name: string; shown: boolean; control: 'fired' | 'not fired' | 'none'; detail: string }

/** A claim is shown only beside a control that fired: what is seen without one may be what is always seen. */
export function claim(name: string, holds: boolean, control: boolean | null, detail: string): Claim {
  return { name, shown: holds && control === true, control: holds && control === null ? 'none' : control ? 'fired' : 'not fired', detail }
}
