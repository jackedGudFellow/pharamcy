// The 3D code (three.js and the pharmacy scene, about 700 KB) is only loaded
// the first time something needs it: the 3D pharmacy, a walk, a shelf scan or
// the rotating pack preview in a drug dialog. The till itself starts without it.
let mod = null, loading = null;

export function load3D() {
  return (loading ||= Promise.all([import('./scene3d.js'), import('./packages3d.js')])
    .then(([scene, packs]) => (mod = { ...packs, ...scene }))
    .catch((err) => { loading = null; throw err; }));
}

// The loaded module, or null if 3D hasn't been needed yet.
export const loaded3D = () => mod;
