// Standalone test of Moleculer.optimizeGeometry using aspirin 2D coords (z=0).
// Replicates the exact algorithm to verify it produces a sane 3D conformation.

const vsub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]]
const vadd = (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]]
const vscale = (a, s) => [a[0]*s, a[1]*s, a[2]*s]
const vcross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]
const vlen = (a) => Math.hypot(a[0], a[1], a[2])
const vunit = (a) => { const l = vlen(a) || 1; return [a[0]/l, a[1]/l, a[2]/l] }
const vsmul = vscale
const vnorm = vunit

const COVALENT_R = {
  H:0.31, He:0.28, Li:1.28, Be:0.96, B:0.84, C:0.76, N:0.71, O:0.66,
  F:0.57, Ne:0.58, Na:1.66, Mg:1.41, Al:1.21, Si:1.11, P:1.07, S:1.05,
  Cl:1.02, Ar:1.06, K:2.03, Ca:1.76, Sc:1.70, Ti:1.60, V:1.53, Cr:1.39,
  Mn:1.61, Fe:1.52, Co:1.50, Ni:1.24, Cu:1.32, Zn:1.22, Ga:1.22, Ge:1.20,
  As:1.19, Se:1.20, Br:1.20, Kr:1.16, Rb:2.20, Sr:1.95, Y:1.90, Zr:1.75,
  Nb:1.64, Mo:1.54, I:1.39, Xe:1.40, W:1.85, Pt:1.75, Au:1.66, Hg:1.55,
  Pb:1.46, Bi:1.48,
}
const DEFAULT_R = 0.75
const bondLength = (a, b) => {
  const ra = COVALENT_R[(a||'').toUpperCase()] ?? DEFAULT_R
  const rb = COVALENT_R[(b||'').toUpperCase()] ?? DEFAULT_R
  return ra + rb
}
const IDEAL_ANGLES = {
  1:0, 2:Math.PI, 3:(2*Math.PI)/3,
  4:109.47*Math.PI/180,
  5:120*Math.PI/180, 6:90*Math.PI/180,
}

