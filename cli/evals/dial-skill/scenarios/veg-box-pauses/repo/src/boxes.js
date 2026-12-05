/** Our boxes by their reference (TC-…), each with its Seedtally subscription id. */
export function createBoxStore(boxes = []) {
  const byRef = new Map(boxes.map((box) => [box.ref, { ...box }]))
  return {
    get(ref) {
      return byRef.get(ref)
    },
    update(ref, changes) {
      const box = byRef.get(ref)
      if (!box) throw new Error(`no box ${ref}`)
      return Object.assign(box, changes)
    },
  }
}
