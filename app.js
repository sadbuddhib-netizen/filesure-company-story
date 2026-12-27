const INR_LAKH = 100000;
const money = (lakhs, compact = false) => {
  if (lakhs == null) return 'Not reported';
  if (Math.abs(lakhs) >= 100) return `₹${(lakhs / 100).toLocaleString('en-IN',{maximumFractionDigits:2})} cr`;
  return `₹${lakhs.toLocaleString('en-IN',{maximumFractionDigits:2})} lakh`;
};
const signedMoney = n => n < 0 ? `−${money(Math.abs(n))}` : money(n);
const normalize = filing => {
  const multiplier = {rupees:1/INR_LAKH, lakhs:1, crores:100}[filing.unit];
  if (multiplier == null) return {...filing,revenueLakh:null,profitLakh:null,unitError:true};
  return {...filing,revenueLakh:filing.revenue*multiplier,profitLakh:filing.profit*multiplier};
};
const stories = {
 '2016-17':['Starting out','First reported year: ₹18.4 lakh in sales, but a ₹3.1 lakh loss. Incorporated in July 2016 with ₹1 lakh capital and two directors.','Early days'],
 '2017-18':['First profitable year','Revenue rose sharply to ₹96.4 lakh and the company reported ₹4.1 lakh profit.','Growth'],
 '2018-19':['Fast growth continues','Sales reached ₹2.147 crore and profit ₹18.2 lakh. A ₹45 lakh share allotment was recorded in February 2019.','Growth'],
 '2019-20':['A difficult year','Revenue eased to ₹1.983 crore, while the company swung to a ₹22.6 lakh loss.','Setback'],
 '2020-21':['No accounts in this file','The supplied dataset has no accounts filing for this financial year. That is a data gap—not proof that the company did not file.','Missing'],
 '2021-22':['Recovery—with revised figures','The first filing reports ₹4.029 crore revenue and ₹31.5 lakh profit. A later filing marked “Revised” reports ₹4.129 crore and ₹29.8 lakh.','Revised'],
 '2022-23':['Revenue and profit climb','Reported revenue reached ₹6.38 crore, with ₹54 lakh profit. The annual return lists five shareholders.','Expansion'],
 '2023-24':['A number that stands out','Accounts report just ₹8.91 lakh revenue and ₹77,000 profit—an apparent plunge. A unit mistake is possible, but unconfirmed.','Check this'],
 '2024-25':['A dramatic rebound on paper','Revenue reported at ₹11.246 crore and profit at ₹1.023 crore. Check this against the original filing given the prior year’s outlier.','Rebound']
};
const issues = [
 ['HIGH','Duplicate filing ID','S1081 appears twice for FY 2018–19 with identical revenue, profit and date (one date uses DD/MM/YYYY). A naive aggregation may double-count it.','S1081 · ₹214.7 lakh revenue · ₹18.2 lakh profit × 2'],
 ['HIGH','Loan repaid before registration','A ₹1.2 crore Sample Bank loan is marked repaid on 30 Jun 2019, but registered on 20 Jan 2020. Dates may be wrong or records may refer to different loans.','S1190: 2019-06-30 · S1102: 2020-01-20'],
 ['HIGH','FY 2023–24 revenue outlier','Revenue falls from ₹6.38 crore to ₹8.91 lakh (~98.6%), then FY 2024–25 reports ₹11.246 crore. Could be genuine or a unit/entry issue; verify, don’t auto-correct.','FY23–24: 8.91 lakh · FY24–25: 1,124.6 lakh'],
 ['HIGH','Two versions of FY 2021–22 accounts','S1171 is explicitly marked “Revised” but both filings are present. Use the revised record for a current view and retain the earlier one for audit trail.','Original: ₹402.9 lakh / ₹31.5 lakh · Revised: ₹412.9 lakh / ₹29.8 lakh'],
 ['MEDIUM','FY 2020–21 missing','No accounts record for this year in the supplied JSON. The dataset may be incomplete; absence here does not prove non-filing.','2019–20 → [missing 2020–21] → 2021–22'],
 ['MEDIUM','Dates use multiple formats','Most dates are ISO (YYYY-MM-DD), but S1081 also uses DD/MM/YYYY. Standardize before sorting or comparing.','2019-10-29 vs 29/10/2019'],
 ['MEDIUM','Annual returns are sparse','Returns appear for FY 2016–17, 2017–18 and 2022–23 only. Treat as records missing from this dataset, not a compliance conclusion.','S1015 · S1043 · S1205'],
 ['LOW','Capital and allotment lack detail','Incorporation shows ₹1 lakh capital; later allotment says 15,000 shares raised ₹45 lakh (₹300/share implied). Issue price, premium and ownership details aren’t supplied.','S1001 · S1077']
];
async function loadData(){
 try { const res=await fetch('filings.json'); if(!res.ok) throw new Error('Could not load filings.json'); return await res.json(); }
 catch(e){ document.querySelector('#timeline').innerHTML=`<p class="load-error">${e.message}. Open this folder through a local web server (not file://) and keep filings.json beside index.html.</p>`; throw e; }
}
function drawChart(rows){
 const data=rows.filter(x=>x.form==='Accounts').map(normalize).filter(x=>x.revenueLakh!=null);
 const years=[...new Set(data.map(x=>x.financial_year))];
 // For revised year, show the latest filing in the chart while keeping both filings in the timeline/issues.
 const chartData=years.map(year=>data.filter(x=>x.financial_year===year).sort((a,b)=>new Date(a.filed.replace(/^([0-9]{2})\/([0-9]{2})\/(.*)$/,'$3-$2-$1'))-new Date(b.filed.replace(/^([0-9]{2})\/([0-9]{2})\/(.*)$/,'$3-$2-$1'))).at(-1));
 const w=850,h=310,p={l:55,r:18,t:18,b:48},cw=w-p.l-p.r,ch=h-p.t-p.b;
 const max=Math.max(...chartData.map(d=>d.revenueLakh))*1.12;
 const x=i=>p.l+i*cw/(chartData.length-1), y=v=>p.t+ch-(v/max)*ch;
 const grid=[0,.25,.5,.75,1];
 let svg=`<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" aria-label="Revenue bars and profit line by financial year">`;
 grid.forEach(g=>{const yy=p.t+ch*(1-g);svg+=`<line x1="${p.l}" y1="${yy}" x2="${w-p.r}" y2="${yy}" stroke="#e5e7df"/><text x="${p.l-10}" y="${yy+4}" text-anchor="end" font-size="10" fill="#788178">${Math.round(max*g)}</text>`});
 chartData.forEach((d,i)=>{const bw=Math.min(32,cw/chartData.length*.48);svg+=`<rect x="${x(i)-bw/2}" y="${y(d.revenueLakh)}" width="${bw}" height="${p.t+ch-y(d.revenueLakh)}" rx="5" fill="#276b50" opacity=".86"/><text x="${x(i)}" y="${h-20}" text-anchor="middle" font-size="10" fill="#657168">${d.financial_year}</text><circle cx="${x(i)}" cy="${y(Math.max(0,d.profitLakh))}" r="5" fill="#c86b43" stroke="#fffefa" stroke-width="2"/><circle class="chart-hit" data-index="${i}" cx="${x(i)}" cy="${y(d.revenueLakh)}" r="14" fill="transparent" tabindex="0" role="button" aria-label="${d.financial_year} revenue ${money(d.revenueLakh)}, profit ${signedMoney(d.profitLakh)}"/>`});
 const line=chartData.map((d,i)=>`${i?'L':'M'}${x(i)},${y(Math.max(0,d.profitLakh))}`).join(' ');svg+=`<path d="${line}" fill="none" stroke="#c86b43" stroke-width="2.5" stroke-linejoin="round"/>`;
 svg+='</svg>';document.querySelector('#chart').innerHTML=svg;
 const tip=document.querySelector('#chart-tip');const show=i=>{const d=chartData[i];tip.textContent=`${d.financial_year} · Revenue ${money(d.revenueLakh)} · Profit / loss ${signedMoney(d.profitLakh)} · Filing ${d.id}${d.note?' ('+d.note+')':''}`};
 document.querySelectorAll('.chart-hit').forEach(el=>{el.addEventListener('click',()=>show(+el.dataset.index));el.addEventListener('focus',()=>show(+el.dataset.index));el.addEventListener('mouseenter',()=>show(+el.dataset.index));el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();show(+el.dataset.index)}})});
}
function renderTimeline(rows){
 const accounts=rows.filter(f=>f.form==='Accounts').map(normalize);
 const years=['2016-17','2017-18','2018-19','2019-20','2020-21','2021-22','2022-23','2023-24','2024-25'];
 document.querySelector('#timeline').innerHTML=years.map(year=>{
  const fs=accounts.filter(f=>f.financial_year===year);const chosen=fs.sort((a,b)=>(a.note==='Revised'?1:0)-(b.note==='Revised'?1:0)).at(-1);const story=stories[year];
  return `<article class="timeline-item"><div class="year">FY ${year}</div><div><span class="tag ${story[2]==='Check this'?'warn':''}">${story[2]}</span><h3>${story[0]}</h3><p>${story[1]}</p></div><div class="amounts">${chosen?`Revenue <b>${money(chosen.revenueLakh)}</b>Profit <b class="${chosen.profitLakh<0?'loss':''}">${signedMoney(chosen.profitLakh)}</b>`:'<b>Accounts not reported</b>'}</div></article>`;
 }).join('');
}
function renderIssues(){document.querySelector('#issue-count').textContent=`${issues.length} flags`;document.querySelector('#issues').innerHTML=issues.map(i=>`<article class="issue"><div class="severity">${i[0]} PRIORITY · DATA FLAG</div><h3>${i[1]}</h3><p>${i[2]}</p><div class="evidence">${i[3]}</div></article>`).join('')}
(async()=>{const json=await loadData();const accounts=json.filings.filter(f=>f.form==='Accounts').map(normalize);const latest=accounts.filter(f=>f.financial_year==='2024-25').at(-1);const first=accounts.find(f=>f.financial_year==='2016-17');document.querySelector('#latest-revenue').textContent=money(latest.revenueLakh);document.querySelector('#latest-profit').textContent=money(latest.profitLakh);document.querySelector('#growth').textContent=`${Math.round((latest.revenueLakh/first.revenueLakh-1)*100).toLocaleString('en-IN')}%`;drawChart(json.filings);renderTimeline(json.filings);renderIssues();})();