function optimizeGeometry(model) {
  const atoms = model.atoms
  if (!atoms || atoms.length < 3) return
  let meanZ = 0
  for (const a of atoms) meanZ += (a.z || 0)
  meanZ /= atoms.length
  let varZ = 0
  for (const a of atoms) varZ += ((a.z || 0) - meanZ) ** 2
  varZ /= atoms.length
  console.log('initial varZ =', varZ.toFixed(4))
  if (varZ > 2.0) { console.log('SKIPPED (already 3D)'); return }
  // distance geometry
  const n = atoms.length
  const pos = atoms.map((a) => [a.x, a.y, (a.z||0)])
  const placed = new Array(n).fill(false)
  const elem = atoms.map((a) => ((a.elem||'C')).toUpperCase())
  const adj = Array.from({length:n}, () => [])
  for (let i=0;i<n;i++){ const b=atoms[i].bonds||[]; for(const j of b){ if(j!==i&&j>=0&&j<n&&!adj[i].includes(j)) adj[i].push(j) } }
  placed[0]=true; pos[0]=[0,0,0]
  if (n>1 && adj[0].length>0){ const j=adj[0][0]; const d=bondLength(elem[0],elem[j]); placed[j]=true; pos[j]=[d,0,0] }
  const queue = Array.from({length:n},(_,i)=>i).filter(i=>placed[i])
  while(queue.length>0){
    const ci=queue.shift()
    for(const ni of adj[ci]){
      if(placed[ni]) continue
      const placedNeigh=[]
      for(const nn of adj[ni]){ if(placed[nn]) placedNeigh.push(nn) }
      if(placedNeigh.length===0) continue
      const anchor=placedNeigh[0]
      const d=bondLength(elem[ni],elem[anchor])
      const dirToAnchor=vunit(vsub(pos[anchor],pos[ni]))
      let newPos
      if(placedNeigh.length>=2){
        const anc2=placedNeigh[1]
        const d1=vunit(vsub(pos[anchor],pos[ni]))
        const d2=vunit(vsub(pos[anc2],pos[ni]))
        const bisect=vnorm(vadd(d1,d2))
        const perp=vcross(d1,d2)
        if(vlen(perp)<0.01){ perp[0]=-d1[1]; perp[1]=d1[0]; perp[2]=0.1 }
        const pNorm=vunit(perp)
        const coord=adj[ni].length
        const angle=IDEAL_ANGLES[Math.min(coord,6)]||Math.PI*0.9
        const offZ=d*Math.sin(angle/2)*0.8
        newPos=vadd(pos[ni],vsmul(bisect,d*Math.cos(angle/2)))
        newPos=vadd(newPos,vsmul(pNorm,offZ))
      } else {
        newPos=vadd(pos[ni],vsmul(dirToAnchor,-d))
        newPos[2]+=d*0.5*(Math.sin(ni*1.7)*0.5+0.5)
      }
      pos[ni]=newPos; placed[ni]=true; queue.push(ni)
    }
  }
  for(let i=0;i<n;i++){ if(!placed[i]&&adj[i].length>0){ pos[i]=vadd(pos[adj[i][0]],[(Math.random()-0.5),(Math.random()-0.5),0.3+Math.random()*0.3]); placed[i]=true } }
  // center
  let ocx=0,ocy=0,ocz=0
  for(const a of atoms){ ocx+=a.x; ocy+=a.y; ocz+=(a.z||0) }
  ocx/=n; ocy/=n; ocz/=n
  let ncx=0,ncy=0,ncz=0
  for(let i=0;i<n;i++){ ncx+=pos[i][0]; ncy+=pos[i][1]; ncz+=pos[i][2] }
  ncx/=n; ncy/=n; ncz/=n
  for(let i=0;i<n;i++){ atoms[i].x=pos[i][0]-ncx+ocx; atoms[i].y=pos[i][1]-ncy+ocy; atoms[i].z=pos[i][2]-ncz+ocz }
  for(const a of atoms){ if(!isFinite(a.x))a.x=0; if(!isFinite(a.y))a.y=0; if(!isFinite(a.z))a.z=0 }
  // CG
  const MAX_ITER=200, TOL=1e-5, k_bond=300, k_angle=50, k_vdw=0.5, VDW_SIG=2.5
  const bondPairs=[], angTriples=[], bondSet=new Set()
  for(let i=0;i<n;i++){ for(const j of adj[i]){ if(j<=i) continue; const key=`${Math.min(i,j)}-${Math.max(i,j)}`; if(bondSet.has(key))continue; bondSet.add(key); bondPairs.push([i,j,bondLength(elem[i],elem[j])]) } }
  for(let i=0;i<n;i++){ const nb=adj[i]; if(nb.length<2)continue; const idealAng=IDEAL_ANGLES[Math.min(nb.length,6)]||(Math.PI*2/3); for(let pi=0;pi<nb.length;pi++)for(let qi=pi+1;qi<nb.length;qi++)angTriples.push([nb[pi],i,nb[qi],idealAng]) }
  const computeEGrad=()=>{
    let e=0; const grad=Array.from({length:n},()=>[0,0,0])
    for(const [i,j,r0] of bondPairs){ const dx=atoms[j].x-atoms[i].x,dy=atoms[j].y-atoms[i].y,dz=atoms[j].z-atoms[i].z; const r=Math.sqrt(dx*dx+dy*dy+dz*dz)+1e-10; const dr=r-r0; e+=k_bond*dr*dr; const f=2*k_bond*dr/r; grad[i][0]-=f*dx;grad[i][1]-=f*dy;grad[i][2]-=f*dz; grad[j][0]+=f*dx;grad[j][1]+=f*dy;grad[j][2]+=f*dz }
    for(const [j,i,k,t0] of angTriples){ const v1=[atoms[i].x-atoms[j].x,atoms[i].y-atoms[j].y,atoms[i].z-atoms[j].z]; const v2=[atoms[k].x-atoms[i].x,atoms[k].y-atoms[i].y,atoms[k].z-atoms[i].z]; const l1=Math.sqrt(v1[0]**2+v1[1]**2+v1[2]**2)+1e-10; const l2=Math.sqrt(v2[0]**2+v2[1]**2+v2[2]**2)+1e-10; let cosT=(v1[0]*v2[0]+v1[1]*v2[1]+v1[2]*v2[2])/(l1*l2); cosT=Math.max(-0.9999,Math.min(0.9999,cosT)); const t=Math.acos(cosT); const dt=t-t0; e+=k_angle*dt*dt; const sinT=Math.max(1e-10,Math.sin(t)); const f=2*k_angle*dt/sinT; const u1=[v1[0]/l1,v1[1]/l1,v1[2]/l1]; const u2=[v2[0]/l2,v2[1]/l2,v2[2]/l2]; const g_j=f/l1,g_k=f/l2; grad[j][0]+=g_j*u2[0];grad[j][1]+=g_j*u2[1];grad[j][2]+=g_j*u2[2]; grad[k][0]+=g_k*u1[0];grad[k][1]+=g_k*u1[1];grad[k][2]+=g_k*u1[2]; grad[i][0]-=g_j*u2[0]+g_k*u1[0];grad[i][1]-=g_j*u2[1]+g_k*u1[1];grad[i][2]-=g_j*u2[2]+g_k*u1[2] }
    for(let i=0;i<n;i++)for(let j=i+2;j<n;j++){ if(bondSet.has(`${i}-${j}`))continue; let shared=false; for(const bi of adj[i]) if(adj[j].includes(bi)){shared=true;break} if(shared)continue; const dx=atoms[j].x-atoms[i].x,dy=atoms[j].y-atoms[i].y,dz=atoms[j].z-atoms[i].z; const r=Math.sqrt(dx*dx+dy*dy+dz*dz)+1e-10; if(r>VDW_SIG*1.5)continue; const sr=VDW_SIG/r; const sr6=sr**6; e+=k_vdw*sr6*sr6; const f=12*k_vdw*sr6*sr6/r; grad[i][0]-=f*dx/r;grad[i][1]-=f*dy/r;grad[i][2]-=f*dz/r; grad[j][0]+=f*dx/r;grad[j][1]+=f*dy/r;grad[j][2]+=f*dz/r }
    return {e,grad}
  }
  let {e,grad}=computeEGrad()
  let dir=grad.map(g=>[-g[0],-g[1],-g[2]])
  let step=0.05, iter=0
  for(iter=0;iter<MAX_ITER;iter++){
    const gg=grad.reduce((s,g)=>s+g[0]*g[0]+g[1]*g[1]+g[2]*g[2],0)
    if(gg<TOL) break
    let alpha=step
    for(let ls=0;ls<15;ls++){
      for(let i=0;i<n;i++){ atoms[i].x+=alpha*dir[i][0]; atoms[i].y+=alpha*dir[i][1]; atoms[i].z+=alpha*dir[i][2] }
      const {e:ne}=computeEGrad()
      if(ne<e+1e-8*alpha*gg){ e=ne; break }
      for(let i=0;i<n;i++){ atoms[i].x-=alpha*dir[i][0]; atoms[i].y-=alpha*dir[i][1]; atoms[i].z-=alpha*dir[i][2] }
      alpha*=0.4; if(ls===14)alpha=0
    }
    const {grad:ngrad}=computeEGrad()
    const ngg=ngrad.reduce((s,g)=>s+g[0]*g[0]+g[1]*g[1]+g[2]*g[2],0)
    const beta_FR=ngg/(gg+1e-30); grad=ngrad
    for(let i=0;i<n;i++){ dir[i][0]=-grad[i][0]+beta_FR*dir[i][0]; dir[i][1]=-grad[i][1]+beta_FR*dir[i][1]; dir[i][2]=-grad[i][2]+beta_FR*dir[i][2] }
    step=alpha
  }
  for(const a of atoms){ if(!isFinite(a.x))a.x=0; if(!isFinite(a.y))a.y=0; if(!isFinite(a.z))a.z=0 }
  // report
  let mz=0; for(const a of atoms)mz+=a.z; mz/=n; let vz=0; for(const a of atoms)vz+=(a.z-mz)**2; vz/=n
  console.log('final varZ =', vz.toFixed(4), 'iters=', iter, 'E=', e.toFixed(3))
  // bond length deviation
  let maxDev=0
  for(const [i,j,r0] of bondPairs){ const dx=atoms[j].x-atoms[i].x,dy=atoms[j].y-atoms[i].y,dz=atoms[j].z-atoms[i].z; const r=Math.sqrt(dx*dx+dy*dy+dz*dz); maxDev=Math.max(maxDev,Math.abs(r-r0)) }
  console.log('max bond-length deviation =', maxDev.toFixed(3), 'Å')
  // centroid
  const c=[0,0,0]; for(const a of atoms){c[0]+=a.x;c[1]+=a.y;c[2]+=a.z} c[0]/=n;c[1]/=n;c[2]/=n
  console.log('first 6 atom coords:')
  for(let i=0;i<Math.min(6,n);i++) console.log(`  #${i} ${atoms[i].elem} (${atoms[i].x.toFixed(2)}, ${atoms[i].y.toFixed(2)}, ${atoms[i].z.toFixed(2)})`)
}

