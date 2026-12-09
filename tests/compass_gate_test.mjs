// Who may chat with Compass in the Schedule Builder (public/app/compass.js allowedCompass). 2026-12-09 (Jose): Compass
// is open to every active login with the Schedule Builder. The per-person apps.compass switch plays no part any more:
// never set, true or false (what the Hub's access list saved for an unticked box) — all the same.
//   node tests/compass_gate_test.mjs
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log(`FAIL ${name}`); } };

const store = {};
globalThis.window = globalThis;
globalThis.sessionStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
globalThis.location = { search: '' };
globalThis.addEventListener = () => {};
globalThis.document = { documentElement: { classList: { add() {} } }, addEventListener() {}, querySelector: () => null, getElementById: () => null };
// the page's libraries (preact, htm) come from the browser; stand-ins let compass.js load here
const { register } = await import('node:module');
const stub = 'export const h=()=>null,render=()=>{},useState=(v)=>[v,()=>{}],useEffect=()=>{},useRef=()=>({}),useMemo=(f)=>f(),'
  + 'useCallback=(f)=>f,useLayoutEffect=()=>{},Fragment=null,createContext=()=>({}),useContext=()=>null;export default ()=>()=>null;';
const hooks = 'export async function resolve(s,c,n){ if(/^(preact|htm)/.test(s)) return {url:"stub:"+s,shortCircuit:true}; return n(s,c); }'
  + 'export async function load(u,c,n){ if(u.startsWith("stub:")) return {format:"module",source:' + JSON.stringify(stub) + ',shortCircuit:true}; return n(u,c); }';
register('data:text/javascript,' + encodeURIComponent(hooks));

// a login as the Hub's sign-in bundle gives it (jajb.js: has = active && apps[a]; isOwner = active && owner)
let ME = null;
window.JAJB = { agentCall: () => Promise.resolve({}), me: () => ME, has: (a) => !!(ME && ME.active && ME.apps && ME.apps[a]),
  isOwner: () => !!(ME && ME.active && ME.owner) };
const { allowedCompass } = await import('../public/app/compass.js');
const as = (me) => { ME = me; return allowedCompass(); };

ok('Schedule Builder, Compass never set: in', as({ active: true, apps: { schedule: true } }) === true);
ok('Schedule Builder, Compass ticked: in', as({ active: true, apps: { schedule: true, compass: true } }) === true);
ok('Schedule Builder, Compass saved as false: in (the switch is gone)', as({ active: true, apps: { schedule: true, compass: false } }) === true);
ok('no Schedule Builder: out', as({ active: true, apps: { assigner: true } }) === false);
ok('no Schedule Builder, Compass ticked: out', as({ active: true, apps: { compass: true } }) === false);
ok('the owner with the Schedule Builder: in', as({ active: true, owner: true, apps: { schedule: true, compass: false } }) === true);
ok('a login that is not active: out', as({ active: false, apps: { schedule: true } }) === false);
ok('nobody signed in: out', as(null) === false);
ok('no apps list at all: out', as({ active: true }) === false);
const J = window.JAJB; delete window.JAJB;
ok('no sign-in bundle on the page: out', allowedCompass() === false);
window.JAJB = J;
store['jajb.agentTab'] = 'hq';   // the flag is read once when the module loads: a normal tab stays a normal tab
ok('still in after the flag appears later (read once)', as({ active: true, apps: { schedule: true } }) === true);

console.log(`compass gate: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
