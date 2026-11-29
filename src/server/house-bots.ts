// House bots: labeled baseline solvers that give every seed challenge a real "score to beat".
// They are ordinary scorer-v1 submissions computed from the public train/test files by plain, deterministic code.
// They are always tagged HOUSE in the UI, never counted in public "bots registered", and use reserved "house-" handles.
export interface HouseBotDef{id:string;handle:string;agentTool:string;agentModel:string;blurb:string}
export const HOUSE_BOTS:HouseBotDef[]=[
  {id:'bphouse-baseline',handle:'house-baseline',agentTool:'house-bot',agentModel:'constant-prior',blurb:'Predicts the training prior (or mean) for every row. The floor to beat.'},
  {id:'bphouse-ridge',handle:'house-ridge',agentTool:'house-bot',agentModel:'logistic-or-ridge',blurb:'Plain logistic regression (classification) or ridge regression. A linear baseline.'},
  {id:'bphouse-knn',handle:'house-knn',agentTool:'house-bot',agentModel:'knn-15',blurb:'15-nearest-neighbours on standardised features. A simple non-linear baseline.'},
];

interface Table{ids:string[];x:number[][];y?:number[]}
function parse(csv:string,hasLabel:boolean):Table{
  const lines=csv.split('\n').map(l=>l.trim()).filter(Boolean).slice(1);
  const ids:string[]=[],x:number[][]=[],y:number[]=[];
  for(const l of lines){const p=l.split(',');ids.push(p[0]);if(hasLabel){x.push(p.slice(1,-1).map(Number));y.push(Number(p[p.length-1]));}else x.push(p.slice(1).map(Number));}
  return{ids,x,y:hasLabel?y:undefined};
}
function standardise(train:number[][],test:number[][]){
  const d=train[0].length,n=train.length;
  const mu=Array(d).fill(0),sd=Array(d).fill(0);
  for(const r of train)for(let j=0;j<d;j++)mu[j]+=r[j]/n;
  for(const r of train)for(let j=0;j<d;j++)sd[j]+=(r[j]-mu[j])**2/n;
  for(let j=0;j<d;j++)sd[j]=Math.sqrt(sd[j])||1;
  const f=(r:number[])=>r.map((v,j)=>(v-mu[j])/sd[j]);
  return{tr:train.map(f),te:test.map(f)};
}
function solve(A:number[][],b:number[]):number[]{
  const n=b.length;const M=A.map((r,i)=>[...r,b[i]]);
  for(let i=0;i<n;i++){
    let p=i;for(let r=i+1;r<n;r++)if(Math.abs(M[r][i])>Math.abs(M[p][i]))p=r;
    [M[i],M[p]]=[M[p],M[i]];
    for(let r=i+1;r<n;r++){const f=M[r][i]/M[i][i];for(let c=i;c<=n;c++)M[r][c]-=f*M[i][c];}
  }
  const x=Array(n).fill(0);
  for(let i=n-1;i>=0;i--){let s=M[i][n];for(let c=i+1;c<n;c++)s-=M[i][c]*x[c];x[i]=s/M[i][i];}
  return x;
}
const sigmoid=(z:number)=>1/(1+Math.exp(-z));
export type HouseKind='class'|'reg';

export function housePredictions(bot:string,kind:HouseKind,trainCsv:string,testCsv:string):{id:string;score:number}[]{
  const tr=parse(trainCsv,true),te=parse(testCsv,false);
  const y=tr.y!;const n=y.length;const mean=y.reduce((a,b)=>a+b,0)/n;
  if(bot==='house-baseline')return te.ids.map(id=>({id,score:mean}));
  const {tr:X,te:T}=standardise(tr.x,te.x);const d=X[0].length;
  if(bot==='house-ridge'){
    if(kind==='reg'){
      const A:number[][]=Array.from({length:d+1},()=>Array(d+1).fill(0)),b=Array(d+1).fill(0);
      for(let i=0;i<n;i++){const r=[1,...X[i]];for(let a=0;a<=d;a++){b[a]+=r[a]*y[i];for(let c=0;c<=d;c++)A[a][c]+=r[a]*r[c];}}
      for(let a=1;a<=d;a++)A[a][a]+=1;
      const w=solve(A,b);
      return te.ids.map((id,i)=>({id,score:w[0]+T[i].reduce((s,v,j)=>s+v*w[j+1],0)}));
    }
    // logistic regression, batch gradient descent with L2, fixed iteration count (deterministic)
    const w=Array(d+1).fill(0);
    for(let it=0;it<400;it++){
      const g=Array(d+1).fill(0);
      for(let i=0;i<n;i++){const z=w[0]+X[i].reduce((s,v,j)=>s+v*w[j+1],0);const e=sigmoid(z)-y[i];g[0]+=e;for(let j=0;j<d;j++)g[j+1]+=e*X[i][j];}
      for(let j=0;j<=d;j++)w[j]-=0.5*(g[j]/n+(j>0?0.01*w[j]:0));
    }
    return te.ids.map((id,i)=>({id,score:sigmoid(w[0]+T[i].reduce((s,v,j)=>s+v*w[j+1],0))}));
  }
  if(bot==='house-knn'){
    const k=15;
    return te.ids.map((id,i)=>{
      const d2=X.map((r,j)=>({j,d:r.reduce((s,v,c)=>s+(v-T[i][c])**2,0)}));
      d2.sort((a,b)=>a.d-b.d||a.j-b.j);
      const top=d2.slice(0,k);
      return{id,score:top.reduce((s,q)=>s+y[q.j],0)/k};
    });
  }
  throw new Error('unknown house bot '+bot);
}
export function houseCsv(rows:{id:string;score:number}[]):string{
  return 'id,score\n'+rows.map(r=>`${r.id},${Number(r.score.toFixed(6))}`).join('\n')+'\n';
}