// --- Build aspirin (2D, z=0) atoms + bonds ---
// xy from the DEFAULT_MOL in Sketcher (z=0). bonds as neighbor indices.
const raw = [
  ['C',-1.2240,-0.7140],['C',-1.2240,0.7140],['C',0.0000,1.4280],['C',1.2240,0.7140],
  ['C',1.2240,-0.7140],['C',0.0000,-1.4280],['O',2.4480,1.4280],['C',2.4480,0.0000],
  ['O',3.6720,0.7140],['C',3.6720,-0.7140],['O',4.8960,0.0000],['O',-2.4480,-1.4280],
  ['H',-0.0000,2.8420],['H',2.4480,2.3420],['H',4.8960,-1.4280],['H',3.6720,-1.6280],
  ['H',5.8200,0.7140],['H',-2.4480,-2.3420],['H',-3.3720,-1.4280],['H',-0.0000,-2.8420],
  ['H',-2.4480,1.4280],
]
const bonds = [
  [0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[3,6],[3,7],[7,8],[7,9],[9,10],[0,11],
  [2,12],[6,13],[9,14],[9,15],[10,16],[11,17],[11,18],[5,19],[1,20],
]
const atoms = raw.map(([e,x,y]) => ({ elem:e, x, y, z:0, bonds:[], bondOrder:[] }))
for(const [a,b] of bonds){ atoms[a].bonds.push(b); atoms[b].bonds.push(a); atoms[a].bondOrder.push(1); atoms[b].bondOrder.push(1) }

optimizeGeometry({ atoms })
