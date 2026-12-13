"use strict";
const assert=require("node:assert/strict");
const {calculateNegotiation,corridorAssessment,weights,weightedScore}=require("./negotiation.cjs");
const run=(history,price=200000,status="Active reported",negotiationEvidence)=>calculateNegotiation({price,status,listing:{history},negotiationEvidence},"2026-12-06");
let a=run([]);assert.equal(a.rating,2.5);assert.equal(a.evidenceCoveragePct,0);assert.equal(a.observedMarketingSpanDays,null);
a=run([["Oct 9, 2026","Listed","$200,000"]]);assert.equal(a.observedMarketingSpanDays,58);assert.equal(a.historicalReductionPct,null);assert.equal(a.signals[1].rating,null);
a=run([["Apr 3, 2025","Earlier listing","$425,000"],["Aug 3, 2026","Listed under current MLS","$375,000"],["Oct 20, 2026","Price reduced","$200,000"]]);assert.equal(a.historicalReductionPct,52.9);assert.equal(a.relisted,true);assert.equal(a.signals[0].rating,5);assert.ok(a.flags.length);
a=run([["Mar 11, 2026","Listed","$300,000"],["Sep 13, 2026","Under contract","$295,000"],["Sep 28, 2026","Back on market","$295,000"]],295000);assert.equal(a.priorContractThenRelisted,true);assert.equal(a.signals[2].rating,5);
assert.equal(run([] ,200000,"Pending").band,"Availability watch");assert.equal(run([] ,200000,"Active reported; confirm stale listing").band,"Verify availability");
assert.equal(Object.values(weights).reduce((a,b)=>a+b,0),100);
const db=require("../candidates.json");if(db.scoreRevision==="V4.0"){assert.deepEqual(db.scoreWeights,weights);assert.equal(db.scoreGroups.reduce((s,g)=>s+g.weight,0),100);for(const g of db.scoreGroups)assert.equal(g.keys.reduce((s,k)=>s+weights[k],0),g.weight);for(const p of db.candidates){assert.ok(p.qualification?.status,p.id);assert.equal(p.score,weightedScore(p.scoreBreakdown),p.id);assert.equal(p.scoreBreakdown.recreation,p.recreation.rating,p.id);assert.ok(p.recreation.evidence&&p.recreation.sitePreparation&&p.recreation.note,p.id);assert.deepEqual(p.corridor,corridorAssessment(p),p.id);assert.equal(p.scoreBreakdown.corridor,p.corridor.rating,p.id);assert.deepEqual(p.negotiation,calculateNegotiation(p,p.negotiation.asOf),p.id)}}
assert.equal(corridorAssessment({city:"Taylor",county:"Williamson"}).rating,5);
assert.equal(corridorAssessment({city:"Cedar Creek",county:"Bastrop"}).rating,4);
assert.equal(corridorAssessment({city:"Kempner",county:"Lampasas"}).rating,1.5);
assert.equal(corridorAssessment({}).rating,2.5);
console.log("Negotiation and corridor tests passed");
