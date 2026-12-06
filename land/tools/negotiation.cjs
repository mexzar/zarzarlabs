"use strict";
// N1: reproducible asking-history leverage score; never infer active DOM or a discount.
function calculateNegotiation(p,asOf){
  const asDate=s=>{if(typeof s!=="string"||!(/^[A-Za-z]{3,9} \d{1,2}, \d{4}$|^\d{4}-\d{2}-\d{2}$/.test(s.trim())))return null;const v=Date.parse(s.trim());return Number.isFinite(v)?new Date(v).toISOString().slice(0,10):null};
  const date=asDate(asOf);if(!date)throw Error("Invalid assessment date");
  const days=s=>s===null?null:Math.max(0,Math.round((Date.parse(date)-Date.parse(s))/86400000));
  const priceValue=s=>{if(typeof s==="number")return Number.isFinite(s)&&s>0?s:null;if(typeof s!=="string")return null;const m=s.match(/^\s*\$([\d,]+)(?:\s|$)/);return m?Number(m[1].replace(/,/g,"")):null};
  const rows=(p.listing?.history||[]).filter(r=>Array.isArray(r)&&r.length>=2).map(r=>({date:asDate(r[0]),event:String(r[1]),price:priceValue(r[2])})).filter(r=>r.date&&r.date<=date).sort((a,b)=>a.date.localeCompare(b.date));
  const entry=rows.filter(r=>/\b(?:listed|listing|relisted|back on market)\b/i.test(r.event)&&!/\b(?:withdrawn|removed|price|expired|sold|closed|pending|under contract|contingent)\b/i.test(r.event));
  const first=entry[0]?.date??null,last=entry[entry.length-1]?.date??null,age=days(first),currentAge=days(last);
  const priceRows=rows.filter(r=>Number.isFinite(r.price)&&r.price>0);
  const initial=priceRows[0]?.price??null;
  const distinctPriceDates=new Set(priceRows.map(r=>r.date)).size;
  const reduction=initial!==null&&Number.isFinite(p.price)?Math.round((initial-p.price)/initial*1000)/10:null;
  const cuts=rows.filter(r=>/price reduc|price drop|\breduced\b/i.test(r.event));
  const cutDates=[...new Set(cuts.map(r=>r.date))];
  const lastCut=cutDates.at(-1)??null;
  const historyRelisted=entry.some(r=>/\b(?:relisted|back on market|later MLS|current MLS)\b/i.test(r.event))&&entry.length>1;
  const priorContract=rows.some(r=>/\b(?:under contract|contingent|pending)\b/i.test(r.event)&&entry.some(e=>e.date>r.date&&/relisted|back on market|later MLS|current MLS/i.test(e.event)));
  const explicit=p.negotiationEvidence?.sellerSignal||null;
  const market=p.negotiationEvidence?.marketSignal||null;
  const scoreAge=age===null?null:age<30?1:age<90?2:age<180?3:age<365?4:5;
  const scoreCuts=distinctPriceDates<2&&cutDates.length===0?null:reduction===null?null:reduction<=0?1.5:Math.min(5,(reduction<3?2:reduction<10?3:reduction<20?4:5)+(cutDates.length>=2?.5:0));
  const scoreRelist=priorContract?5:historyRelisted?4:null;
  const evidence=[
    {key:"marketAge",label:"Observed marketing span",weight:35,rating:scoreAge,detail:age===null?"No dated listing start in snapshot.":age+" days since first observed listing ("+first+"); not continuous active DOM."},
    {key:"priceReductions",label:"Price reductions",weight:30,rating:scoreCuts,detail:reduction===null?"No comparable dated asking price.":reduction+"% below first observed ask of $"+initial.toLocaleString("en-US")+"; "+cutDates.length+" explicitly recorded price cut(s)."},
    {key:"relisting",label:"Relisting / contract history",weight:15,rating:scoreRelist,detail:priorContract?"Prior contract/contingency followed by documented return to market; cause unknown.":historyRelisted?"Prior listing and later listing/relisting recorded; continuity and reason need confirmation.":"No qualifying relisting signal established in snapshot."},
    {key:"sellerFlexibility",label:"Seller flexibility",weight:10,rating:explicit&&Number.isFinite(explicit.rating)&&explicit.rating>=0&&explicit.rating<=5?explicit.rating:null,detail:explicit?.detail||"No explicit seller signal documented."},
    {key:"localMarket",label:"Comparable market evidence",weight:10,rating:market&&Number.isFinite(market.rating)&&market.rating>=0&&market.rating<=5?market.rating:null,detail:market?.detail||"No matched closed-sale/list-to-sale or segment-specific DOM evidence established."}
  ];
  const rating=Math.round(evidence.reduce((s,f)=>s+f.weight*(f.rating??2.5)/100,0)*10)/10;
  const coverage=evidence.reduce((s,f)=>s+(f.rating===null?0:f.weight),0);
  const unavailable=/pending|backup|contingent|sold|off.market/i.test(p.status||"");
  const stale=/stale/i.test(p.status||"");
  const band=unavailable?"Availability watch":stale?"Verify availability":coverage<35?"Insufficient evidence":rating>=4?"High":rating>=3?"Moderate":rating>=2?"Limited":"Low";
  const flags=[];
  if(reduction!==null&&reduction>=20&&distinctPriceDates>=2)flags.push("Large historical price decline: confirm identical tract, reasons, title/access and other defects; not a discount to appraised value.");
  if(priorContract)flags.push("Ask why prior contract ended; do not infer seller distress or inspection failure.");
  if(lastCut&&days(lastCut)<=14)flags.push("Recent price cut: additional immediate concessions are uncertain.");
  if(stale)flags.push("Confirm current active status before relying on marketing age.");
  if(unavailable)flags.push("Not an active acquisition priority until availability is confirmed.");
  if(age!==null&&currentAge!==null&&age!==currentAge)flags.push("Relisting may reset portal DOM; observed span includes possible off-market gaps.");
  return {method:"N1",asOf:date,rating,band,evidenceCoveragePct:coverage,firstObservedListing:first,latestObservedListingEntry:last,observedMarketingSpanDays:age,daysSinceLatestObservedEntry:currentAge,firstObservedAsk:initial,currentAsk:p.price,historicalReductionPct:distinctPriceDates>=2?reduction:null,explicitPriceCutCount:cutDates.length,latestPriceCutDate:lastCut,daysSinceLatestCut:days(lastCut),relisted:historyRelisted,priorContractThenRelisted:priorContract,signals:evidence,flags,sourceLinks:p.listing?.sourceLinks||[],note:"Heuristic leverage score, not probability of accepting an offer or an estimate of fair value. Listing snapshots may omit events; elapsed span is not MLS cumulative active days. Unknown signals are neutral. No assumed discount is included in economics."};
}
const weights={"water":17,"beauty":16,"usable":6,"readiness":8,"recreation":10,"economics":10,"investment":3,"location":7,"ownership":4,"carrying":2,"negotiability":10,"corridor":7};
function weightedScore(b){for(const k of Object.keys(weights))if(!Number.isFinite(b[k])||b[k]<0||b[k]>5)throw Error("Invalid rating: "+k);return Math.round(Object.entries(weights).reduce((s,[k,w])=>s+w*b[k]/5,0));}
function corridorAssessment(p){
 const city=String(p.city||"").toLowerCase().trim(),county=String(p.county||"").toLowerCase().split(/[;(]/)[0].trim(),lng=p.geo?.lng;
 const core=["taylor","hutto","coupland","thrall","thorndale","rockdale","elgin","manor","mcdade","mc dade","paige","giddings","lexington","dime box"];
 if(core.includes(city))return {rating:5,band:"East / northeast priority",detail:"Community in the US-79/Taylor or eastbound US-290 search corridor; exact route and proximity to industrial development require independent verification."};
 if(county==="lee")return {rating:5,band:"East / northeast priority",detail:"Lee County eastbound search corridor; verify actual road access and driving time."};
 if(county==="bastrop"||county==="milam"||(county==="williamson"&&Number.isFinite(lng)&&lng>=-97.65)||(county==="travis"&&Number.isFinite(lng)&&lng>=-97.55))return {rating:4,band:"East corridor",detail:"Eastern Central Texas search area (including the TX-71/Bastrop corridor); geographic screening, not an estimate of appreciation."};
 if(county==="caldwell"||["lockhart","luling","dale"].includes(city))return {rating:3.5,band:"Southeast secondary",detail:"Southeastern secondary search corridor; assess travel time and property-specific quality."};
 if(["burnet","lampasas","llano","blanco","gillespie","san saba","mason","coryell"].includes(county))return {rating:1.5,band:"West / northwest secondary",detail:"Outside the priority eastern corridors; remains eligible when intrinsic property quality and economics justify it."};
 if(county)return {rating:2.5,band:"Other / secondary",detail:"No preferred eastern corridor match established; neutral geographic score."};
 return {rating:2.5,band:"Unresolved",detail:"Insufficient reliable location information; neutral geographic score."};
}
module.exports={calculateNegotiation,corridorAssessment,weights,weightedScore};
